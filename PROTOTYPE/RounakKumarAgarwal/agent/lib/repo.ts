// All database reads and writes. Every function takes the trusted scope and
// filters by tenant and bot, so no caller can reach another tenant's data.
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "./db/client.js";
import { bootstrapSpec } from "./config.js";
import type { TenantGrants } from "./db/schema.js";

const { tenants, bots, connections, destinations, participants, conversations, messages, botContext, interactions } = schema;

export interface BotScope {
  tenantId: string;
  botId: string;
  connectionId: string;
}

export interface TurnScope extends BotScope {
  conversationId: string;
  participantId: string;
  kind: "dm" | "group" | "provider_group";
}

type Owner = { tenantId: string; botId: string };

/** Search terms: a "quoted phrase" must match exactly; otherwise any word may match. */
function tsQuery(query: string) {
  const q = query.trim();
  if (/".+"/.test(q)) return sql`websearch_to_tsquery('english', ${q})`;
  const words = q.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
  return sql`websearch_to_tsquery('english', ${words.join(" or ") || q})`;
}

// ---------- Setup and settings ----------

/** Creates or updates the tenant, bot and connections described in .env. Safe to run repeatedly. */
export async function bootstrap(): Promise<{ tenantId: string; botId: string; connections: BotScope[] }> {
  const spec = bootstrapSpec();
  return db().transaction(async (tx) => {
    const [tenant] = await tx
      .insert(tenants)
      .values({ slug: spec.tenantSlug, name: spec.tenantName })
      .onConflictDoUpdate({ target: tenants.slug, set: { name: spec.tenantName } })
      .returning();
    // Settings and instructions are only seeded when the bot is first created.
    const [bot] = await tx
      .insert(bots)
      .values({
        tenantId: tenant.id,
        slug: spec.botSlug,
        name: spec.botName,
        timezone: spec.botTimezone,
        systemInstructions: spec.botSystemInstructions,
        requireMention: spec.botRequireMention,
      })
      .onConflictDoUpdate({ target: [bots.tenantId, bots.slug], set: { name: spec.botName, timezone: spec.botTimezone } })
      .returning();
    if (spec.botSystemInstructions && !bot.systemInstructions) {
      await tx.update(bots).set({ systemInstructions: spec.botSystemInstructions }).where(eq(bots.id, bot.id));
    }
    const scopes: BotScope[] = [];
    for (const c of spec.connections) {
      const [conn] = await tx
        .insert(connections)
        .values({ tenantId: tenant.id, botId: bot.id, platform: c.adapterName, adapterName: c.adapterName, externalIdentity: c.externalIdentity, credentialRef: c.credentialRef })
        .onConflictDoUpdate({ target: [connections.platform, connections.externalIdentity], set: { status: "active" } })
        .returning();
      scopes.push({ tenantId: tenant.id, botId: bot.id, connectionId: conn.id });
      // A destination belongs to the connection of the adapter named in its channel id.
      for (const channelId of spec.providerDestinations.filter((d) => d.startsWith(`${c.adapterName}:`))) {
        await tx
          .insert(destinations)
          .values({ tenantId: tenant.id, botId: bot.id, connectionId: conn.id, externalId: channelId, role: "provider" })
          .onConflictDoUpdate({ target: [destinations.connectionId, destinations.externalId], set: { role: "provider" } });
      }
    }
    // Optional first owners, so someone can sign in to the dashboard right away.
    for (const email of spec.ownerEmails) {
      await tx.insert(schema.tenantMembers).values({ tenantId: tenant.id, email, role: "owner" }).onConflictDoNothing();
    }
    return { tenantId: tenant.id, botId: bot.id, connections: scopes };
  });
}

/** Bot settings combined with the tenant's grants: a feature is on only if both allow it. */
export async function botSettings(scope: Owner) {
  const [row] = await db()
    .select({ bot: bots, grants: tenants.grants })
    .from(bots)
    .innerJoin(tenants, eq(tenants.id, bots.tenantId))
    .where(and(eq(bots.id, scope.botId), eq(bots.tenantId, scope.tenantId)));
  if (!row) return null;
  const { bot, grants } = row;
  return {
    name: bot.name,
    systemInstructions: bot.systemInstructions,
    timezone: bot.timezone,
    requireMention: bot.requireMention,
    attachments: Boolean(grants.attachments) && bot.attachmentsEnabled,
    voiceInput: Boolean(grants.voiceInput) && bot.voiceInputEnabled,
    internet: Boolean(grants.internet) && bot.internetAccess,
  };
}

