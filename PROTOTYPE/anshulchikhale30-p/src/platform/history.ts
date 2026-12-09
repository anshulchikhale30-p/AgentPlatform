import { z } from "zod";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors.ts";
import { decodeReplyRef, encodeReplyRef } from "./reply-ref.ts";
import type { PlatformStore } from "./store.ts";
import type { BotScope, Message } from "./types.ts";

export const historyQueryInput = z
  .object({
    conversationId: z.uuid(),
    query: z.string().trim().min(1).max(500),
    limit: z.number().int().min(1).max(50).default(10),
    offset: z.number().int().min(0).max(10000).default(0),
    /** An explicit, separately authorized cross-conversation reference. */
    otherConversationId: z.uuid().optional(),
  })
  .strict();

const EXCERPT_BYTES = 2000;

function project(message: Message) {
  const bytes = new TextEncoder().encode(message.body);
  const truncated = bytes.byteLength > EXCERPT_BYTES;
  const body = truncated ? new TextDecoder().decode(bytes.slice(0, EXCERPT_BYTES)) : message.body;
  return {
    messageId: message.id,
    replyRef: encodeReplyRef(message.conversationId, message.id),
    conversationId: message.conversationId,
    direction: message.direction,
    eventTime: message.eventTime.toISOString(),
    body,
    truncated,
  };
}

/**
 * search_conversation_history implementation. Searches the full persisted
 * history of the current canonical conversation by default. Any other
 * conversation needs an explicit reference and an independent authorization
 * check. Participant identifiers are never returned.
 */
export function historyService(
  store: PlatformStore,
  authorizeOther: (
    scope: BotScope,
    currentConversationId: string,
    otherConversationId: string,
  ) => Promise<boolean> = async () => false,
) {
  const requireConversation = async (scope: BotScope, conversationId: string) => {
    const conversation = await store.getConversation(scope, conversationId);
    if (!conversation) throw new NotFoundError("Conversation not found for this bot");
    return conversation;
  };

  return {
    async search(scope: BotScope, raw: unknown) {
      const input = historyQueryInput.parse(raw);
      await requireConversation(scope, input.conversationId);
      let conversationId = input.conversationId;
      if (input.otherConversationId && input.otherConversationId !== input.conversationId) {
        const allowed = await authorizeOther(
          scope,
          input.conversationId,
          input.otherConversationId,
        );
        if (!allowed) {
          throw new ForbiddenError("Cross-conversation search is not authorized");
        }
        await requireConversation(scope, input.otherConversationId);
        conversationId = input.otherConversationId;
      }
      const matches = await store.searchMessages(scope, conversationId, input.query, {
        limit: input.limit,
        offset: input.offset,
      });
      return {
        conversationId,
        query: input.query,
        offset: input.offset,
        results: matches.map(project),
      };
    },

    async getMessage(scope: BotScope, conversationId: string, messageIdOrRef: string) {
      await requireConversation(scope, conversationId);
      const messageId = messageIdOrRef.startsWith("rr1_")
        ? decodeReplyRef(conversationId, messageIdOrRef)
        : z.string().uuid().parse(messageIdOrRef);
      const message = await store.getMessage(scope, conversationId, messageId);
      if (!message) throw new NotFoundError("Message not found in this conversation");
      return {
        messageId: message.id,
        replyRef: encodeReplyRef(message.conversationId, message.id),
        conversationId: message.conversationId,
        direction: message.direction,
        eventTime: message.eventTime.toISOString(),
        body: message.body,
      };
    },

    /** Older persisted messages for the canonical read model. */
    async page(
      scope: BotScope,
      input: Readonly<{ conversationId: string; before?: Date; limit?: number }>,
    ) {
      await requireConversation(scope, input.conversationId);
      if (input.limit !== undefined && (input.limit < 1 || input.limit > 100)) {
        throw new ValidationError("limit must be between 1 and 100");
      }
      const messages = await store.listMessages(scope, input.conversationId, {
        before: input.before,
        limit: input.limit ?? 50,
      });
      return messages.map(project);
    },
  };
}

export type HistoryService = ReturnType<typeof historyService>;

export const searchConversationHistoryTool = {
  name: "search_conversation_history",
  description:
    "Search the complete persisted history of the current conversation for an earlier statement, decision, preference or detail. Use before asking the user to repeat information.",
  parameters: historyQueryInput,
} as const;
