import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";

const BASE = process.env.BASE_URL || "http://localhost:13000";
const ORIGIN = BASE;
const DB_URL = process.env.DB_URL || "postgres://postgres:postgres@127.0.0.1:15434/postgres";
const PASSWORD = "Password123!";
const sql = postgres(DB_URL);

const users = {
  owner: { email: "mvp.owner@example.com", name: "MVP Owner" },
  admin: { email: "mvp.admin@example.com", name: "MVP Admin" },
  member: { email: "mvp.member@example.com", name: "MVP Member" },
  invite: { email: "mvp.invite@example.com", name: "MVP Invite" },
  platform: { email: "mvp.platform@example.com", name: "MVP Platform" },
};

function cookiesFrom(response) {
  const setCookies =
    typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const found = setCookies.find((value) => value.startsWith("better-auth.session_token="));
  return found ? found.split(";")[0] : null;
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
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: response.status, text, json, headers: response.headers };
}

async function api(cookie, pathname, options = {}) {
  const result = await raw(pathname, { ...options, cookie });
  if (result.status >= 400) {
    throw new Error(`${options.method ?? "GET"} ${pathname} failed ${result.status}: ${result.text}`);
  }
  return result;
}

async function ensureUser(user) {
  const [existing] = await sql`select id from ap_auth_user where email = ${user.email}`;
  if (!existing) {
    const created = await raw("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: user.email, password: PASSWORD, name: user.name },
    });
    if (created.status !== 200) {
      throw new Error(`sign-up ${user.email} failed ${created.status}: ${created.text}`);
    }
  }
  await sql`update ap_auth_user set email_verified = true where email = ${user.email}`;
  const [row] = await sql`select id from ap_auth_user where email = ${user.email}`;
  const signedIn = await raw("/api/auth/sign-in/email", {
    method: "POST",
    body: { email: user.email, password: PASSWORD },
  });
  if (signedIn.status !== 200) {
    throw new Error(`sign-in ${user.email} failed ${signedIn.status}: ${signedIn.text}`);
  }
  const cookie = cookiesFrom(signedIn);
  if (!cookie) throw new Error(`no session cookie for ${user.email}`);
  return { ...user, userId: row.id, cookie };
}

function threadId(userId, tenantId, botId, clientConversationId) {
  const principal = `ap_${Buffer.from(`${userId}|${tenantId}|${botId}`, "utf8").toString("base64url")}`;
  return `web:${principal}:${clientConversationId}`;
}