export type BotToggles = Partial<Pick<typeof bots.$inferInsert, "requireMention" | "attachmentsEnabled" | "voiceInputEnabled" | "internetAccess" | "systemInstructions" | "timezone">>;

/** Used by `npm run bot:settings` until the dashboard exists. */
export async function updateBot(scope: Owner, changes: BotToggles) {
  await db().update(bots).set({ ...changes, updatedAt: new Date() }).where(and(eq(bots.id, scope.botId), eq(bots.tenantId, scope.tenantId)));
}

export async function updateTenantGrants(tenantId: string, changes: TenantGrants) {
  const [t] = await db().select({ grants: tenants.grants }).from(tenants).where(eq(tenants.id, tenantId));
  await db().update(tenants).set({ grants: { ...t?.grants, ...changes } }).where(eq(tenants.id, tenantId));
}

// ---------- Connections and channels ----------

/** Which tenant/bot the connection behind an adapter belongs to (only active ones). */
export async function scopeForAdapter(adapterName: string): Promise<BotScope | null> {
  const [row] = await db()
    .select({ tenantId: connections.tenantId, botId: connections.botId, connectionId: connections.id })
    .from(connections)
    .where(and(eq(connections.adapterName, adapterName), eq(connections.status, "active")));
  return adapterName === "web" ? null : (row ?? null);
}

export async function connectionById(scope: Owner, connectionId: string) {
  const [row] = await db()
    .select()
    .from(connections)
    .where(and(eq(connections.id, connectionId), eq(connections.tenantId, scope.tenantId), eq(connections.botId, scope.botId)));
  return row ?? null;
}

/**
 * Web chat (the dashboard's Chat view): the bot comes from the conversation id the browser
 * sends ("<botId>.<random>"), and the signed-in user must belong to that bot's tenant (or be a
 * platform admin). Each bot gets one "web" connection, created on first use.
 */
export async function webChatScope(botId: string, authUserId: string, isPlatformAdmin: (email: string) => boolean): Promise<BotScope | null> {
  if (!/^[0-9a-f-]{36}$/.test(botId)) return null;
  const [bot] = await db().select({ id: bots.id, tenantId: bots.tenantId }).from(bots).where(eq(bots.id, botId));
  const [user] = await db().select({ email: schema.authUsers.email }).from(schema.authUsers).where(eq(schema.authUsers.id, authUserId));
  if (!bot || !user) return null;
  const email = user.email.toLowerCase();
  if (!isPlatformAdmin(email)) {
    const [member] = await db()
      .select({ id: schema.tenantMembers.id })
      .from(schema.tenantMembers)
      .where(and(eq(schema.tenantMembers.tenantId, bot.tenantId), sql`lower(${schema.tenantMembers.email}) = ${email}`));
    if (!member) return null;
  }
  const [conn] = await db()
    .insert(connections)
    .values({ tenantId: bot.tenantId, botId: bot.id, platform: "web", adapterName: "web", externalIdentity: `web:${bot.id}`, credentialRef: "none (dashboard sign-in)" })
    .onConflictDoUpdate({ target: [connections.platform, connections.externalIdentity], set: { platform: "web" } })
    .returning();
  if (conn.status !== "active") return null;
  return { tenantId: bot.tenantId, botId: bot.id, connectionId: conn.id };
}

export async function isProviderDestination(scope: BotScope, channelId: string): Promise<boolean> {
  const [row] = await db()
    .select({ id: destinations.id })
    .from(destinations)
    .where(
      and(
        eq(destinations.tenantId, scope.tenantId),
        eq(destinations.botId, scope.botId),
        eq(destinations.connectionId, scope.connectionId),
        eq(destinations.externalId, channelId),
        eq(destinations.role, "provider"),
      ),
    );
  return Boolean(row);
}

/** Where a question can be handed to right now: a provider destination on an active connection. */
export async function providerRoutes(scope: Owner) {
  return db()
    .select({ externalId: destinations.externalId, adapterName: connections.adapterName })
    .from(destinations)
    .innerJoin(connections, eq(connections.id, destinations.connectionId))
    .where(
      and(
        eq(destinations.tenantId, scope.tenantId),
        eq(destinations.botId, scope.botId),
        eq(destinations.role, "provider"),
        eq(connections.status, "active"),
      ),
    );
}

// ---------- People, conversations, messages ----------

