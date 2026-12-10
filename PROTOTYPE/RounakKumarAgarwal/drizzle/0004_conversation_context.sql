ALTER TABLE "bot_context" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "bot_context" ADD CONSTRAINT "bot_context_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Person-scoped context becomes conversation-scoped (no per-person memory, spec §2.2/§2.3).
UPDATE "bot_context" bc SET "conversation_id" = i."origin_conversation_id", "scope" = 'conversation'
  FROM "interactions" i WHERE bc."scope" = 'user' AND bc."interaction_id" = i."id";--> statement-breakpoint
DELETE FROM "bot_context" WHERE "scope" = 'user';--> statement-breakpoint
UPDATE "bot_context" SET "scope" = 'shared' WHERE "scope" = 'general';
