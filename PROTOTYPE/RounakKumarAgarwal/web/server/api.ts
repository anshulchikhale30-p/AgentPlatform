// Dashboard APIs. Every handler checks the viewer's role on the server before touching data:
//   member: view the tenant's bots and chat with them
//   admin:  also edit bots, destinations, connections and shared context
//   owner:  also manage members
//   platform admin: every tenant, plus tenant grants and the Users directory
import { Hono, type Context } from "hono";
import { z } from "zod";
import { hasRole, roleIn, type Role } from "../../agent/lib/auth.js";
import * as d from "../../agent/lib/dashboard.js";
import * as vault from "../../agent/lib/vault.js";
import type { Env } from "./index.js";

export const api = new Hono<Env>();

const forbidden = (c: Context) => c.json({ error: "Not allowed" }, 403);

/** Parses a JSON body with a schema; returns null (and the 400 response) when it is invalid. */
async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T> | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success ? parsed.data : c.json({ error: "Invalid input", issues: parsed.error.issues.map((i) => i.message) }, 400);
}

/** Resolves a bot to its tenant and checks the viewer has at least `min` there. */
async function botAccess(c: Context<Env>, min: Role) {
  const botId = c.req.param("botId") ?? "";
  const tenantId = await d.botTenant(botId);
  if (!tenantId || !hasRole(c.get("viewer"), tenantId, min)) return null;
  return { tenantId, botId };
}

/** Who is signed in, and what they may manage. */
api.get("/me", (c) => c.json(c.get("viewer")));

// ---------- Tenants ----------

/** Any signed-in person can register a tenant and becomes its owner. */
api.post("/tenants", async (c) => {
  const input = await body(c, z.object({ name: z.string().trim().min(2).max(80) }));
  if (input instanceof Response) return input;
  const tenant = await d.createTenant(input.name, c.get("viewer").email);
  return c.json(tenant, 201);
});

api.get("/tenants/:tenantId", async (c) => {
  const tenantId = c.req.param("tenantId");
  const role = roleIn(c.get("viewer"), tenantId);
  if (!role) return forbidden(c);
  const tenant = await d.tenantById(tenantId);
  if (!tenant) return c.json({ error: "Not found" }, 404);
  return c.json({ ...tenant, role, bots: await d.listBots(tenantId) });
});

api.get("/tenants/:tenantId/members", async (c) => {
  const tenantId = c.req.param("tenantId");
  if (!hasRole(c.get("viewer"), tenantId, "member")) return forbidden(c);
  return c.json(await d.listMembers(tenantId));
});

api.post("/tenants/:tenantId/members", async (c) => {
  const tenantId = c.req.param("tenantId");
  if (!hasRole(c.get("viewer"), tenantId, "owner")) return forbidden(c);
  const input = await body(c, z.object({ email: z.string().trim().email(), role: z.enum(["owner", "admin", "member"]) }));
  if (input instanceof Response) return input;
  await d.addMember(tenantId, input.email, input.role);
  return c.json({ ok: true });
});

api.delete("/tenants/:tenantId/members/:memberId", async (c) => {
  const tenantId = c.req.param("tenantId");
  if (!hasRole(c.get("viewer"), tenantId, "owner")) return forbidden(c);
  const ok = await d.removeMember(tenantId, c.req.param("memberId"));
  return ok ? c.json({ ok }) : c.json({ error: "Member not found, or the last owner" }, 400);
});

api.post("/tenants/:tenantId/bots", async (c) => {
  const tenantId = c.req.param("tenantId");
  if (!hasRole(c.get("viewer"), tenantId, "admin")) return forbidden(c);
  const input = await body(c, z.object({ name: z.string().trim().min(2).max(80), systemInstructions: z.string().max(20000).optional(), timezone: z.string().max(60).optional() }));
  if (input instanceof Response) return input;
  return c.json(await d.createBot(tenantId, input), 201);
});

// ---------- One bot ----------

api.get("/bots/:botId", async (c) => {
  const access = await botAccess(c, "member");
  if (!access) return forbidden(c);
  const [bot, tenant, conns, dests, context, requests] = await Promise.all([
    d.botInTenant(access.tenantId, access.botId),
    d.tenantById(access.tenantId),
    d.listConnections(access.tenantId, access.botId),
    d.listDestinations(access.tenantId, access.botId),
    d.listSharedContext(access.tenantId, access.botId),
    d.listRequests(access.tenantId, access.botId),
  ]);
  return c.json({
    bot,
    tenant: { id: tenant?.id, name: tenant?.name, grants: tenant?.grants ?? {} },
    role: roleIn(c.get("viewer"), access.tenantId),
    connections: conns,
    destinations: dests,
    sharedContext: context,
    requests,
  });
});

api.patch("/bots/:botId", async (c) => {
  const access = await botAccess(c, "admin");
  if (!access) return forbidden(c);
  const input = await body(
    c,
    z.object({
      name: z.string().trim().min(2).max(80),
      systemInstructions: z.string().max(20000).nullable(),
      timezone: z.string().min(1).max(60),
      requireMention: z.boolean(),
      attachmentsEnabled: z.boolean(),
      voiceInputEnabled: z.boolean(),
      internetAccess: z.boolean(),
    }).partial(),
  );
  if (input instanceof Response) return input;
  const { refused } = await d.editBot(access.tenantId, access.botId, input);
  if (refused.length) return c.json({ error: `Not granted to this tenant: ${refused.join(", ")}` }, 403);
  return c.json({ ok: true });
});

