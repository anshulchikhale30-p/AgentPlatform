import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";

const BASE = process.env.BASE_URL || "http://localhost:13000";
const ORIGIN = BASE;
const DB_URL = process.env.DB_URL || process.env.DATABASE_URL;
const PASSWORD = "Password123!";
const sql = postgres(DB_URL);

const users = {
  owner: { email: "mvp.owner@example.com", name: "MVP Owner" },
  admin: { email: "mvp.admin@example.com", name: "MVP Admin" },
  member: { email: "mvp.member@example.com", name: "MVP Member" },
  invite: { email: "mvp.invite@example.com", name: "MVP Invite" },
  platform: { email: "mvp.platform@example.com", name: "MVP Platform" },
};

function cookieFrom(response) {
  const values = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const raw = values.length ? values : [response.headers.get("set-cookie") ?? ""];
  const found = raw.find((value) => value.startsWith("better-auth.session_token="));
  if (!found) throw new Error("no session cookie");
  return found.split(";")[0];
}

async function raw(pathname, { method = "GET", body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET") headers.origin = ORIGIN;
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: response.status, text, json, headers: response.headers };
}

async function api(cookie, pathname, options = {}) {
  const result = await raw(pathname, { ...options, cookie });
  if (result.status >= 400) throw new Error(`${options.method ?? "GET"} ${pathname} failed ${result.status}: ${result.text}`);
  return result;
}

async function ensureUser(user) {
  const [existing] = await sql`select id from ap_auth_user where email = ${user.email}`;
  if (!existing) {
    const created = await raw("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: user.email, password: PASSWORD, name: user.name },
    });
    if (created.status !== 200) throw new Error(`sign-up ${user.email} failed ${created.status}: ${created.text}`);
  }
  await sql`update ap_auth_user set email_verified = true where email = ${user.email}`;
  const [row] = await sql`select id from ap_auth_user where email = ${user.email}`;
  const signedIn = await raw("/api/auth/sign-in/email", {
    method: "POST",
    body: { email: user.email, password: PASSWORD },
  });
  if (signedIn.status !== 200) throw new Error(`sign-in ${user.email} failed ${signedIn.status}: ${signedIn.text}`);
  return { ...user, userId: row.id, cookie: cookieFrom(signedIn) };
}

const owner = await ensureUser(users.owner);
const admin = await ensureUser(users.admin);
const member = await ensureUser(users.member);
const invite = await ensureUser(users.invite);
const platform = await ensureUser(users.platform);

await sql`insert into ap_platform_admins (user_id) values (${platform.userId}) on conflict (user_id) do nothing`;

const tenantName = "Acme Support (MVP)";
const tenantList = await api(owner.cookie, "/api/v1/tenants");
let tenantId = (tenantList.json ?? []).find((tenant) => tenant.name === tenantName)?.id;
if (!tenantId) {
  const created = await api(owner.cookie, "/api/v1/tenants", { method: "POST", body: { name: tenantName } });
  tenantId = created.json?.tenantId;
}
if (!tenantId) throw new Error("no tenant id");

for (const [user, role] of [[admin, "admin"], [member, "member"]]) {
  const members = await api(owner.cookie, `/api/v1/tenants/members?tenantId=${tenantId}`);
  const current = (members.json ?? []).find((row) => row.email === user.email);
  if (!current) {
    await api(owner.cookie, "/api/v1/tenants/members", { method: "POST", body: { tenantId, email: user.email, role } });
  } else if (current.role !== role) {
    await api(owner.cookie, `/api/v1/tenants/members/${current.userId}`, { method: "PATCH", body: { tenantId, role } });
  }
}

await api(platform.cookie, "/api/v1/admin/tenants", {
  method: "PUT",
  body: {
    tenantId,
    grants: { scheduleOverride: true, attachments: true, voiceInput: true, internet: true },
  },
});

const inviteMemberships = await sql`delete from ap_tenant_members where user_id = ${invite.userId} returning tenant_id`;
await sql`delete from ap_tenant_registrations where user_id = ${invite.userId}`;
for (const row of inviteMemberships) {
  await sql`delete from ap_tenant_grants where tenant_id = ${row.tenant_id}`;
  await sql`delete from ap_tenants where id = ${row.tenant_id}`;
}