export async function upsertParticipant(scope: BotScope, externalId: string, displayName: string) {
  const [row] = await db()
    .insert(participants)
    .values({ ...scope, externalId, displayName })
    .onConflictDoUpdate({ target: [participants.connectionId, participants.externalId], set: { displayName } })
    .returning();
  return row;
}

export async function upsertConversation(scope: BotScope, platform: string, adapterThreadId: string, kind: TurnScope["kind"]) {
  const [row] = await db()
    .insert(conversations)
    .values({ ...scope, platform, adapterThreadId, kind })
    .onConflictDoUpdate({ target: [conversations.connectionId, conversations.adapterThreadId], set: { kind } })
    .returning();
  return row;
}

export async function conversationById(scope: Owner, conversationId: string) {
  const [row] = await db()
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, scope.tenantId), eq(conversations.botId, scope.botId)));
  return row ?? null;
}

export async function participantById(scope: Owner, participantId: string) {
  const [row] = await db()
    .select()
    .from(participants)
    .where(and(eq(participants.id, participantId), eq(participants.tenantId, scope.tenantId), eq(participants.botId, scope.botId)));
  return row ?? null;
}

/** Saves a message. Returns false if it was already saved (the platform delivered it twice). */
export async function recordMessage(input: {
  scope: Owner & { conversationId: string };
  role: "user" | "agent" | "provider" | "system";
  participantId?: string | null;
  externalMessageId?: string | null;
  replyToExternalId?: string | null;
  text: string;
  sentAt?: Date;
}): Promise<boolean> {
  const rows = await db()
    .insert(messages)
    .values({
      tenantId: input.scope.tenantId,
      botId: input.scope.botId,
      conversationId: input.scope.conversationId,
      role: input.role,
      participantId: input.participantId ?? null,
      externalMessageId: input.externalMessageId ?? null,
      replyToExternalId: input.replyToExternalId ?? null,
      text: input.text,
      sentAt: input.sentAt ?? new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: messages.id });
  return rows.length > 0;
}

/** Full-text search in ONE conversation, best matches first (spec §6). */
export async function searchConversation(scope: Owner & { conversationId: string }, query: string, limit: number, offset: number) {
  const tq = tsQuery(query);
  return db()
    .select({ messageId: messages.id, role: messages.role, text: messages.text, sentAt: messages.sentAt })
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, scope.tenantId),
        eq(messages.botId, scope.botId),
        eq(messages.conversationId, scope.conversationId),
        sql`${messages.search} @@ ${tq}`,
      ),
    )
    .orderBy(desc(sql`ts_rank(${messages.search}, ${tq})`), desc(messages.sentAt))
    .limit(limit)
    .offset(offset);
}

export async function getMessage(scope: Owner & { conversationId: string }, messageId: string) {
  const [row] = await db()
    .select({ messageId: messages.id, role: messages.role, text: messages.text, sentAt: messages.sentAt })
    .from(messages)
    .where(
      and(
        eq(messages.id, messageId),
        eq(messages.tenantId, scope.tenantId),
        eq(messages.botId, scope.botId),
        eq(messages.conversationId, scope.conversationId),
      ),
    );
  return row ?? null;
}

// ---------- Provider-supplied context ----------

/** Shared items plus this conversation's own items. Expired and retired items are skipped. */
export async function searchBotContext(scope: Owner & { conversationId: string }, query: string) {
  const tq = tsQuery(query);
  return db()
    .select({ id: botContext.id, scope: botContext.scope, content: botContext.content, validUntil: botContext.validUntil, createdAt: botContext.createdAt })
    .from(botContext)
    .where(
      and(
        eq(botContext.tenantId, scope.tenantId),
        eq(botContext.botId, scope.botId),
        eq(botContext.active, true),
        sql`(${botContext.scope} = 'shared' OR (${botContext.scope} = 'conversation' AND ${botContext.conversationId} = ${scope.conversationId}))`,
        sql`(${botContext.validUntil} IS NULL OR ${botContext.validUntil} > now())`,
        sql`${botContext.search} @@ ${tq}`,
      ),
    )
    .orderBy(desc(sql`ts_rank(${botContext.search}, ${tq})`), desc(botContext.createdAt))
    .limit(8);
}

