DROP INDEX "interactions_provider_thread";--> statement-breakpoint
ALTER TABLE "interactions" ADD COLUMN "provider_message_id" text;--> statement-breakpoint
CREATE INDEX "interactions_provider_destination" ON "interactions" USING btree ("provider_adapter_thread_id");--> statement-breakpoint
-- Destinations now store full Chat SDK channel ids ("discord:<guild>:<channel>").
UPDATE "destinations" SET "external_id" = 'discord:' || "external_id" WHERE "external_id" NOT LIKE '%:%:%';
