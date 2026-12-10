// Data for the web dashboards. Callers (web/server/api.ts) check the viewer's role first;
// every function here is still scoped by tenant (and bot), never by an id alone.
import { and, asc, count, desc, eq, ilike, inArray, sql } from "drizzle-orm";
import { db, schema } from "./db/client.js";
import type { TenantGrants } from "./db/schema.js";

const { tenants, bots, connections, destinations, conversations, messages, botContext, interactions, tenantMembers, authUsers } = schema;

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "item";

// ---------- Tenants and members ----------

/** Self-registration: a signed-in person creates a tenant and becomes its owner. */
export async function createTenant(name: string, ownerEmail: string) {
  return db().transaction(async (tx) => {
    const base = slugify(name);
    const [{ n }] = await tx.select({ n: count() }).from(tenants).where(ilike(tenants.slug, `${base}%`));
    const [tenant] = await tx.insert(tenants).values({ name, slug: n ? `${base}-${n + 1}` : base }).returning();
    await tx.insert(tenantMembers).values({ tenantId: tenant.id, email: ownerEmail.toLowerCase(), role: "owner" });
    return tenant;
  });
}

export async function tenantById(tenantId: string) {
  const [t] = await db().select().from(tenants).where(eq(tenants.id, tenantId));
  return t ?? null;
}

export async function listMembers(tenantId: string) {
  return db().select().from(tenantMembers).where(eq(tenantMembers.tenantId, tenantId)).orderBy(asc(tenantMembers.email));
}

export async function addMember(tenantId: string, email: string, role: "owner" | "admin" | "member") {
  await db()
    .insert(tenantMembers)
    .values({ tenantId, email: email.toLowerCase(), role })
    .onConflictDoUpdate({ target: [tenantMembers.tenantId, tenantMembers.email], set: { role } });
}

/** Removes a member, but never the last owner. */
export async function removeMember(tenantId: string, memberId: string): Promise<boolean> {
  return db().transaction(async (tx) => {
    const [m] = await tx.select().from(tenantMembers).where(and(eq(tenantMembers.id, memberId), eq(tenantMembers.tenantId, tenantId)));
    if (!m) return false;
    if (m.role === "owner") {
      const [{ n }] = await tx.select({ n: count() }).from(tenantMembers).where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.role, "owner")));
      if (n <= 1) return false;
    }
    await tx.delete(tenantMembers).where(eq(tenantMembers.id, memberId));
    return true;
  });
}

// ---------- Bots ----------

export async function listBots(tenantId: string) {
  return db().select().from(bots).where(eq(bots.tenantId, tenantId)).orderBy(asc(bots.name));
}

export async function botInTenant(tenantId: string, botId: string) {
  const [b] = await db().select().from(bots).where(and(eq(bots.id, botId), eq(bots.tenantId, tenantId)));
  return b ?? null;
}

/** The tenant that owns a bot (used to check the viewer's role before anything else). */
export async function botTenant(botId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/.test(botId)) return null;
  const [b] = await db().select({ tenantId: bots.tenantId }).from(bots).where(eq(bots.id, botId));
  return b?.tenantId ?? null;
}

export async function createBot(tenantId: string, input: { name: string; systemInstructions?: string | null; timezone?: string }) {
  const base = slugify(input.name);
  const [{ n }] = await db().select({ n: count() }).from(bots).where(and(eq(bots.tenantId, tenantId), ilike(bots.slug, `${base}%`)));
  const [bot] = await db()
    .insert(bots)
    .values({ tenantId, name: input.name, slug: n ? `${base}-${n + 1}` : base, systemInstructions: input.systemInstructions || null, timezone: input.timezone || "UTC" })
    .returning();
  return bot;
}

export type BotEdit = Partial<{
  name: string;
  systemInstructions: string | null;
  timezone: string;
  requireMention: boolean;
  attachmentsEnabled: boolean;
  voiceInputEnabled: boolean;
  internetAccess: boolean;
}>;

/**
 * Saves bot settings. A toggle the platform admin has not granted to the tenant can be
 * turned off but not on (spec §1.2): returns the names of refused toggles.
 */
export async function editBot(tenantId: string, botId: string, edit: BotEdit): Promise<{ refused: string[] }> {
  const tenant = await tenantById(tenantId);
  const grants: TenantGrants = tenant?.grants ?? {};
  const gated: [keyof BotEdit, keyof TenantGrants][] = [
    ["attachmentsEnabled", "attachments"],
    ["voiceInputEnabled", "voiceInput"],
    ["internetAccess", "internet"],
  ];
  const refused = gated.filter(([field, grant]) => edit[field] === true && !grants[grant]).map(([field]) => field);
  if (refused.length) return { refused };
  await db().update(bots).set({ ...edit, updatedAt: new Date() }).where(and(eq(bots.id, botId), eq(bots.tenantId, tenantId)));
  return { refused: [] };
}

