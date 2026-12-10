import { randomUUID } from "node:crypto";
import type { AdapterRegistry } from "./adapters.ts";
import type { AiService } from "./ai.ts";
import type { AttachmentService } from "./attachments.ts";
import { ForbiddenError, NotFoundError, PlatformError } from "./errors.ts";
import type { EventService } from "./events.ts";
import type { OutboxService } from "./outbox.ts";
import type { PlatformStore } from "./store.ts";
import type {
  AdapterCapabilities,
  Attachment,
  BotScope,
  Connection,
  Conversation,
  EffectiveAiConfig,
  InboundTurn,
} from "./types.ts";
import type { VoiceService } from "./voice.ts";

export type RuntimeMessage = Readonly<{
  messageId: string;
  direction: "incoming" | "agent" | "application";
  body: string;
  eventTime: string;
}>;

export type RuntimeHistoryHit = Readonly<{
  messageId: string;
  direction: "incoming" | "agent" | "application";
  eventTime: string;
  body: string;
}>;

export type RuntimeTurn = Readonly<{
  scope: BotScope;
  conversationId: string;
  /** Canonical id of the inbound message for this turn; unique per turn. */
  incomingMessageId: string;
  instructions: string | null;
  botContext: string | null;
  knowledge: readonly string[];
  messages: readonly RuntimeMessage[];
  prompt: string;
  providerDestination: boolean;
  capabilities: AdapterCapabilities;
  aiConfig: EffectiveAiConfig;
  attachments: readonly Pick<Attachment, "id" | "filename" | "mimeType" | "retained">[];
  /** Authorized full-history search for the current canonical conversation. */
  searchHistory?: (query: string) => Promise<readonly RuntimeHistoryHit[]>;
}>;

export type RuntimeReply = Readonly<{
  body: string;
  replyToMessageId?: string | null;
  /**
   * True when the runtime already posted the reply through the EVE Chat SDK
   * channel to the originating thread. In that case the gateway persists the
   * canonical copy but must not enqueue a second outbound delivery.
   */
  deliveredByRuntime?: boolean;
}>;

export type AgentRuntime = Readonly<{
  respond(turn: RuntimeTurn): Promise<RuntimeReply>;
}>;

export type GatewayDeps = Readonly<{
  store: PlatformStore;
  registry: AdapterRegistry;
  voice: VoiceService;
  attachments: AttachmentService;
  ai: AiService;
  events: EventService;
  outbox: OutboxService;
  runtime: AgentRuntime;
  newId?: () => string;
  clock?: { now(): Date };
}>;

export type InboundResult =
  | {
      status: "ok";
      conversationId: string;
      incomingMessageId: string;
      reply: RuntimeReply;
      replyMessageId: string;
      delivery: "inline" | "queued";
      ignoredNotice: string | null;
    }
  | { status: "duplicate"; conversationId: string }
  | { status: "ignored"; reason: string }
  | { status: "failed"; conversationId: string | null; error: string };

/**
 * Unified gateway around the EVE Chat SDK channel. It resolves tenant/bot/
 * connection scope from trusted server context, applies policy, persists
 * canonical messages and idempotency, and routes replies through the origin.
 */
