import { and, asc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database } from "./client.ts";
import { connections, conversations, destinations, knowledge, messages } from "./schema.ts";

const scopeSchema = z.object({ tenantId: z.uuid(), botId: z.uuid() }).strict();
export type BotScope = z.infer<typeof scopeSchema>;

// Only call from a trusted, already-authorized service. No HTTP or agent accepts this scope.
export function conversationRepository(db: Database, requestedScope: BotScope) {
  const scope = scopeSchema.parse(requestedScope);
  const conversationScope = (id: string) =>
    and(
      eq(conversations.tenantId, scope.tenantId),
      eq(conversations.botId, scope.botId),
      eq(conversations.id, id),
    );
  const messageScope = (id: string) =>
    and(
      eq(messages.tenantId, scope.tenantId),
      eq(messages.botId, scope.botId),
      eq(messages.conversationId, id),
    );
  const visibleMessage = {
    id: messages.id,
    direction: messages.direction,
    body: messages.body,
    eventTime: messages.eventTime,
  };
  async function requireConversation(id: string) {
    const [row] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(conversationScope(id));
    if (!row) throw new Error("Conversation unavailable in execution scope");
  }

  return {
    async resolve(destinationId: string, externalThread: string) {
      const [destination] = await db
        .select({ id: destinations.id })
        .from(destinations)
        .innerJoin(
          connections,
          and(
            eq(connections.tenantId, destinations.tenantId),
            eq(connections.botId, destinations.botId),
            eq(connections.id, destinations.connectionId),
          ),
        )
        .where(
          and(
            eq(destinations.tenantId, scope.tenantId),
            eq(destinations.botId, scope.botId),
            eq(destinations.id, destinationId),
            eq(destinations.active, true),
            eq(connections.active, true),
          ),
        );
      if (!destination) throw new Error("Destination unavailable in execution scope");
      const [created] = await db
        .insert(conversations)
        .values({ ...scope, id: randomUUID(), destinationId, externalThread })
        .onConflictDoNothing()
        .returning({ id: conversations.id });
      if (created) return created.id;
      const [existing] = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.tenantId, scope.tenantId),
            eq(conversations.botId, scope.botId),
            eq(conversations.destinationId, destinationId),
            eq(conversations.externalThread, externalThread),
          ),
        );
      if (!existing) throw new Error("Conversation resolution failed");
      return existing.id;
    },

    async append(
      conversationId: string,
      input: {
        sourceEvent: string;
        direction: "incoming" | "agent" | "application";
        body: string;
        senderId?: string;
        eventTime: Date;
      },
    ) {
      await requireConversation(conversationId);
      const [created] = await db
        .insert(messages)
        .values({ ...scope, conversationId, id: randomUUID(), ...input })
        .onConflictDoNothing()
        .returning(visibleMessage);
      if (created) return { message: created, duplicate: false };
      const [existing] = await db
        .select(visibleMessage)
        .from(messages)
        .where(and(messageScope(conversationId), eq(messages.sourceEvent, input.sourceEvent)));
      if (!existing || existing.body !== input.body || existing.direction !== input.direction) {
        throw new Error("Conflicting source event");
      }
      return { message: existing, duplicate: true };
    },

    async history(conversationId: string, limit: number) {
      await requireConversation(conversationId);
      const bounded = z.number().int().min(1).max(200).parse(limit);
      return db
        .select(visibleMessage)
        .from(messages)
        .where(messageScope(conversationId))
        .orderBy(asc(messages.eventTime), asc(messages.id))
        .limit(bounded);
    },

    async search(conversationId: string, query: string, limit: number) {
      await requireConversation(conversationId);
      const phrase = z.string().trim().min(1).max(1000).parse(query);
      const bounded = z.number().int().min(1).max(100).parse(limit);
      return db
        .select(visibleMessage)
        .from(messages)
        .where(
          and(
            messageScope(conversationId),
            sql`to_tsvector('simple', ${messages.body}) @@ websearch_to_tsquery('simple', ${phrase})`,
          ),
        )
        .orderBy(asc(messages.eventTime), asc(messages.id))
        .limit(bounded);
    },

    // The caller must classify the extracted text under the configured system prompt.
    // This storage boundary independently rejects sources outside provider destinations.
    async retainKnowledge(conversationId: string, sourceMessageId: string, body: string) {
      const id = randomUUID();
      const content = z.string().trim().min(1).parse(body);
      const rows = await db.execute<{ id: string }>(sql`
        INSERT INTO ap_knowledge (tenant_id, bot_id, id, conversation_id, source_message_id, body)
        SELECT m.tenant_id, m.bot_id, ${id}, m.conversation_id, m.id, ${content}
        FROM ap_messages m
        JOIN ap_conversations c ON (m.tenant_id, m.bot_id, m.conversation_id) =
          (c.tenant_id, c.bot_id, c.id)
        JOIN ap_destinations d ON (c.tenant_id, c.bot_id, c.destination_id) =
          (d.tenant_id, d.bot_id, d.id)
        JOIN ap_connections p ON (d.tenant_id, d.bot_id, d.connection_id) =
          (p.tenant_id, p.bot_id, p.id)
        WHERE m.tenant_id = ${scope.tenantId} AND m.bot_id = ${scope.botId}
          AND m.conversation_id = ${conversationId} AND m.id = ${sourceMessageId}
          AND m.direction = 'incoming' AND d.provider AND d.active AND p.active
        RETURNING id
      `);
      if (rows.length !== 1) throw new Error("Shared knowledge source is not authorized");
      return id;
    },

    async sharedKnowledge() {
      return db
        .select({ id: knowledge.id, body: knowledge.body, createdAt: knowledge.createdAt })
        .from(knowledge)
        .where(and(eq(knowledge.tenantId, scope.tenantId), eq(knowledge.botId, scope.botId)))
        .orderBy(asc(knowledge.createdAt), asc(knowledge.id));
    },
  };
}