// ---------- Connections and destinations ----------

export async function listConnections(tenantId: string, botId: string) {
  return db()
    .select({ id: connections.id, platform: connections.platform, externalIdentity: connections.externalIdentity, status: connections.status, createdAt: connections.createdAt })
    .from(connections)
    .where(and(eq(connections.tenantId, tenantId), eq(connections.botId, botId)))
    .orderBy(asc(connections.platform));
}

export async function setConnectionStatus(tenantId: string, botId: string, connectionId: string, status: "active" | "revoked") {
  const rows = await db()
    .update(connections)
    .set({ status })
    .where(and(eq(connections.id, connectionId), eq(connections.tenantId, tenantId), eq(connections.botId, botId)))
    .returning({ id: connections.id });
  return rows.length > 0;
}

export async function listDestinations(tenantId: string, botId: string) {
  return db()
    .select({ id: destinations.id, externalId: destinations.externalId, role: destinations.role, label: destinations.label, platform: connections.platform })
    .from(destinations)
    .innerJoin(connections, eq(connections.id, destinations.connectionId))
    .where(and(eq(destinations.tenantId, tenantId), eq(destinations.botId, botId)))
    .orderBy(asc(destinations.externalId));
}

/**
 * Links a channel to the bot. The channel id is a Chat SDK channel id ("discord:<server>:<channel>",
 * "whatsapp:<number id>:<staff number>"); it must belong to one of this bot's connections.
 */
export async function addDestination(tenantId: string, botId: string, input: { externalId: string; role: "provider" | "member"; label?: string | null }) {
  const adapter = input.externalId.split(":")[0];
  const [conn] = await db()
    .select({ id: connections.id })
    .from(connections)
    .where(and(eq(connections.tenantId, tenantId), eq(connections.botId, botId), eq(connections.adapterName, adapter), eq(connections.status, "active")));
  if (!conn) return { ok: false as const, error: `This bot has no active ${adapter} connection.` };
  await db()
    .insert(destinations)
    .values({ tenantId, botId, connectionId: conn.id, externalId: input.externalId, role: input.role, label: input.label || null })
    .onConflictDoUpdate({ target: [destinations.connectionId, destinations.externalId], set: { role: input.role, label: input.label || null } });
  return { ok: true as const };
}

export async function removeDestination(tenantId: string, botId: string, destinationId: string) {
  const rows = await db()
    .delete(destinations)
    .where(and(eq(destinations.id, destinationId), eq(destinations.tenantId, tenantId), eq(destinations.botId, botId)))
    .returning({ id: destinations.id });
  return rows.length > 0;
}

// ---------- Shared context ----------

export async function listSharedContext(tenantId: string, botId: string) {
  return db()
    .select({ id: botContext.id, content: botContext.content, validUntil: botContext.validUntil, createdAt: botContext.createdAt })
    .from(botContext)
    .where(and(eq(botContext.tenantId, tenantId), eq(botContext.botId, botId), eq(botContext.scope, "shared"), eq(botContext.active, true)))
    .orderBy(desc(botContext.createdAt));
}

/** Shared context typed in by a provider admin (the same kind the team adds in chat). */
export async function addSharedContext(tenantId: string, botId: string, content: string, validUntil: Date | null) {
  await db().insert(botContext).values({ tenantId, botId, scope: "shared", content, validUntil });
}

export async function retireSharedContext(tenantId: string, botId: string, contextId: string) {
  const rows = await db()
    .update(botContext)
    .set({ active: false })
    .where(and(eq(botContext.id, contextId), eq(botContext.tenantId, tenantId), eq(botContext.botId, botId), eq(botContext.scope, "shared")))
    .returning({ id: botContext.id });
  return rows.length > 0;
}

export async function listRequests(tenantId: string, botId: string) {
  return db()
    .select({ id: interactions.id, summary: interactions.summary, status: interactions.status, response: interactions.response, createdAt: interactions.createdAt })
    .from(interactions)
    .where(and(eq(interactions.tenantId, tenantId), eq(interactions.botId, botId)))
    .orderBy(desc(interactions.createdAt))
    .limit(50);
}

// ---------- Web chat history (the Chat view) ----------