export function unifiedGateway(deps: GatewayDeps) {
  const newId = deps.newId ?? randomUUID;
  const now = () => deps.clock?.now() ?? new Date();

  const resolveOrigin = async (scope: BotScope, turn: InboundTurn) => {
    const connection = await deps.store.getConnection(scope, turn.connectionId);
    if (!connection) throw new NotFoundError("Connection not found for this bot");
    if (connection.status !== "active") {
      throw new ForbiddenError("The connection is revoked or not active");
    }
    if (connection.adapter !== turn.adapter) {
      throw new ForbiddenError("The event adapter does not match the verified connection");
    }
    if (connection.externalIdentity !== turn.externalIdentity) {
      throw new ForbiddenError("The event identity does not match the verified connection");
    }
    deps.registry.get(connection.adapter);
    const destination = await deps.store.findDestination(
      scope,
      connection.id,
      turn.destinationExternalKey,
    );
    if (!destination || !destination.active) {
      throw new ForbiddenError("The destination is not linked or is inactive for this bot");
    }
    return { connection, destination };
  };

  const ensureConversation = async (
    scope: BotScope,
    destinationId: string,
    externalThread: string,
  ) => {
    const existing = await deps.store.findConversation(scope, destinationId, externalThread);
    if (existing) return existing;
    return deps.store.createConversation({
      scope,
      id: newId(),
      destinationId,
      externalThread,
    });
  };

  const persistFailure = async (
    scope: BotScope,
    conversation: Conversation,
    sourceEvent: string,
    message: string,
  ) => {
    return deps.store.appendMessage({
      scope,
      conversationId: conversation.id,
      id: newId(),
      sourceEvent,
      direction: "application",
      body: message,
      eventTime: now(),
    });
  };

  const enqueueNotice = async (
    scope: BotScope,
    connection: Connection,
    destinationId: string,
    body: string,
    idempotencyKey: string,
  ) => {
    if (connection.adapter === "web") return;
    if (!connection.capabilities.outboundInitiation) return;
    await deps.outbox.enqueueReply(
      scope,
      { connectionId: connection.id, destinationId, body, idempotencyKey },
      now(),
    );
  };

  return {
    /**
     * Ensure the canonical web conversation for an authenticated principal and
     * client conversation identifier. This is an authorized resource operation,
     * not a second chat-turn ingress.
     */
    async ensureWebConversation(
      scope: BotScope,
      input: Readonly<{ connectionId: string; clientConversationId: string; provider?: boolean }>,
    ): Promise<Conversation> {
      const connection = await deps.store.getConnection(scope, input.connectionId);
      if (!connection || connection.adapter !== "web" || connection.status !== "active") {
        throw new ForbiddenError("An active web connection is required");
      }
      let destination = await deps.store.findDestination(
        scope,
        connection.id,
        input.clientConversationId,
      );
      if (!destination) {
        destination = await deps.store.createDestination({
          scope,
          id: newId(),
          connectionId: connection.id,
          externalKey: input.clientConversationId,
          provider: input.provider ?? false,
          active: true,
        });
      }
      return ensureConversation(scope, destination.id, input.clientConversationId);
    },

    async handleInbound(
      scope: BotScope,
      turn: InboundTurn,
      options?: { cursor?: string | null },
    ): Promise<InboundResult> {
      const { connection, destination } = await resolveOrigin(scope, turn);
      const bot = await deps.store.getBotSettings(scope);
      if (!bot) throw new NotFoundError("Bot not found");
      const grants = await deps.store.getTenantGrants(scope.tenantId);

      if (!turn.isDirectMessage && bot.requireMention && !turn.mentionsBot) {
        return { status: "ignored", reason: "mention-required" };
      }

      const conversation = await ensureConversation(scope, destination.id, turn.externalThread);

      let prompt: Awaited<ReturnType<typeof deps.voice.promptFor>>;
      try {
        prompt = await deps.voice.promptFor(turn, {
          tenantVoiceEnabled: grants.voiceInput,
          botVoiceEnabled: bot.voiceInput,
        });
      } catch (cause) {
        const error = cause instanceof PlatformError ? cause.message : "Voice input failed";
        await persistFailure(scope, conversation, `${turn.externalMessageId}:voice`, error);
        await enqueueNotice(
          scope,
          connection,
          destination.id,
          error,
          `voice:${turn.externalMessageId}`,
        );
        return { status: "failed", conversationId: conversation.id, error };
      }

      let reply: RuntimeReply | null = null;
      let incomingMessageId: string | null = null;
      let replyMessageId: string | null = null;
      let failure: string | null = null;
      let ignoredNotice: string | null = null;

      const accepted = await deps.events.accept(
        scope,
        {
          connectionId: connection.id,
          sourceEvent: turn.externalMessageId,
          cursor: options?.cursor ?? null,
          at: turn.eventTime,
        },
        async () => {
          const incoming = await deps.store.appendMessage({
            scope,
            conversationId: conversation.id,
            id: newId(),
            sourceEvent: turn.externalMessageId,
            direction: "incoming",
            body: prompt.text,
            senderId: turn.externalSenderId,
            eventTime: turn.eventTime,
          });
          incomingMessageId = incoming.id;

          let attachmentResult: Awaited<ReturnType<typeof deps.attachments.ingest>>;
          try {
            attachmentResult = await deps.attachments.ingest(
              scope,
              {
                conversationId: conversation.id,
                messageId: incoming.id,
                attachments: turn.attachments ?? [],
                retentionRequested: false,
              },
              {
                tenantEnabled: grants.attachments,
                botEnabled: bot.attachments,
                retainByDefault: false,
              },
            );
            ignoredNotice = attachmentResult.ignoredNotice;
          } catch (cause) {
            const message =
              cause instanceof PlatformError ? cause.message : "The attachment was rejected.";
            await persistFailure(
              scope,
              conversation,
              `${turn.externalMessageId}:attachment`,
              message,
            );
            await enqueueNotice(
              scope,
              connection,
              destination.id,
              message,
              `attachment-failure:${turn.externalMessageId}`,
            );
            failure = message;
            return;
          }

          let aiConfig: EffectiveAiConfig;
          try {
            aiConfig = await deps.ai.effective(scope);
          } catch (cause) {
            const message =
              cause instanceof PlatformError
                ? cause.message
                : "The AI provider is unavailable for this bot.";
            await persistFailure(scope, conversation, `${turn.externalMessageId}:ai`, message);
            await enqueueNotice(
              scope,
              connection,
              destination.id,
              message,
              `ai-failure:${turn.externalMessageId}`,
            );
            failure = message;
            return;
          }

          const history = await deps.store.listMessages(scope, conversation.id, { limit: 100 });
          const knowledge = destination.provider
            ? (await deps.store.listKnowledge(scope)).map((entry) => entry.body)
            : [];

          let produced: RuntimeReply;
          try {
            produced = await deps.runtime.respond({
              scope,
              conversationId: conversation.id,
              incomingMessageId: incoming.id,
              instructions: bot.systemPrompt,
              botContext: bot.context,
              knowledge,
              messages: history.map((message) => ({
                messageId: message.id,
                direction: message.direction,
                body: message.body,
                eventTime: message.eventTime.toISOString(),
              })),
              prompt: prompt.text,
              providerDestination: destination.provider,
              capabilities: connection.capabilities,
              aiConfig,
              attachments: attachmentResult.accepted.map((attachment) => ({
                id: attachment.id,
                filename: attachment.filename,
                mimeType: attachment.mimeType,
                retained: attachment.retained,
              })),
              searchHistory: async (query) => {
                const matches = await deps.store.searchMessages(scope, conversation.id, query, {
                  limit: 10,
                  offset: 0,
                });
                return matches.map((message) => ({
                  messageId: message.id,
                  direction: message.direction,
                  eventTime: message.eventTime.toISOString(),
                  body: message.body,
                }));
              },
            });
          } catch (cause) {
            const message =
              cause instanceof PlatformError
                ? cause.message
                : "Agent execution failed. No response was produced.";
            await persistFailure(
              scope,
              conversation,
              `${turn.externalMessageId}:agent-failure`,
              message,
            );
            await enqueueNotice(
              scope,
              connection,
              destination.id,
              message,
              `agent-failure:${turn.externalMessageId}`,
            );
            failure = message;
            return;
          }

          const replyMessage = await deps.store.appendMessage({
            scope,
            conversationId: conversation.id,
            id: newId(),
            sourceEvent: `agent:${turn.externalMessageId}`,
            direction: "agent",
            body: produced.body,
            eventTime: now(),
          });
          reply = produced;
          replyMessageId = replyMessage.id;

          if (connection.adapter !== "web" && !produced.deliveredByRuntime) {
            await deps.outbox.enqueueReply(
              scope,
              {
                connectionId: connection.id,
                destinationId: destination.id,
                body: produced.body,
                idempotencyKey: `reply:${turn.externalMessageId}`,
              },
              now(),
            );
          }
        },
      );

      if (accepted.status === "duplicate") {
        return { status: "duplicate", conversationId: conversation.id };
      }
      if (failure) {
        return { status: "failed", conversationId: conversation.id, error: failure };
      }
      if (!reply || !incomingMessageId || !replyMessageId) {
        return {
          status: "failed",
          conversationId: conversation.id,
          error: "The agent did not produce a persisted reply",
        };
      }
      return {
        status: "ok",
        conversationId: conversation.id,
        incomingMessageId,
        reply,
        replyMessageId,
        delivery: connection.adapter === "web" ? "inline" : "queued",
        ignoredNotice,
      };
    },
  };
}

export type UnifiedGateway = ReturnType<typeof unifiedGateway>;
