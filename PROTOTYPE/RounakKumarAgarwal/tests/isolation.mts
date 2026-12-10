// `npm run test:isolation`: conversation context and history never leak (spec §2.3, §6).
// Creates throwaway conversations on the first bot's connection and checks:
//   - conversation-scoped context is visible only in its own conversation
//   - shared context is visible everywhere
//   - history search only returns the current conversation's messages
//   - dashboard reads and writes never cross tenants, and web chat history is per user
import { eq } from "drizzle-orm";
import * as dash from "../agent/lib/dashboard.js";
import { db, getPool, schema } from "../agent/lib/db/client.js";
import { recordMessage, searchBotContext, searchConversation, storeBotContext, upsertConversation } from "../agent/lib/repo.js";

const [conn] = await db().select().from(schema.connections).limit(1);
if (!conn) throw new Error("Run `npm run setup` first, then open the bot's web chat once (or configure Discord/WhatsApp)");
const base = { tenantId: conn.tenantId, botId: conn.botId, connectionId: conn.id };
const adapter = conn.adapterName;
const run = Date.now().toString(36);
const a = await upsertConversation(base, adapter!, `${adapter}:test-${run}:a`, "dm");
const b = await upsertConversation(base, adapter!, `${adapter}:test-${run}:b`, "dm");
const owner = { tenantId: base.tenantId, botId: base.botId };

await storeBotContext({ ...owner, scope: "conversation", conversationId: a.id, content: `Zebrafish deadline moved to Friday ${run}`, validUntil: null });
await storeBotContext({ ...owner, scope: "shared", conversationId: a.id, content: `Quokka meetup is every Monday ${run}`, validUntil: null });
await recordMessage({ scope: { ...owner, conversationId: a.id }, role: "user", text: `my private walrus code is ${run}` });

const has = (rows: { content?: string; text?: string }[], word: string) => rows.some((r) => (r.content ?? r.text ?? "").includes(word));
const checks: [string, boolean][] = [
  ["conversation context visible in its own conversation", has(await searchBotContext({ ...owner, conversationId: a.id }, "zebrafish deadline"), run)],
  ["conversation context hidden from another conversation", !has(await searchBotContext({ ...owner, conversationId: b.id }, "zebrafish deadline"), run)],
  ["shared context visible in another conversation", has(await searchBotContext({ ...owner, conversationId: b.id }, "quokka meetup"), run)],
  ["history search finds its own conversation's message", has(await searchConversation({ ...owner, conversationId: a.id }, "walrus code", 5, 0), run)],
  ["history search never returns another conversation's message", !has(await searchConversation({ ...owner, conversationId: b.id }, "walrus code", 5, 0), run)],
];

// Dashboard: a second tenant can't read or change the first tenant's bot.
const other = await dash.createTenant(`Isolation test ${run}`, `iso-${run}@example.test`);
const otherBot = await dash.createBot(other.id, { name: "Other bot" });
const before = await dash.botInTenant(base.tenantId, base.botId);
await dash.editBot(other.id, base.botId, { name: `hijacked ${run}` });
const after = await dash.botInTenant(base.tenantId, base.botId);
const [sharedRow] = await dash.listSharedContext(base.tenantId, base.botId);
checks.push(
  ["another tenant cannot rename this tenant's bot", after?.name === before?.name],
  ["another tenant cannot see this tenant's bot", (await dash.botInTenant(other.id, base.botId)) === null],
  ["another tenant cannot retire this tenant's shared context", sharedRow ? !(await dash.retireSharedContext(other.id, otherBot.id, sharedRow.id)) : true],
);

// Web chat history: each signed-in user sees only their own conversations.
const webA = await upsertConversation(base, "web", `web:userA${run}:${base.botId}.x`, "dm");
await recordMessage({ scope: { ...owner, conversationId: webA.id }, role: "user", text: `penguin secret ${run}` });
checks.push(
  ["web chat transcript visible to its own user", (await dash.webTranscript(base.tenantId, base.botId, `userA${run}`, `${base.botId}.x`)).length === 1],
  ["web chat transcript hidden from another user", (await dash.webTranscript(base.tenantId, base.botId, `userB${run}`, `${base.botId}.x`)).length === 0],
  ["web chat list hidden from another user", (await dash.webConversations(base.tenantId, base.botId, `userB${run}`)).length === 0],
);
await db().delete(schema.tenantMembers).where(eq(schema.tenantMembers.tenantId, other.id));
await db().delete(schema.bots).where(eq(schema.bots.id, otherBot.id));
await db().delete(schema.tenants).where(eq(schema.tenants.id, other.id));

for (const [name, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
await getPool().end();
if (checks.some(([, ok]) => !ok)) process.exit(1);