/** The signed-in user's own web conversations with a bot. Thread ids hold the user id. */
export async function webConversations(tenantId: string, botId: string, authUserId: string) {
  const rows = await db()
    .select({
      id: conversations.id,
      threadId: conversations.adapterThreadId,
      createdAt: conversations.createdAt,
      title: sql<string>`(select left(m.text, 60) from ${messages} m where m.conversation_id = "conversations"."id" and m.role = 'user' order by m.sent_at limit 1)`,
    })
    .from(conversations)
    .where(and(eq(conversations.tenantId, tenantId), eq(conversations.botId, botId), eq(conversations.platform, "web"), ilike(conversations.adapterThreadId, `web:${authUserId}:%`)))
    .orderBy(desc(conversations.createdAt));
  return rows.map((r) => ({ ...r, conversationKey: r.threadId.split(":")[2] }));
}

/** The saved transcript of one of the user's own web conversations (canonical history). */
export async function webTranscript(tenantId: string, botId: string, authUserId: string, conversationKey: string) {
  const threadId = `web:${authUserId}:${conversationKey}`;
  const [conv] = await db()
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.tenantId, tenantId), eq(conversations.botId, botId), eq(conversations.adapterThreadId, threadId)));
  if (!conv) return [];
  return db()
    .select({ id: messages.id, role: messages.role, text: messages.text, sentAt: messages.sentAt })
    .from(messages)
    .where(and(eq(messages.conversationId, conv.id), inArray(messages.role, ["user", "agent"])))
    .orderBy(asc(messages.sentAt), asc(messages.createdAt));
}

// ---------- Platform administration ----------

export async function listAllTenants() {
  return db()
    .select({ id: tenants.id, name: tenants.name, slug: tenants.slug, grants: tenants.grants, createdAt: tenants.createdAt, bots: sql<number>`(select count(*)::int from ${bots} b where b.tenant_id = "tenants"."id")` })
    .from(tenants)
    .orderBy(asc(tenants.name));
}

export async function setTenantGrants(tenantId: string, grants: TenantGrants) {
  return db().transaction(async (tx) => {
    const [t] = await tx.update(tenants).set({ grants }).where(eq(tenants.id, tenantId)).returning();
    if (!t) return false;
    // A revoked grant switches the matching bot toggles off, so nothing stays enabled.
    const off: Partial<Record<"attachmentsEnabled" | "voiceInputEnabled" | "internetAccess", boolean>> = {};
    if (!grants.attachments) off.attachmentsEnabled = false;
    if (!grants.voiceInput) off.voiceInputEnabled = false;
    if (!grants.internet) off.internetAccess = false;
    if (Object.keys(off).length) await tx.update(bots).set(off).where(eq(bots.tenantId, tenantId));
    return true;
  });
}

export interface UserQuery {
  search?: string;
  tenantId?: string;
  role?: string;
  page: number;
  pageSize: number;
}

/**
 * Users directory for platform admins: everyone who signed in, plus people added to a
 * tenant who haven't signed in yet. One row per person, with their tenants and roles.
 */
export async function listUsers(q: UserQuery) {
  const people = sql`(
    select lower(u.email) as email, u.name, u.created_at as registered_at, true as signed_in from ${authUsers} u
    union all
    select m.email, null, null, false from ${tenantMembers} m
      where not exists (select 1 from ${authUsers} u2 where lower(u2.email) = m.email)
  )`;
  const filters = [sql`true`];
  if (q.search) filters.push(sql`(p.email ilike ${"%" + q.search + "%"} or p.name ilike ${"%" + q.search + "%"})`);
  if (q.tenantId) filters.push(sql`exists (select 1 from ${tenantMembers} m where m.email = p.email and m.tenant_id = ${q.tenantId})`);
  if (q.role) filters.push(sql`exists (select 1 from ${tenantMembers} m where m.email = p.email and m.role = ${q.role})`);
  const where = sql.join(filters, sql` and `);
  const base = sql`select distinct on (p.email) p.email, p.name, p.registered_at, p.signed_in from ${people} p where ${where} order by p.email, p.signed_in desc`;
  const total = await db().execute<{ n: number }>(sql`select count(*)::int as n from (${base}) x`);
  const rows = await db().execute<{ email: string; name: string | null; registered_at: string | null; signed_in: boolean; memberships: { tenantName: string; role: string }[] }>(sql`
    select x.*, coalesce((
      select json_agg(json_build_object('tenantName', t.name, 'role', m.role) order by t.name)
      from ${tenantMembers} m join ${tenants} t on t.id = m.tenant_id where m.email = x.email
    ), '[]') as memberships
    from (${base}) x order by x.email limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`);
  return { total: total.rows[0]?.n ?? 0, rows: rows.rows };
}