/** Saves context. Callers decide who may write shared context (see the remember tool). */
export async function storeBotContext(input: Owner & {
  scope: "shared" | "conversation";
  conversationId: string;
  content: string;
  validUntil: Date | null;
  interactionId?: string | null;
}) {
  const [row] = await db()
    .insert(botContext)
    .values({
      tenantId: input.tenantId,
      botId: input.botId,
      scope: input.scope,
      conversationId: input.scope === "conversation" ? input.conversationId : null,
      content: input.content,
      validUntil: input.validUntil,
      interactionId: input.interactionId ?? null,
    })
    .returning({ id: botContext.id });
  return row;
}

export async function retireBotContext(scope: Owner, contextId: string) {
  const rows = await db()
    .update(botContext)
    .set({ active: false })
    .where(and(eq(botContext.id, contextId), eq(botContext.tenantId, scope.tenantId), eq(botContext.botId, scope.botId)))
    .returning({ id: botContext.id });
  return rows.length > 0;
}

// ---------- Handoffs to the provider team (interactions) ----------

export async function openInteraction(input: Owner & {
  conversationId: string;
  adapterThreadId: string;
  requesterId: string;
  summary: string;
  sharedContext: string | null;
}) {
  const [row] = await db()
    .insert(interactions)
    .values({
      tenantId: input.tenantId,
      botId: input.botId,
      originConversationId: input.conversationId,
      originAdapterThreadId: input.adapterThreadId,
      requesterId: input.requesterId,
      summary: input.summary,
      sharedContext: input.sharedContext,
    })
    .returning();
  return row;
}

/** Records where the request was posted for the team. */
export async function setProviderPost(interactionId: string, destination: string, messageId: string | null) {
  await db().update(interactions).set({ providerAdapterThreadId: destination, providerMessageId: messageId }).where(eq(interactions.id, interactionId));
}

/** Used when posting to the team failed, so no false pending request remains. */
export async function cancelInteraction(interactionId: string) {
  await db().update(interactions).set({ status: "cancelled" }).where(eq(interactions.id, interactionId));
}

/** Finds a request by its id or its short reference (e.g. "#B139E8"). */
export async function findInteraction(scope: Owner, idOrRef: string) {
  const key = idOrRef.trim().replace(/^#/, "").toLowerCase();
  if (!/^[0-9a-f-]{4,36}$/.test(key)) return null;
  const rows = await db()
    .select()
    .from(interactions)
    .where(and(eq(interactions.tenantId, scope.tenantId), eq(interactions.botId, scope.botId), sql`${interactions.id}::text like ${key + "%"}`))
    .limit(2);
  return rows.length === 1 ? rows[0] : null; // ambiguous prefixes match nothing
}

/** Saves the team's answer the first time; returns null if one was already saved. */
export async function recordInteractionResponse(interactionId: string, response: string, responderExternalId: string) {
  const rows = await db()
    .update(interactions)
    .set({ status: "response_received", response, responderExternalId, respondedAt: new Date() })
    .where(and(eq(interactions.id, interactionId), eq(interactions.status, "open")))
    .returning();
  return rows[0] ?? null;
}

export async function resolveInteraction(scope: Owner, interactionId: string) {
  const rows = await db()
    .update(interactions)
    .set({ status: "resolved", resolvedAt: new Date() })
    .where(and(eq(interactions.id, interactionId), eq(interactions.tenantId, scope.tenantId), eq(interactions.botId, scope.botId)))
    .returning({ id: interactions.id });
  return rows.length > 0;
}

/** This person's unfinished requests (to avoid forwarding the same question twice). */
export async function openInteractionsFor(scope: Owner & { participantId: string }) {
  return db()
    .select({ id: interactions.id, summary: interactions.summary, status: interactions.status, createdAt: interactions.createdAt })
    .from(interactions)
    .where(
      and(
        eq(interactions.tenantId, scope.tenantId),
        eq(interactions.botId, scope.botId),
        eq(interactions.requesterId, scope.participantId),
        sql`${interactions.status} in ('open', 'response_received')`,
      ),
    )
    .orderBy(desc(interactions.createdAt))
    .limit(20);
}

/** All questions still waiting for the team, for the provider channel. */
export async function openInteractionsForBot(scope: Owner) {
  return db()
    .select({ id: interactions.id, summary: interactions.summary, status: interactions.status, createdAt: interactions.createdAt })
    .from(interactions)
    .where(and(eq(interactions.tenantId, scope.tenantId), eq(interactions.botId, scope.botId), eq(interactions.status, "open")))
    .orderBy(interactions.createdAt)
    .limit(30);
}
