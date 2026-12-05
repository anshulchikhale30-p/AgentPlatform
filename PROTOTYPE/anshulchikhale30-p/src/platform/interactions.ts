import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnavailableError,
  ValidationError,
} from "./errors.ts";
import type { PlatformStore } from "./store.ts";
import type { BotScope, Connection, Destination, Interaction, InteractionStatus } from "./types.ts";

export const interactionOpenInput = z
  .object({
    originConversationId: z.uuid(),
    originMessageId: z.uuid(),
    category: z.string().trim().min(1).max(100),
    summary: z.string().trim().min(1).max(5000),
    responderConnectionId: z.uuid().nullable().optional(),
    responderDestinationId: z.uuid().nullable().optional(),
  })
  .strict();

const transitions: Record<InteractionStatus, readonly InteractionStatus[]> = {
  open: ["waiting-for-response", "resolved", "closed", "cancelled"],
  "waiting-for-response": ["response-received", "resolved", "closed", "cancelled"],
  "response-received": ["resumed", "resolved", "closed", "cancelled"],
  resumed: ["resolved", "closed", "cancelled"],
  resolved: [],
  closed: [],
  cancelled: [],
};

/**
 * Linked interactions correlate an originating conversation/message with a
 * pending question, responder route, response and follow-up. They never merge
 * transcripts or expose participant identity metadata to the agent.
 */
export function interactionService(
  store: PlatformStore,
  routes: (scope: BotScope) => Promise<{ connection: Connection; destination: Destination }[]>,
  newId: () => string = randomUUID,
) {
  const requireInteraction = async (scope: BotScope, id: string) => {
    const interaction = await store.getInteraction(scope, id);
    if (!interaction) throw new NotFoundError("Interaction not found for this bot");
    return interaction;
  };

  const move = async (scope: BotScope, interaction: Interaction, status: InteractionStatus) => {
    if (status === interaction.status) return interaction;
    if (!transitions[interaction.status].includes(status)) {
      throw new ConflictError(`Cannot move interaction from ${interaction.status} to ${status}`);
    }
    return store.updateInteraction(scope, interaction.id, { status }, new Date());
  };

  const requireResponderRoute = async (
    scope: BotScope,
    connectionId: string,
    destinationId: string,
  ) => {
    const available = await routes(scope);
    const route = available.find(
      (candidate) =>
        candidate.connection.id === connectionId && candidate.destination.id === destinationId,
    );
    if (!route) {
      throw new UnavailableError(
        "No eligible provider destination is configured for this bot",
        "handoff_unavailable",
      );
    }
    return route;
  };

  return {
    async open(scope: BotScope, raw: unknown) {
      const input = interactionOpenInput.parse(raw);
      const conversation = await store.getConversation(scope, input.originConversationId);
      if (!conversation) throw new NotFoundError("Origin conversation not found for this bot");
      const message = await store.getMessage(
        scope,
        input.originConversationId,
        input.originMessageId,
      );
      if (!message) throw new NotFoundError("Origin message not found for this bot");
      if (
        (input.responderConnectionId && !input.responderDestinationId) ||
        (!input.responderConnectionId && input.responderDestinationId)
      ) {
        throw new ValidationError("Responder connection and destination must be supplied together");
      }
      if (input.responderConnectionId && input.responderDestinationId) {
        await requireResponderRoute(
          scope,
          input.responderConnectionId,
          input.responderDestinationId,
        );
      }
      return store.createInteraction({
        scope,
        id: newId(),
        originConversationId: input.originConversationId,
        originMessageId: input.originMessageId,
        category: input.category,
        summary: input.summary,
        responderConnectionId: input.responderConnectionId ?? null,
        responderDestinationId: input.responderDestinationId ?? null,
      });
    },

    async list(scope: BotScope) {
      return store.listInteractions(scope);
    },

    async get(scope: BotScope, id: string) {
      return requireInteraction(scope, id);
    },

    /** Assign or replace the responder route, then persist the notification intent. */
    async route(
      scope: BotScope,
      id: string,
      input: Readonly<{
        connectionId: string;
        destinationId: string;
        idempotencyKey: string;
      }>,
      enqueue: (input: {
        connectionId: string;
        destinationId: string;
        body: string;
        idempotencyKey: string;
      }) => Promise<unknown>,
    ) {
      const interaction = await requireInteraction(scope, id);
      if (
        interaction.status === "resolved" ||
        interaction.status === "closed" ||
        interaction.status === "cancelled"
      ) {
        throw new ConflictError("A completed interaction cannot be routed");
      }
      await requireResponderRoute(scope, input.connectionId, input.destinationId);
      const updated = await store.updateInteraction(
        scope,
        id,
        {
          responderConnectionId: input.connectionId,
          responderDestinationId: input.destinationId,
          status: "waiting-for-response",
          dispatchStatus: "pending",
        },
        new Date(),
      );
      await enqueue({
        connectionId: input.connectionId,
        destinationId: input.destinationId,
        body: `${interaction.summary}\n\nReply to this message with the requested information.`,
        idempotencyKey: input.idempotencyKey,
      });
      return updated;
    },

    async markDispatch(
      scope: BotScope,
      id: string,
      status: "accepted" | "confirmed" | "failed",
      failure?: string,
    ) {
      const interaction = await requireInteraction(scope, id);
      if (status === "failed") {
        return store.updateInteraction(
          scope,
          id,
          { dispatchStatus: "failed", failure: failure ?? null },
          new Date(),
        );
      }
      if (interaction.dispatchStatus === "failed") {
        throw new ConflictError("Dispatch already failed");
      }
      return store.updateInteraction(
        scope,
        id,
        { dispatchStatus: status, failure: null },
        new Date(),
      );
    },

    async respond(
      scope: BotScope,
      id: string,
      input: Readonly<{ responseConversationId: string; responseMessageId: string }>,
    ) {
      const interaction = await requireInteraction(scope, id);
      if (interaction.status !== "waiting-for-response") {
        throw new ConflictError("The interaction is not waiting for a response");
      }
      const conversation = await store.getConversation(scope, input.responseConversationId);
      if (!conversation) throw new ForbiddenError("Response conversation is not authorized");
      const message = await store.getMessage(
        scope,
        input.responseConversationId,
        input.responseMessageId,
      );
      if (!message) throw new ForbiddenError("Response message is not authorized");
      const updated = await store.updateInteraction(
        scope,
        id,
        {
          status: "response-received",
          responseConversationId: input.responseConversationId,
          responseMessageId: input.responseMessageId,
        },
        new Date(),
      );
      return { interaction: updated, response: message };
    },

    async resume(scope: BotScope, id: string) {
      const interaction = await requireInteraction(scope, id);
      return move(scope, interaction, "resumed");
    },

    async resolve(scope: BotScope, id: string) {
      return move(scope, await requireInteraction(scope, id), "resolved");
    },

    async close(scope: BotScope, id: string) {
      return move(scope, await requireInteraction(scope, id), "closed");
    },

    async cancel(scope: BotScope, id: string) {
      return move(scope, await requireInteraction(scope, id), "cancelled");
    },
  };
}

export type InteractionService = ReturnType<typeof interactionService>;