const botName = "Support Agent (MVP)";
const botList = await api(owner.cookie, `/api/v1/bots?tenantId=${tenantId}`);
let botId = (botList.json ?? []).find((bot) => bot.name === botName)?.id;
if (!botId) {
  const created = await api(owner.cookie, "/api/v1/bots", {
    method: "POST",
    body: {
      tenantId,
      settings: {
        name: botName,
        systemPrompt: "Answer using shared knowledge. Be concise and accurate.",
        requireMention: false,
        attachments: true,
        voiceInput: true,
        internet: true,
      },
    },
  });
  botId = created.json?.id;
}
if (!botId) throw new Error("no bot id");

const connections = await api(owner.cookie, `/api/v1/bots/${botId}/connections?tenantId=${tenantId}`);
let connection = (connections.json ?? []).find((entry) => entry.adapter === "web" && entry.label === "Browser chat (MVP)");
if (!connection) {
  connection = (await api(owner.cookie, `/api/v1/bots/${botId}/connections?tenantId=${tenantId}`, {
    method: "POST",
    body: { adapter: "web", externalIdentity: "mvp-web", label: "Browser chat (MVP)" },
  })).json;
}
if (connection.status !== "active") {
  connection = (await api(owner.cookie, `/api/v1/bots/${botId}/connections/${connection.id}?tenantId=${tenantId}`, {
    method: "PATCH",
    body: { action: "verify" },
  })).json;
}

const providerClientId = "mvp-chat";
const principal = `ap_${Buffer.from(`${owner.userId}|${tenantId}|${botId}`, "utf8").toString("base64url")}`;
const providerThread = `web:${principal}:${providerClientId}`;
const destinations = await api(owner.cookie, `/api/v1/bots/${botId}/destinations?tenantId=${tenantId}`);
let providerDestination = (destinations.json ?? []).find((entry) => entry.externalKey === providerThread);
if (!providerDestination) {
  providerDestination = (await api(owner.cookie, `/api/v1/bots/${botId}/destinations?tenantId=${tenantId}`, {
    method: "POST",
    body: { connectionId: connection.id, externalKey: providerThread, provider: true },
  })).json;
}
if (!providerDestination) throw new Error("no provider destination");

const conversations = await api(owner.cookie, `/api/v1/bots/${botId}/conversations?tenantId=${tenantId}`);
let providerConversation = (conversations.json ?? []).find((entry) => entry.clientConversationId === providerThread);
if (!providerConversation) {
  providerConversation = (await api(owner.cookie, `/api/v1/bots/${botId}/conversations?tenantId=${tenantId}`, {
    method: "POST",
    body: { connectionId: connection.id, clientConversationId: providerThread, provider: true },
  })).json;
}
const providerConversationId = providerConversation?.id ?? randomUUID();

await api(owner.cookie, "/api/v1/bot-secrets", {
  method: "POST",
  body: {
    scope: { tenantId, botId },
    assignments: "DEMO_TOKEN=mvp-executor-secret",
    origin: "https://httpbin.org",
    access: { kind: "all" },
  },
});

const stateDir = path.join(process.cwd(), "tests", "browser", ".auth");
fs.mkdirSync(stateDir, { recursive: true });
const usersByKey = { owner, admin, member, invite, platform };
for (const [key, user] of Object.entries(usersByKey)) {
  const value = user.cookie.slice("better-auth.session_token=".length);
  fs.writeFileSync(path.join(stateDir, `${key}.json`), JSON.stringify({
    cookies: [{ name: "better-auth.session_token", value, domain: "localhost", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }],
    origins: [],
  }, null, 2));
}

const fixtures = {
  seededAt: new Date().toISOString(),
  tenantName,
  tenantId,
  botName,
  botId,
  connectionId: connection.id,
  providerDestinationId: providerDestination.id,
  providerConversationId,
  providerIncomingMessageId: randomUUID(),
  providerClientId,
  privateClientId: "mvp-private",
  users: Object.fromEntries(Object.entries(usersByKey).map(([key, user]) => [key, user.email])),
  userIds: Object.fromEntries(Object.entries(usersByKey).map(([key, user]) => [key, user.userId])),
  knowledge: "KB-REFUND-30D",
  taskRows: [],
};
fs.writeFileSync(path.join(process.cwd(), "tests", "browser", "fixtures.json"), JSON.stringify(fixtures, null, 2));
console.log("seeded", tenantId, botId);
await sql.end();
