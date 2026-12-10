// `npm run bot:settings` shows the bot's settings; pass key=value pairs to change them.
// A stand-in for the dashboard. Examples:
//   npm run bot:settings -- requireMention=false
//   npm run bot:settings -- grant.attachments=true attachmentsEnabled=true
import { adapterIdentities } from "../agent/lib/config.js";
import { getPool } from "../agent/lib/db/client.js";
import { botSettings, scopeForAdapter, updateBot, updateTenantGrants, type BotToggles } from "../agent/lib/repo.js";
import type { TenantGrants } from "../agent/lib/db/schema.js";

const BOT_FLAGS = ["requireMention", "attachmentsEnabled", "voiceInputEnabled", "internetAccess"] as const;
const BOT_TEXT = ["systemInstructions", "timezone"] as const;
const GRANTS = ["attachments", "voiceInput", "internet", "scheduleOverrides"] as const;

const scope = await scopeForAdapter(adapterIdentities()[0]?.adapterName ?? "");
if (!scope) throw new Error("No bot found. Run `npm run setup` first.");

const bot: BotToggles = {};
const grants: TenantGrants = {};
for (const arg of process.argv.slice(2)) {
  const eq = arg.indexOf("=");
  const [key, value] = [arg.slice(0, eq), arg.slice(eq + 1)];
  if (eq < 1) throw new Error(`Expected key=value, got "${arg}"`);
  const bool = () => {
    if (value !== "true" && value !== "false") throw new Error(`${key} must be true or false`);
    return value === "true";
  };
  if ((BOT_FLAGS as readonly string[]).includes(key)) bot[key as (typeof BOT_FLAGS)[number]] = bool();
  else if ((BOT_TEXT as readonly string[]).includes(key)) bot[key as (typeof BOT_TEXT)[number]] = value;
  else if (key.startsWith("grant.") && (GRANTS as readonly string[]).includes(key.slice(6))) grants[key.slice(6) as (typeof GRANTS)[number]] = bool();
  else throw new Error(`Unknown setting "${key}". Bot: ${[...BOT_FLAGS, ...BOT_TEXT].join(", ")}. Tenant: ${GRANTS.map((g) => `grant.${g}`).join(", ")}`);
}

if (Object.keys(bot).length) await updateBot(scope, bot);
if (Object.keys(grants).length) await updateTenantGrants(scope.tenantId, grants);

console.log("Effective settings (a feature is on only if the tenant grant and the bot toggle are both on):");
console.log(await botSettings(scope));
await getPool().end();