async function chat(cookie, tenantId, botId, clientConversationId, text) {
  const response = await fetch(`${BASE}/api/v1/bots/${botId}/chat?tenantId=${tenantId}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({
      id: clientConversationId,
      messages: [
        {
          id: `seed-${Date.now()}-${randomBytes(2).toString("hex")}`,
          role: "user",
          parts: [{ type: "text", text }],
        },
      ],
    }),
  });
  const stream = await response.text();
  let reply = "";
  for (const line of stream.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try {
      const event = JSON.parse(data);
      if (event.type === "text-delta" && typeof event.delta === "string") reply += event.delta;
    } catch {}
  }
  if (!response.ok) throw new Error(`chat failed ${response.status}: ${stream.slice(0, 300)}`);
  return reply;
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
  const created = await api(owner.cookie, "/api/v1/tenants", {
    method: "POST",
    body: { name: tenantName },
  });
  tenantId = created.json?.tenantId;
}
if (!tenantId) throw new Error("no tenant id");

for (const [user, role] of [
  [admin, "admin"],
  [member, "member"],
]) {
  const members = await api(owner.cookie, `/api/v1/tenants/members?tenantId=${tenantId}`);
  const current = (members.json ?? []).find((row) => row.email === user.email);
  if (!current) {
    await api(owner.cookie, "/api/v1/tenants/members", {
      method: "POST",
      body: { tenantId, member: { email: user.email, role } },
    });
  } else if (current.role !== role) {
    await api(owner.cookie, `/api/v1/tenants/members/${current.userId}`, {
      method: "PATCH",
      body: { tenantId, role },
    });
  }
}

await api(platform.cookie, "/api/v1/admin/tenants", {
  method: "PUT",
  body: {
    tenantId,
    grants: { scheduleOverride: true, attachments: true, voiceInput: true, internet: true },
  },
});

// Keep the invite user outside the tenant so browser evidence can add and remove
// a member through the real UI on every run.
await sql`delete from ap_tenant_members where tenant_id = ${tenantId} and user_id = ${invite.userId}`;
await sql`delete from ap_tenant_registrations where tenant_id = ${tenantId} and user_id = ${invite.userId}`;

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

const ai = await api(owner.cookie, `/api/v1/bots/${botId}/ai?tenantId=${tenantId}`);
if (!ai.json?.configured) {
  await api(owner.cookie, `/api/v1/bots/${botId}/ai?tenantId=${tenantId}`, {
    method: "PUT",
    body: {
      baseUrl: "http://localhost:18080/v1",
      model: "mock-model",
      apiKey: "test-key",
    },
  });
}

const connections = await api(owner.cookie, `/api/v1/bots/${botId}/connections?tenantId=${tenantId}`);
let connection = (connections.json ?? []).find(
  (entry) => entry.adapter === "web" && entry.label === "Browser chat (MVP)",
);
if (!connection) {
  const created = await api(owner.cookie, `/api/v1/bots/${botId}/connections?tenantId=${tenantId}`, {
    method: "POST",
    body: { adapter: "web", externalIdentity: "mvp-web", label: "Browser chat (MVP)" },
  });
  connection = created.json;
}
if (connection.status !== "active") {
  const verified = await api(
    owner.cookie,
    `/api/v1/bots/${botId}/connections/${connection.id}?tenantId=${tenantId}`,
    { method: "PATCH", body: { action: "verify" } },
  );
  connection = verified.json;
}

const providerClientId = "mvp-chat";
const providerThread = threadId(owner.userId, tenantId, botId, providerClientId);
const destinations = await api(
  owner.cookie,
  `/api/v1/bots/${botId}/destinations?tenantId=${tenantId}`,
);
let providerDestination = (destinations.json ?? []).find(
  (entry) => entry.externalKey === providerThread,
);
if (!providerDestination) {
  const created = await api(owner.cookie, `/api/v1/bots/${botId}/destinations?tenantId=${tenantId}`, {
    method: "POST",
    body: { connectionId: connection.id, externalKey: providerThread, provider: true },
  });
  providerDestination = created.json;
}
if (!providerDestination) throw new Error("no provider destination");

const conversation = await api(owner.cookie, `/api/v1/bots/${botId}/conversations?tenantId=${tenantId}`, {
  method: "POST",
  body: {
    connectionId: connection.id,
    clientConversationId: providerThread,
    provider: true,
  },
});
const providerConversationId = conversation.json?.id;
if (!providerConversationId) throw new Error("no provider conversation");

let messages = await api(
  owner.cookie,
  `/api/v1/bots/${botId}/conversations/${providerConversationId}/messages?tenantId=${tenantId}`,
);
if (!(messages.json?.messages ?? []).some((message) => message.direction === "incoming")) {
  await chat(
    owner.cookie,
    tenantId,
    botId,
    providerClientId,
    "Our refund policy is 30 days. What is our refund policy?",
  );
  messages = await api(
    owner.cookie,
    `/api/v1/bots/${botId}/conversations/${providerConversationId}/messages?tenantId=${tenantId}`,
  );
}
const providerMessages = messages.json?.messages ?? [];
let providerIncoming = providerMessages.find((message) => message.direction === "incoming");
if (!providerIncoming) {
  providerIncoming = { messageId: "seed-source", id: "seed-source" };
}

const knowledge = await api(owner.cookie, `/api/v1/bots/${botId}/knowledge?tenantId=${tenantId}`);
if (!(knowledge.json ?? []).some((entry) => entry.body.includes("KB-REFUND-30D"))) {
  const body = {
    conversationId: providerConversationId,
    body: "KB-REFUND-30D: Acme refunds are available within 30 days of purchase.",
    explicitRetention: true,
  };
  if (providerIncoming?.messageId && providerIncoming.messageId !== "seed-source") {
    body.sourceMessageId = providerIncoming.messageId;
  }
  const k = await api(owner.cookie, `/api/v1/bots/${botId}/knowledge?tenantId=${tenantId}`, {
    method: "POST",
    body,
  });
  if (k.status >= 400) {
    // fallback: store without source message
    await api(owner.cookie, `/api/v1/bots/${botId}/knowledge?tenantId=${tenantId}`, {
      method: "POST",
      body: {
        conversationId: providerConversationId,
        body: "KB-REFUND-30D: Acme refunds are available within 30 days of purchase.",
        explicitRetention: true,
      },
    });
  }
}

const privateClientId = "mvp-private";
const privateThread = threadId(owner.userId, tenantId, botId, privateClientId);
await api(owner.cookie, `/api/v1/bots/${botId}/conversations?tenantId=${tenantId}`, {
  method: "POST",
  body: {
    connectionId: connection.id,
    clientConversationId: privateThread,
    provider: false,
  },
});
await chat(
  owner.cookie,
  tenantId,
  botId,
  privateClientId,
  "Private note: this refund request must stay in this conversation.",
);

// The browser suite routes and resolves interactions and queues messages. Reset
// those mutable evidence rows so each run starts from one clean, open handoff
// instead of accumulating stale duplicates from earlier runs.
await sql`delete from ap_outbox where tenant_id = ${tenantId} and bot_id = ${botId}`;
await sql`delete from ap_interactions where tenant_id = ${tenantId} and bot_id = ${botId}`;
await api(owner.cookie, `/api/v1/bots/${botId}/interactions?tenantId=${tenantId}`, {
  method: "POST",
  body: {
    originConversationId: providerConversationId,
    originMessageId: providerIncoming.messageId,
    category: "escalation",
    summary: "MVP supervisor callback: the customer wants a human to confirm the refund timeline.",
  },
});

const outbox = await api(owner.cookie, `/api/v1/bots/${botId}/outbox?tenantId=${tenantId}`);
if (
  !(outbox.json ?? []).some(
    (entry) => entry.idempotencyKey === "mvp-outbox-evidence" || entry.body.includes("MVP outbox evidence"),
  )
) {
  await api(owner.cookie, `/api/v1/bots/${botId}/outbox?tenantId=${tenantId}`, {
    method: "POST",
    body: {
      connectionId: connection.id,
      destinationId: providerDestination.id,
      body: "MVP outbox evidence: owner-initiated follow-up queued for delivery.",
      idempotencyKey: "mvp-outbox-evidence",
    },
  });
}


await api(owner.cookie, "/api/v1/bot-secrets", {
  method: "POST",
  body: {
    scope: { tenantId, botId },
    assignments: "DEMO_TOKEN=mvp-executor-secret",
    origin: "https://httpbin.org",
    access: { kind: "all" },
  },
});

const taskRows = await sql`
  INSERT INTO ap_tasks (
    tenant_id, bot_id, id, conversation_id, idempotency_key, handler, payload,
    max_attempts, status, attempts, lease_id, lease_until
  ) VALUES
    (${tenantId}, ${botId}, ${randomUUID()}, ${providerConversationId}, 'mvp-task-queued',
      'mvp-evidence', ${JSON.stringify({ step: "collect" })}::jsonb, 3, 'queued', 0, null, null),
    (${tenantId}, ${botId}, ${randomUUID()}, ${providerConversationId}, 'mvp-task-running',
      'mvp-evidence', ${JSON.stringify({ step: "follow-up" })}::jsonb, 3, 'running', 1,
      ${randomUUID()}::uuid, now() + interval '15 minutes')
  ON CONFLICT (tenant_id, bot_id, idempotency_key) DO NOTHING
  RETURNING id, status
`;

const stateDir = path.join(process.cwd(), "tests", "browser", ".auth");
fs.mkdirSync(stateDir, { recursive: true });
for (const user of [owner, admin, member, invite, platform]) {
  const key = user.email.split("@")[0].split(".")[1];
  const value = user.cookie.slice("better-auth.session_token=".length);
  const state = {
    cookies: [
      {
        name: "better-auth.session_token",
        value,
        domain: "localhost",
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: false,
        sameSite: "Lax",
      },
    ],
    origins: [],
  };
  fs.writeFileSync(path.join(stateDir, `${key}.json`), JSON.stringify(state, null, 2));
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
  providerIncomingMessageId: providerIncoming.messageId,
  providerClientId,
  privateClientId,
  users: {
    owner: owner.email,
    admin: admin.email,
    member: member.email,
    invite: invite.email,
    platform: platform.email,
  },
  userIds: {
    owner: owner.userId,
    admin: admin.userId,
    member: member.userId,
    invite: invite.userId,
    platform: platform.userId,
  },
  knowledge: "KB-REFUND-30D",
  taskRows,
};
fs.writeFileSync(
  path.join(process.cwd(), "tests", "browser", "fixtures.json"),
  JSON.stringify(fixtures, null, 2),
);
console.log(JSON.stringify(fixtures, null, 2));
await sql.end();

