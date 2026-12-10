// Deployment-wide settings from environment variables (spec §7.3).
// Per-bot settings (mention, attachments, ...) live in the database instead.
// Everything is read lazily because eve also loads these modules at build time.
import { z } from "zod";

const aiConfigSchema = z.object({
  base_url: z.string().url(),
  model: z.string().optional(),
  api_key: z.string().optional(),
});
export type AiConfig = z.infer<typeof aiConfigSchema>;

/** CHATBOT_AI_CONFIG: one OpenAI-compatible endpoint as JSON. */
export function aiConfig(): AiConfig {
  const raw = process.env.CHATBOT_AI_CONFIG;
  if (!raw) throw new Error("CHATBOT_AI_CONFIG is required (JSON with base_url, optional model and api_key)");
  return aiConfigSchema.parse(JSON.parse(raw));
}

/** Model context size in tokens; eve needs it to know when to compact. */
export function modelContextWindow(): number {
  const n = Number(process.env.CHATBOT_MODEL_CONTEXT_WINDOW ?? 128_000);
  if (!Number.isInteger(n) || n < 4_000) throw new Error("CHATBOT_MODEL_CONTEXT_WINDOW must be an integer >= 4000");
  return n;
}

/** CHATBOT_CONTEXT: extra system text for every bot. Required, may be empty. */
export function chatbotContext(): string {
  const v = process.env.CHATBOT_CONTEXT;
  if (v === undefined) throw new Error("CHATBOT_CONTEXT is required (non-secret text; may be empty)");
  return v;
}

export function databaseUrl(): string {
  const v = process.env.DATABASE_URL;
  if (!v) throw new Error("DATABASE_URL is required");
  return v;
}

/**
 * `npm run setup` creates a first tenant and bot plus a connection for each configured
 * adapter, from these BOOTSTRAP_* values. More tenants and bots are made in the dashboard. Bot settings are only seeded
 * on first creation; after that, the database is the source of truth.
 */
export function bootstrapSpec() {
  const list = (v?: string) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const flag = (v: string | undefined, fallback: boolean) => (v === undefined || v === "" ? fallback : v === "true");
  return {
    tenantSlug: process.env.BOOTSTRAP_TENANT_SLUG ?? "default",
    tenantName: process.env.BOOTSTRAP_TENANT_NAME ?? "Default tenant",
    botSlug: process.env.BOOTSTRAP_BOT_SLUG ?? "front-desk",
    botName: process.env.BOOTSTRAP_BOT_NAME ?? "Front Desk",
    botTimezone: process.env.BOOTSTRAP_BOT_TIMEZONE ?? "UTC",
    botSystemInstructions: process.env.BOOTSTRAP_BOT_SYSTEM_INSTRUCTIONS || null,
    botRequireMention: flag(process.env.BOOTSTRAP_BOT_REQUIRE_MENTION, true),
    // One connection per adapter that has credentials: [adapter name, its platform identity].
    connections: adapterIdentities(),
    // Where handoffs go: Chat SDK channel ids, e.g. discord:<server>:<channel> or whatsapp:<number id>:<staff number>.
    providerDestinations: list(process.env.BOOTSTRAP_PROVIDER_DESTINATIONS).map(checkChannelId),
    // Emails made owners of the tenant (they sign in with Google).
    ownerEmails: list(process.env.BOOTSTRAP_TENANT_OWNER_EMAILS).map((e) => e.toLowerCase()),
  };
}

/** The adapters this deployment has credentials for, with the identity each connects as. */
export function adapterIdentities(): { adapterName: string; externalIdentity: string; credentialRef: string }[] {
  const out = [];
  if (process.env.DISCORD_APPLICATION_ID)
    out.push({ adapterName: "discord", externalIdentity: process.env.DISCORD_APPLICATION_ID, credentialRef: "env:DISCORD_BOT_TOKEN" });
  if (process.env.WHATSAPP_PHONE_NUMBER_ID)
    out.push({ adapterName: "whatsapp", externalIdentity: process.env.WHATSAPP_PHONE_NUMBER_ID, credentialRef: "env:WHATSAPP_ACCESS_TOKEN" });
  return out;
}

function checkChannelId(value: string): string {
  if (!/^[a-z]+:[^:\s]+/.test(value)) {
    throw new Error(`BOOTSTRAP_PROVIDER_DESTINATIONS entry "${value}" is not a Chat SDK channel id (adapter:...)`);
  }
  return value;
}

/** The address people open in the browser, e.g. http://localhost:8080. */
export function publicUrl(): string {
  return (process.env.PUBLIC_URL || "http://localhost:8080").replace(/\/$/, "");
}

/** Platform administrators, by email (deployment setting). */
export function platformAdminEmails(): Set<string> {
  return new Set((process.env.PLATFORM_ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
}
