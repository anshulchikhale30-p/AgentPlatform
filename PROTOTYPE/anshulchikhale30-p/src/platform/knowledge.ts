import { randomUUID } from "node:crypto";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors.ts";
import type { PlatformStore } from "./store.ts";
import type { BotScope } from "./types.ts";

/**
 * Persistent bot-level context may only be extracted from conversations in
 * explicitly designated, active provider destinations. Every other
 * conversation remains isolated, regardless of participant roles.
 */
export function knowledgeService(store: PlatformStore, newId: () => string = randomUUID) {
  return {
    async remember(
      scope: BotScope,
      input: Readonly<{
        conversationId: string;
        sourceMessageId: string;
        body: string;
        explicitRetention: boolean;
      }>,
    ) {
      const body = input.body.trim();
      if (!body) throw new ValidationError("Knowledge content is empty");
      if (body.length > 20000) throw new ValidationError("Knowledge entry is too large");
      const conversation = await store.getConversation(scope, input.conversationId);
      if (!conversation) throw new NotFoundError("Conversation not found for this bot");
      const message = await store.getMessage(scope, input.conversationId, input.sourceMessageId);
      if (!message) throw new NotFoundError("Source message not found for this bot");
      const destination = await store.getDestination(scope, conversation.destinationId);
      if (!destination || !destination.active || !destination.provider) {
        throw new ForbiddenError(
          "Shared bot knowledge may only be extracted from an authorized provider destination",
        );
      }
      const connection = await store.getConnection(scope, destination.connectionId);
      if (!connection || connection.status !== "active") {
        throw new ForbiddenError("The provider connection is not active");
      }
      if (!input.explicitRetention) {
        throw new ValidationError("Shared knowledge retention must be explicitly requested");
      }
      return store.addKnowledge({
        scope,
        id: newId(),
        conversationId: input.conversationId,
        sourceMessageId: input.sourceMessageId,
        body,
      });
    },

    async list(scope: BotScope) {
      return store.listKnowledge(scope);
    },
  };
}

export type KnowledgeService = ReturnType<typeof knowledgeService>;