api.post("/bots/:botId/destinations", async (c) => {
  const access = await botAccess(c, "admin");
  if (!access) return forbidden(c);
  const input = await body(c, z.object({ externalId: z.string().trim().regex(/^[a-z]+:[^:\s]+(:[^\s]+)?$/, "Use a Chat SDK channel id, e.g. discord:<server>:<channel>"), role: z.enum(["provider", "member"]), label: z.string().max(80).optional() }));
  if (input instanceof Response) return input;
  const result = await d.addDestination(access.tenantId, access.botId, input);
  return result.ok ? c.json(result) : c.json({ error: result.error }, 400);
});

api.delete("/bots/:botId/destinations/:destinationId", async (c) => {
  const access = await botAccess(c, "admin");
  if (!access) return forbidden(c);
  const ok = await d.removeDestination(access.tenantId, access.botId, c.req.param("destinationId"));
  return ok ? c.json({ ok }) : c.json({ error: "Not found" }, 404);
});

api.post("/bots/:botId/connections/:connectionId/status", async (c) => {
  const access = await botAccess(c, "admin");
  if (!access) return forbidden(c);
  const input = await body(c, z.object({ status: z.enum(["active", "revoked"]) }));
  if (input instanceof Response) return input;
  const ok = await d.setConnectionStatus(access.tenantId, access.botId, c.req.param("connectionId"), input.status);
  return ok ? c.json({ ok }) : c.json({ error: "Not found" }, 404);
});

api.post("/bots/:botId/context", async (c) => {
  const access = await botAccess(c, "admin");
  if (!access) return forbidden(c);
  const input = await body(c, z.object({ content: z.string().trim().min(3).max(4000), validUntil: z.string().datetime({ offset: true }).nullable().optional() }));
  if (input instanceof Response) return input;
  await d.addSharedContext(access.tenantId, access.botId, input.content, input.validUntil ? new Date(input.validUntil) : null);
  return c.json({ ok: true }, 201);
});

api.delete("/bots/:botId/context/:contextId", async (c) => {
  const access = await botAccess(c, "admin");
  if (!access) return forbidden(c);
  const ok = await d.retireSharedContext(access.tenantId, access.botId, c.req.param("contextId"));
  return ok ? c.json({ ok }) : c.json({ error: "Not found" }, 404);
});

// ---------- Secret vault (admins; values are write-only) ----------

api.get("/bots/:botId/secrets", async (c) => {
  const access = await botAccess(c, "admin");
  if (!access) return forbidden(c);
  return c.json(await vault.listSecrets(access.tenantId, access.botId));
});

api.post("/bots/:botId/secrets", async (c) => {
  const access = await botAccess(c, "admin");
  if (!access) return forbidden(c);
  const input = await body(c, z.object({ assignments: z.string().min(3).max(20000), destinationIds: z.array(z.string().uuid()).nullable() }));
  if (input instanceof Response) return input;
  const { entries, errors } = vault.parseAssignments(input.assignments);
  if (errors.length || entries.length === 0) return c.json({ error: errors[0] ?? "No NAME=value lines" }, 400);
  const result = await vault.saveSecrets(access.tenantId, access.botId, entries, input.destinationIds);
  return result.ok ? c.json(result) : c.json({ error: result.error }, 400);
});

api.delete("/bots/:botId/secrets/:secretId", async (c) => {
  const access = await botAccess(c, "admin");
  if (!access) return forbidden(c);
  const ok = await vault.removeSecret(access.tenantId, access.botId, c.req.param("secretId"));
  return ok ? c.json({ ok }) : c.json({ error: "Not found" }, 404);
});

// ---------- Chat view history (your own conversations only) ----------

api.get("/bots/:botId/chats", async (c) => {
  const access = await botAccess(c, "member");
  if (!access) return forbidden(c);
  return c.json(await d.webConversations(access.tenantId, access.botId, c.get("viewer").userId));
});

api.get("/bots/:botId/chats/:conversationKey", async (c) => {
  const access = await botAccess(c, "member");
  if (!access) return forbidden(c);
  return c.json(await d.webTranscript(access.tenantId, access.botId, c.get("viewer").userId, c.req.param("conversationKey")));
});

// ---------- Platform administration ----------

const admin = new Hono<Env>();
admin.use("*", async (c, next) => (c.get("viewer").isPlatformAdmin ? next() : forbidden(c)));

admin.get("/tenants", async (c) => c.json(await d.listAllTenants()));

admin.put("/tenants/:tenantId/grants", async (c) => {
  const input = await body(c, z.object({ attachments: z.boolean(), voiceInput: z.boolean(), internet: z.boolean(), scheduleOverrides: z.boolean() }));
  if (input instanceof Response) return input;
  const ok = await d.setTenantGrants(c.req.param("tenantId"), input);
  return ok ? c.json({ ok }) : c.json({ error: "Not found" }, 404);
});

admin.get("/users", async (c) => {
  const q = c.req.query();
  const page = Math.max(1, Number(q.page) || 1);
  const pageSize = Math.min(100, Math.max(5, Number(q.pageSize) || 25));
  const tenantId = q.tenantId && /^[0-9a-f-]{36}$/.test(q.tenantId) ? q.tenantId : undefined;
  const role = ["owner", "admin", "member"].includes(q.role ?? "") ? q.role : undefined;
  const result = await d.listUsers({ search: q.search?.trim() || undefined, tenantId, role, page, pageSize });
  return c.json({ ...result, page, pageSize });
});

api.route("/admin", admin);
