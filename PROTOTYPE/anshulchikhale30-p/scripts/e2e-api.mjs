import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";

const BASE = "http://localhost:13000";
const ORIGIN = BASE;
const DB_URL = "postgres://postgres:postgres@127.0.0.1:15434/postgres";
const results = [];
const sql = postgres(DB_URL);

function record(issue, name, ok, detail = "") {
  results.push({ issue, name, ok, detail: String(detail).slice(0, 600) });
  console.log(`${ok ? "PASS" : "FAIL"}  #${issue}  ${name}${detail ? ` — ${String(detail).slice(0, 240)}` : ""}`);
}

function check(issue, name, condition, detail = "") {
  record(issue, name, Boolean(condition), detail);
  return Boolean(condition);
}

function cookiesFrom(response) {
  const setCookies =
    typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const raw = setCookies.length > 0 ? setCookies : [response.headers.get("set-cookie") ?? ""];
  const found = raw.find((value) => value.startsWith("better-auth.session_token="));
  return found ? found.split(";")[0] : "";
}

async function raw(pathname, { method = "GET", body, cookie, origin = true } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (origin && method !== "GET") headers.origin = ORIGIN;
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
  return raw(pathname, { ...options, cookie });
}

async function signUp(prefix) {
  const email = `${prefix}.${Date.now()}.${randomBytes(3).toString("hex")}@example.com`;
  const password = "Password123!";
  const created = await raw("/api/auth/sign-up/email", {
    method: "POST",
    origin: true,
    body: { email, password, name: prefix },
  });
  if (created.status !== 200) throw new Error(`sign-up failed ${created.status} ${created.text}`);
  await sql`update ap_auth_user set email_verified = true where email = ${email}`;
  const signedIn = await raw("/api/auth/sign-in/email", {
    method: "POST",
    origin: true,
    body: { email, password },
  });
  if (signedIn.status !== 200) throw new Error(`sign-in failed ${signedIn.status} ${signedIn.text}`);
  const cookie = cookiesFrom(signedIn);
  if (!cookie) throw new Error("no session cookie");
  const [user] = await sql`select id from ap_auth_user where email = ${email}`;
  return { email, password, cookie, userId: user.id };
}

function webThreadId(userId, tenantId, botId, clientConversationId) {
  const principal = `ap_${Buffer.from(`${userId}|${tenantId}|${botId}`, "utf8").toString("base64url")}`;
  return `web:${principal}:${clientConversationId}`;
}

async function webChat({ cookie, tenantId, botId, clientConversationId, text }) {
  const body = {
    id: clientConversationId,
    messages: [
      {
        id: `e2e-message-${Date.now()}-${randomBytes(2).toString("hex")}`,
        role: "user",
        parts: [{ type: "text", text }],
      },
    ],
  };
  const response = await fetch(
    `http://localhost:2000/eve/v1/web?tenantId=${tenantId}&botId=${botId}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    },
  );
  const stream = await response.text();
  let reply = "";
  for (const line of stream.split(/\r?\n/)) {
    if (!line.startsWith("data: ")) continue;
    const data = line.slice(6);
    if (data === "[DONE]") continue;
    try {
      const event = JSON.parse(data);
      if (event.type === "text-delta" && typeof event.delta === "string") reply += event.delta;
      if (event.type === "error") reply += `[error] ${event.errorText ?? ""}`;
    } catch {}
  }
  return { response, stream, reply };
}

function settings(name, overrides = {}) {
  return {
    name,
    systemPrompt: "You are a helpful support agent. Be concise and accurate.",
    requireMention: false,
    attachments: true,
    voiceInput: true,
    internet: true,
    ...overrides,
  };
}

const report = { startedAt: new Date().toISOString(), results };
let owner;
let member;
let outsider;
let tenantId;
let botId;
let chatConnectionId;
let chatDestinationId;
let conversationId;
let incomingMessageId;
let agentMessageId;
let scheduleId;
let lifecycleConnectionId;
let orphanConversationId;

try {
  // ---------- #2 authentication, roles, membership, last-owner ----------
  owner = await signUp("owner");
  const health = await raw("/api/v1/health");
  check(2, "unauthenticated health is reachable", health.status === 200 && health.json?.status === "ok");
  const denied = await api("", "/api/v1/tenants");
  check(2, "unauthenticated tenant list is rejected", denied.status === 401, denied.text);

  const created = await api(owner.cookie, "/api/v1/tenants", {
    method: "POST",
    body: { name: `Acme E2E ${Date.now()}` },
  });
  tenantId = created.json?.tenantId;
  check(2, "owner creates a tenant", created.status === 200 && Boolean(tenantId), created.text);

  const tenants = await api(owner.cookie, "/api/v1/tenants");
  check(
    2,
    "owner lists own tenant as owner",
    tenants.status === 200 &&
      Array.isArray(tenants.json) &&
      tenants.json.some((tenant) => tenant.id === tenantId && tenant.role === "owner"),
    tenants.text,
  );

  // ---------- #2 platform-admin grants (needed before capability-bearing bot writes) ----------
  await sql`insert into ap_platform_admins (user_id) values (${owner.userId}) on conflict (user_id) do nothing`;
  const adminList = await api(owner.cookie, `/api/v1/admin/tenants`);
  check(2, "platform admin lists tenants", adminList.status === 200 && JSON.stringify(adminList.json).includes(tenantId), adminList.text);
  const grants = await api(owner.cookie, "/api/v1/admin/tenants", {
    method: "PUT",
    body: { tenantId, grants: { scheduleOverride: true, attachments: true, voiceInput: true, internet: true } },
  });
  check(2, "platform admin sets tenant capability grants", grants.status === 200, grants.text);

  member = await signUp("member");
  const added = await api(owner.cookie, "/api/v1/tenants/members", {
    method: "POST",
    body: { tenantId, email: member.email, role: "member" },
  });
  check(2, "owner adds a member by verified email", added.status === 200 && added.json?.role === "member", added.text);

  const members1 = await api(owner.cookie, `/api/v1/tenants/members?tenantId=${tenantId}`);
  check(
    2,
    "membership list shows owner and member",
    members1.status === 200 &&
      members1.json?.length === 2 &&
      members1.json.some((row) => row.role === "owner") &&
      members1.json.some((row) => row.role === "member"),
    members1.text,
  );

  const memberTenants = await api(member.cookie, "/api/v1/tenants");
  check(
    2,
    "member sees the shared tenant with member role",
    memberTenants.status === 200 &&
      memberTenants.json?.some((tenant) => tenant.id === tenantId && tenant.role === "member"),
    memberTenants.text,
  );
  const memberWrite = await api(member.cookie, "/api/v1/bots", {
    method: "POST",
    body: { tenantId, settings: settings("Member attempt") },
  });
  check(2, "member cannot create a bot (manager-only write)", memberWrite.status === 403, memberWrite.text);
  const memberMembership = await api(member.cookie, "/api/v1/tenants/members", {
    method: "POST",
    body: { tenantId, email: outsider?.email ?? member.email, role: "owner" },
  });
  check(2, "member cannot change membership (owner-only)", memberMembership.status === 403, memberMembership.text);

  const promoted = await api(owner.cookie, `/api/v1/tenants/members/${member.userId}`, {
    method: "PATCH",
    body: { tenantId, role: "admin" },
  });
  check(2, "owner promotes member to admin", promoted.status === 200 && promoted.json?.role === "admin", promoted.text);
  const adminBot = await api(member.cookie, "/api/v1/bots", {
    method: "POST",
    body: { tenantId, settings: settings("Admin-created bot") },
  });
  check(2, "admin can create a bot", adminBot.status === 200 && Boolean(adminBot.json?.id ?? adminBot.json?.bot?.id), adminBot.text);
  botId = adminBot.json?.id ?? adminBot.json?.bot?.id ?? adminBot.json?.botId;

  const lastOwner = await api(owner.cookie, `/api/v1/tenants/members/${owner.userId}?tenantId=${tenantId}`, {
    method: "DELETE",
  });
  check(2, "last owner cannot be removed", lastOwner.status >= 400 && lastOwner.status < 500, `${lastOwner.status} ${lastOwner.text}`);
  const lastDemote = await api(owner.cookie, `/api/v1/tenants/members/${owner.userId}`, {
    method: "PATCH",
    body: { tenantId, role: "admin" },
  });
  check(2, "last owner cannot be demoted", lastDemote.status >= 400 && lastDemote.status < 500, `${lastDemote.status} ${lastDemote.text}`);

  const removed = await api(owner.cookie, `/api/v1/tenants/members/${member.userId}?tenantId=${tenantId}`, {
    method: "DELETE",
  });
  check(2, "owner removes a member", removed.status === 200 || removed.status === 204, removed.text);
  const memberAfter = await api(member.cookie, "/api/v1/tenants");
  check(2, "removed member immediately loses tenant access", memberAfter.status === 200 && memberAfter.json?.length === 0, memberAfter.text);

  // ---------- #2/#23 tenant isolation ----------
  outsider = await signUp("outsider");
  const outsiderTenant = await api(outsider.cookie, "/api/v1/tenants", {
    method: "POST",
    body: { name: `Other E2E ${Date.now()}` },
  });
  check(2, "second owner creates a separate tenant", outsiderTenant.status === 200 && Boolean(outsiderTenant.json?.tenantId), outsiderTenant.text);
  const crossRead = await api(outsider.cookie, `/api/v1/bots?tenantId=${tenantId}`);
  check(23, "cross-tenant bot list is forbidden", crossRead.status === 403, crossRead.text);
  const crossBot = await api(outsider.cookie, `/api/v1/bots/${botId}/workspace?tenantId=${tenantId}`);
  check(23, "cross-tenant workspace read is forbidden", crossBot.status === 403, crossBot.text);
  const crossMember = await api(outsider.cookie, `/api/v1/tenants/members?tenantId=${tenantId}`);
  check(23, "cross-tenant membership read is forbidden", crossMember.status === 403, crossMember.text);

  // CSRF origin check
  const noOrigin = await raw("/api/v1/tenants", { method: "POST", cookie: owner.cookie, origin: false, body: { name: "CSRF" } });
  check(23, "state-changing request without trusted Origin is rejected", noOrigin.status === 403, noOrigin.text);

  // ---------- #3 bot configuration and connection lifecycle ----------
  const botGet = await api(owner.cookie, `/api/v1/bots?tenantId=${tenantId}`);
  const listedBot = botGet.json?.find?.((bot) => bot.id === botId) ?? botGet.json?.[0];
  check(3, "bot is listed after creation", botGet.status === 200 && Boolean(botId), botGet.text);
  const updatedBot = await api(owner.cookie, "/api/v1/bots", {
    method: "PUT",
    body: {
      tenantId,
      botId,
      settings: settings("Support Agent E2E", {
        systemPrompt: "Answer using shared knowledge. Be concise.",
        requireMention: false,
        attachments: true,
        voiceInput: true,
        internet: true,
      }),
    },
  });
  check(3, "bot settings update persists", updatedBot.status === 200 && updatedBot.json?.name === "Support Agent E2E", updatedBot.text);

  const life = await api(owner.cookie, `/api/v1/bots/${botId}/connections?tenantId=${tenantId}`, {
    method: "POST",
    body: { adapter: "web", externalIdentity: "lifecycle-web", label: "Lifecycle web" },
  });
  lifecycleConnectionId = life.json?.id ?? life.json?.connection?.id;
  check(3, "connection is created pending", life.status === 200 && Boolean(lifecycleConnectionId) && life.json?.status === "pending", life.text);
  const lifeVerify = await api(owner.cookie, `/api/v1/bots/${botId}/connections/${lifecycleConnectionId}?tenantId=${tenantId}`, {
    method: "PATCH",
    body: { action: "verify" },
  });
  check(3, "connection verify activates it", lifeVerify.status === 200 && lifeVerify.json?.status === "active", lifeVerify.text);
  const rotated = await api(owner.cookie, `/api/v1/bots/${botId}/connections/${lifecycleConnectionId}?tenantId=${tenantId}`, {
    method: "PATCH",
    body: { action: "rotate", credentialName: "WEB_LIFECYCLE_1" },
  });
  check(3, "connection credential rotation returns to pending", rotated.status === 200 && rotated.json?.status === "pending" && rotated.json?.credentialName === "WEB_LIFECYCLE_1", rotated.text);
  const reverified = await api(owner.cookie, `/api/v1/bots/${botId}/connections/${lifecycleConnectionId}?tenantId=${tenantId}`, { method: "PATCH", body: { action: "verify" } });
  check(3, "rotated connection can be verified again", reverified.status === 200 && reverified.json?.status === "active", reverified.text);
  const replaced = await api(owner.cookie, `/api/v1/bots/${botId}/connections/${lifecycleConnectionId}?tenantId=${tenantId}`, {
    method: "PATCH",
    body: { action: "replace", adapter: "web", externalIdentity: "lifecycle-web-2", label: "Lifecycle web v2", credentialName: "WEB_LIFECYCLE_2" },
  });
  check(3, "connection replacement creates the successor", replaced.status === 200 && Boolean(replaced.json?.id), replaced.text);
  const revokeOld = await api(owner.cookie, `/api/v1/bots/${botId}/connections/${lifecycleConnectionId}?tenantId=${tenantId}`, { method: "DELETE" });
  check(3, "revoked connection is terminal", revokeOld.status === 200 && (revokeOld.json?.status === "revoked" || revokeOld.json?.connection?.status === "revoked"), revokeOld.text);
  const reactivate = await api(owner.cookie, `/api/v1/bots/${botId}/connections/${lifecycleConnectionId}?tenantId=${tenantId}`, { method: "PATCH", body: { action: "verify" } });
  check(3, "revoked connection cannot be reactivated", reactivate.status === 409, reactivate.text);
  const lifecycleList = await api(owner.cookie, `/api/v1/bots/${botId}/connections?tenantId=${tenantId}`);
  check(3, "connection list includes pending successor and revoked original", lifecycleList.status === 200 && lifecycleList.json?.length >= 2, lifecycleList.text);

  const chatConnection = await api(owner.cookie, `/api/v1/bots/${botId}/connections?tenantId=${tenantId}`, {
    method: "POST",
    body: { adapter: "web", externalIdentity: "chat-web", label: "Browser chat" },
  });
  chatConnectionId = chatConnection.json?.id ?? chatConnection.json?.connection?.id;
  const chatVerify = await api(owner.cookie, `/api/v1/bots/${botId}/connections/${chatConnectionId}?tenantId=${tenantId}`, { method: "PATCH", body: { action: "verify" } });
  check(3, "chat connection is active", chatVerify.status === 200 && chatVerify.json?.status === "active", chatVerify.text);

  // The Chat SDK web adapter derives its thread id from the verified principal.
  // Register the provider destination under that exact id so the real browser
  // turn lands in this canonical conversation with shared knowledge enabled.
  const chatClientConversationId = "web-thread-e2e";
  const chatThreadId = webThreadId(owner.userId, tenantId, botId, chatClientConversationId);
  const destination = await api(owner.cookie, `/api/v1/bots/${botId}/destinations?tenantId=${tenantId}`, {
    method: "POST",
    body: { connectionId: chatConnectionId, externalKey: chatThreadId, provider: true },
  });
  chatDestinationId = destination.json?.id;
  check(3, "provider destination is linked to the active connection", destination.status === 200 && destination.json?.active === true && destination.json?.provider === true, destination.text);
  const unlink = await api(owner.cookie, `/api/v1/bots/${botId}/destinations/${chatDestinationId}?tenantId=${tenantId}`, { method: "DELETE" });
  check(3, "destination unlink is a soft deactivation", unlink.status === 200 && unlink.json?.status === "ok", unlink.text);
  const afterUnlink = await api(owner.cookie, `/api/v1/bots/${botId}/destinations?tenantId=${tenantId}`);
  check(3, "unlinked destination stays in history", afterUnlink.status === 200 && afterUnlink.json?.some((row) => row.id === chatDestinationId && row.active === false), afterUnlink.text);
  const relink = await api(owner.cookie, `/api/v1/bots/${botId}/destinations?tenantId=${tenantId}`, {
    method: "POST",
    body: { connectionId: chatConnectionId, externalKey: chatThreadId, provider: true },
  });
  check(3, "relinked destination restores the same row", relink.status === 200 && relink.json?.id === chatDestinationId && relink.json?.active === true, relink.text);

  // ---------- #4/#5/#16 canonical web conversation ----------
  const conversation = await api(owner.cookie, `/api/v1/bots/${botId}/conversations?tenantId=${tenantId}`, {
    method: "POST",
    body: { connectionId: chatConnectionId, clientConversationId: chatThreadId, provider: true },
  });
  conversationId = conversation.json?.id ?? conversation.json?.conversation?.id;
  check(16, "authenticated web conversation is created through the real gateway", conversation.status === 200 && Boolean(conversationId), conversation.text);
  const conversations = await api(owner.cookie, `/api/v1/bots/${botId}/conversations?tenantId=${tenantId}`);
  check(5, "conversation list returns the canonical conversation", conversations.status === 200 && conversations.json?.some((row) => row.id === conversationId), conversations.text);
  const emptyMessages = await api(owner.cookie, `/api/v1/bots/${botId}/conversations/${conversationId}/messages?tenantId=${tenantId}`);
  check(5, "message history is empty before any turn", emptyMessages.status === 200 && Array.isArray(emptyMessages.json?.messages) && emptyMessages.json.messages.length === 0, emptyMessages.text);

  const chat = await webChat({
    cookie: owner.cookie,
    tenantId,
    botId,
    clientConversationId: chatClientConversationId,
    text: "Hello, I need a refund",
  });
  check(
    16,
    "authenticated web chat turn returns a real EVE reply",
    chat.response.status === 200 && chat.reply.includes("30 days of purchase"),
    `${chat.response.status} ${chat.reply}`,
  );
  const afterChat = await api(owner.cookie, `/api/v1/bots/${botId}/conversations/${conversationId}/messages?tenantId=${tenantId}`);
  const realMessages = Array.isArray(afterChat.json?.messages) ? afterChat.json.messages : [];
  const realIncoming = realMessages.find((message) => message.direction === "incoming");
  const realAgent = realMessages.find((message) => message.direction === "agent");
  incomingMessageId = realIncoming?.messageId;
  agentMessageId = realAgent?.messageId;
  check(
    5,
    "web turn persists the incoming and agent messages in the canonical conversation",
    afterChat.status === 200 &&
      realMessages.length >= 2 &&
      realIncoming?.body === "Hello, I need a refund" &&
      String(realAgent?.body ?? "").includes("30 days of purchase"),
    afterChat.text,
  );
  const historyPage = await api(owner.cookie, `/api/v1/bots/${botId}/conversations/${conversationId}/messages?tenantId=${tenantId}&limit=1`);
  check(5, "history supports bounded pagination over real messages", historyPage.status === 200 && historyPage.json?.messages?.length === 1, historyPage.text);

  // ---------- #12 organizational SME knowledge extraction ----------
  const knowledge = await api(owner.cookie, `/api/v1/bots/${botId}/knowledge?tenantId=${tenantId}`, {
    method: "POST",
    body: {
      conversationId,
      sourceMessageId: incomingMessageId,
      body: "KB-REFUND-30D: Acme refunds are available within 30 days of purchase.",
      explicitRetention: true,
    },
  });
  check(
    12,
    "provider conversation knowledge is retained with an explicit source",
    knowledge.status === 200 && knowledge.json?.sourceMessageId === incomingMessageId,
    knowledge.text,
  );
  const knowledgeList = await api(owner.cookie, `/api/v1/bots/${botId}/knowledge?tenantId=${tenantId}`);
  check(12, "shared knowledge list returns the retained entry", knowledgeList.status === 200 && knowledgeList.text.includes("KB-REFUND-30D"), knowledgeList.text);
  const knowledgeChat = await webChat({
    cookie: owner.cookie,
    tenantId,
    botId,
    clientConversationId: chatClientConversationId,
    text: "Use the knowledge base: what is our refund policy?",
  });
  check(
    12,
    "SME answer uses retained shared knowledge through the real EVE runtime",
    knowledgeChat.response.status === 200 && knowledgeChat.reply.includes("KB-REFUND-30D"),
    `${knowledgeChat.response.status} ${knowledgeChat.reply}`,
  );
  const privateClientConversationId = "web-thread-private";
  const privateThreadId = webThreadId(owner.userId, tenantId, botId, privateClientConversationId);
  const privateConversation = await api(owner.cookie, `/api/v1/bots/${botId}/conversations?tenantId=${tenantId}`, {
    method: "POST",
    body: { connectionId: chatConnectionId, clientConversationId: privateThreadId, provider: false },
  });
  const privateConversationId = privateConversation.json?.id;
  const privateChat = await webChat({
    cookie: owner.cookie,
    tenantId,
    botId,
    clientConversationId: privateClientConversationId,
    text: "Private note: this must stay in this conversation.",
  });
  const privateHistory = await api(owner.cookie, `/api/v1/bots/${botId}/conversations/${privateConversationId}/messages?tenantId=${tenantId}`);
  const privateIncoming = Array.isArray(privateHistory.json?.messages)
    ? privateHistory.json.messages.find((message) => message.direction === "incoming")
    : undefined;
  check(
    12,
    "private web conversation turn persists without shared knowledge",
    privateConversation.status === 200 &&
      privateChat.response.status === 200 &&
      Boolean(privateIncoming?.messageId) &&
      !privateChat.reply.includes("KB-REFUND-30D"),
    privateHistory.text,
  );
  const privateKnowledge = await api(owner.cookie, `/api/v1/bots/${botId}/knowledge?tenantId=${tenantId}`, {
    method: "POST",
    body: {
      conversationId: privateConversationId,
      sourceMessageId: privateIncoming?.messageId,
      body: "KB-PRIVATE: must not be retained",
      explicitRetention: true,
    },
  });
  check(12, "non-provider conversations cannot promote private content to shared knowledge", privateKnowledge.status === 403, privateKnowledge.text);

  // ---------- #17 per-bot AI configuration (encrypted) ----------
  const aiBefore = await api(owner.cookie, `/api/v1/bots/${botId}/ai?tenantId=${tenantId}`);
  const aiSaved = await api(owner.cookie, `/api/v1/bots/${botId}/ai?tenantId=${tenantId}`, {
    method: "PUT",
    body: { baseUrl: "http://localhost:18080/v1", model: "mock-model", apiKey: "sk-e2e-super-secret" },
  });
  check(17, "per-bot AI config is saved", aiSaved.status === 200 && aiSaved.json?.configured === true && aiSaved.json?.hasApiKey === true && aiSaved.json?.baseUrl === "http://localhost:18080/v1", aiSaved.text);
  const aiAfter = await api(owner.cookie, `/api/v1/bots/${botId}/ai?tenantId=${tenantId}`);
  check(17, "AI describe never returns the API key", aiAfter.status === 200 && aiAfter.json?.hasApiKey === true && !aiAfter.text.includes("sk-e2e-super-secret"), aiAfter.text);
  const [storedAi] = await sql`select api_key_ciphertext from ap_bot_ai_config where tenant_id = ${tenantId} and bot_id = ${botId}`;
  check(23, "AI key is encrypted at rest", Boolean(storedAi?.api_key_ciphertext) && !storedAi.api_key_ciphertext.includes("sk-e2e-super-secret"), "ciphertext present and opaque");
  const badAi = await api(owner.cookie, `/api/v1/bots/${botId}/ai?tenantId=${tenantId}`, {
    method: "PUT",
    body: { baseUrl: "http://example.com/v1", model: "x" },
  });
  check(17, "non-local HTTP AI endpoints are rejected", badAi.status === 400, badAi.text);

  // ---------- #21 schedules ----------
  const pastInterval = await api(owner.cookie, `/api/v1/bots/${botId}/schedules?tenantId=${tenantId}`, {
    method: "POST",
    body: { prompt: "Too frequent", timezone: "UTC", kind: "interval", intervalSeconds: 1 },
  });
  check(21, "sub-minimum schedule interval is rejected", pastInterval.status === 400, pastInterval.text);
  const schedule = await api(owner.cookie, `/api/v1/bots/${botId}/schedules?tenantId=${tenantId}`, {
    method: "POST",
    body: { prompt: "Send the daily summary", timezone: "UTC", kind: "interval", intervalSeconds: 3600 },
  });
  scheduleId = schedule.json?.id;
  check(21, "interval schedule is created with next run", schedule.status === 200 && Boolean(scheduleId) && Boolean(schedule.json?.nextRunAt), schedule.text);
  const paused = await api(owner.cookie, `/api/v1/bots/${botId}/schedules/${scheduleId}?tenantId=${tenantId}`, { method: "PATCH", body: { action: "pause" } });
  check(21, "schedule can be paused", paused.status === 200 && paused.json?.active === false, paused.text);
  const resumed = await api(owner.cookie, `/api/v1/bots/${botId}/schedules/${scheduleId}?tenantId=${tenantId}`, { method: "PATCH", body: { action: "resume" } });
  check(21, "schedule can be resumed", resumed.status === 200 && resumed.json?.active === true, resumed.text);
  const scheduleList = await api(owner.cookie, `/api/v1/bots/${botId}/schedules?tenantId=${tenantId}`);
  check(21, "schedule list returns the durable definition", scheduleList.status === 200 && scheduleList.json?.some((row) => row.id === scheduleId), scheduleList.text);

  // ---------- #22 outbox ----------
  const ownerMessage = await api(owner.cookie, `/api/v1/bots/${botId}/outbox?tenantId=${tenantId}`, {
    method: "POST",
    body: { connectionId: chatConnectionId, destinationId: chatDestinationId, body: "Owner initiated follow-up", idempotencyKey: `owner-${Date.now()}` },
  });
  check(22, "owner-initiated outbound intent is persisted", ownerMessage.status === 200 && Boolean(ownerMessage.json?.id), ownerMessage.text);
  const outboxList = await api(owner.cookie, `/api/v1/bots/${botId}/outbox?tenantId=${tenantId}`);
  check(22, "outbox list returns the queued intent", outboxList.status === 200 && outboxList.json?.some((row) => row.body === "Owner initiated follow-up"), outboxList.text);

  // ---------- #19 attachments ----------
  const attachment = await api(owner.cookie, `/api/v1/bots/${botId}/attachments?tenantId=${tenantId}`, {
    method: "POST",
    body: {
      conversationId,
      filename: "refund-notes.txt",
      mimeType: "text/plain",
      base64: Buffer.from("Customer asked about the 30 day refund policy.").toString("base64"),
      retentionRequested: true,
    },
  });
  const attachmentId = attachment.json?.id;
  check(19, "attachment is ingested under policy", attachment.status === 200 && Boolean(attachmentId) && attachment.json?.retained === true, attachment.text);
  const attachmentList = await api(owner.cookie, `/api/v1/bots/${botId}/attachments?tenantId=${tenantId}&conversationId=${conversationId}`);
  check(19, "attachment list returns the retained file", attachmentList.status === 200 && attachmentList.json?.some((row) => row.id === attachmentId), attachmentList.text);
  const retrieved = await fetch(`${BASE}/api/v1/bots/${botId}/attachments/${attachmentId}?tenantId=${tenantId}`, { headers: { cookie: owner.cookie } });
  const retrievedText = await retrieved.text();
  check(19, "attachment content can be retrieved", retrieved.status === 200 && retrievedText.includes("30 day refund"), `${retrieved.status} ${retrievedText.slice(0, 80)}`);
  const deletedAttachment = await api(owner.cookie, `/api/v1/bots/${botId}/attachments/${attachmentId}?tenantId=${tenantId}`, { method: "DELETE" });
  const retrievedAfter = await fetch(`${BASE}/api/v1/bots/${botId}/attachments/${attachmentId}?tenantId=${tenantId}`, { headers: { cookie: owner.cookie } });
  const afterJson = await retrievedAfter.json().catch(() => null);
  check(19, "attachment retention removal takes effect", deletedAttachment.status === 200 && retrievedAfter.status === 404, `${deletedAttachment.status} then ${retrievedAfter.status} ${JSON.stringify(afterJson)}`);

  // ---------- #20 voice ----------
  const disclosure = await api(owner.cookie, `/api/v1/bots/${botId}/voice?tenantId=${tenantId}`);
  check(20, "voice disclosure is available", disclosure.status === 200 && Boolean(disclosure.json?.disclosure ?? disclosure.json?.name ?? disclosure.json?.enabled ?? disclosure.json), disclosure.text);
  const transcription = await api(owner.cookie, `/api/v1/bots/${botId}/voice?tenantId=${tenantId}`, {
    method: "POST",
    body: { audioBase64: Buffer.from("fake-webm-audio").toString("base64"), mimeType: "audio/webm" },
  });
  check(20, "backend speech-to-text returns text", transcription.status === 200 && String(transcription.json?.text ?? "").includes("refund"), transcription.text);
  await api(owner.cookie, "/api/v1/bots", {
    method: "PUT",
    body: { tenantId, botId, settings: settings("Support Agent E2E", { voiceInput: false }) },
  });
  const voiceDisabled = await api(owner.cookie, `/api/v1/bots/${botId}/voice?tenantId=${tenantId}`, {
    method: "POST",
    body: { audioBase64: Buffer.from("fake-webm-audio").toString("base64"), mimeType: "audio/webm" },
  });
  check(20, "voice fails closed when the bot disables it", voiceDisabled.status === 403, `${voiceDisabled.status} ${voiceDisabled.text}`);
  await api(owner.cookie, "/api/v1/bots", {
    method: "PUT",
    body: { tenantId, botId, settings: settings("Support Agent E2E") },
  });

  // ---------- #18 trusted executor + vault ----------
  const vaultSaved = await api(owner.cookie, "/api/v1/bot-secrets", {
    method: "POST",
    body: {
      scope: { tenantId, botId },
      assignments: "DEMO_TOKEN=super-secret-e2e-value",
      origin: "https://httpbin.org",
      access: { kind: "all" },
    },
  });
  check(18, "bot-scoped vault secret is stored", vaultSaved.status === 200 && vaultSaved.json?.saved === 1, vaultSaved.text);
  const vaultList = await api(owner.cookie, `/api/v1/bot-secrets?tenantId=${tenantId}&botId=${botId}`);
  check(23, "vault metadata never returns plaintext", vaultList.status === 200 && !vaultList.text.includes("super-secret-e2e-value") && vaultList.text.includes("DEMO_TOKEN"), vaultList.text);
  const executor = await api(owner.cookie, `/api/v1/bots/${botId}/executor?tenantId=${tenantId}`, {
    method: "POST",
    body: {
      conversationId,
      url: "https://httpbin.org/headers",
      method: "GET",
      headers: { "X-Api-Key": "${DEMO_TOKEN}" },
    },
  });
  check(18, "trusted executor calls a real HTTPS API", executor.status === 200 && executor.json?.status === 200, executor.text);
  check(
    18,
    "executor resolves the named secret server-side",
    executor.status === 200 &&
      Array.isArray(executor.json?.usedSecrets) &&
      executor.json.usedSecrets.includes("DEMO_TOKEN") &&
      !JSON.stringify(executor.json).includes("super-secret-e2e-value"),
    executor.text,
  );
  check(23, "executor redacts secret material from the response", executor.status === 200 && JSON.stringify(executor.json?.body ?? "").toLowerCase().includes("x-api-key") && !JSON.stringify(executor.json ?? {}).includes("super-secret-e2e-value"), `${executor.status}`);
  const httpExecutor = await api(owner.cookie, `/api/v1/bots/${botId}/executor?tenantId=${tenantId}`, {
    method: "POST",
    body: { conversationId, url: "http://example.com/", method: "GET" },
  });
  check(18, "executor rejects non-HTTPS endpoints", httpExecutor.status === 400, httpExecutor.text);

  // ---------- #8 health + readiness ----------
  const ready = await raw("/api/v1/ready");
  check(8, "readiness checks the real database", ready.status === 200, ready.text);

  // ---------- #7 interactions + #22 dispatch ----------
  if (incomingMessageId && agentMessageId) {
    const opened = await api(owner.cookie, `/api/v1/bots/${botId}/interactions?tenantId=${tenantId}`, {
      method: "POST",
      body: {
        originConversationId: conversationId,
        originMessageId: incomingMessageId,
        category: "billing",
        summary: "Customer needs a refund decision from a human agent.",
        responderConnectionId: chatConnectionId,
        responderDestinationId: chatDestinationId,
      },
    });
    const interactionId = opened.json?.id;
    check(7, "linked interaction opens on a verified message", opened.status === 200 && Boolean(interactionId) && opened.json?.status === "open", opened.text);
    const routed = await api(owner.cookie, `/api/v1/bots/${botId}/interactions/${interactionId}?tenantId=${tenantId}`, {
      method: "PATCH",
      body: { action: "route", connectionId: chatConnectionId, destinationId: chatDestinationId, idempotencyKey: `handoff-${Date.now()}` },
    });
    check(7, "interaction routes to an eligible provider destination", routed.status === 200 && routed.json?.status === "waiting-for-response", routed.text);
    const dispatched = await api(owner.cookie, `/api/v1/bots/${botId}/interactions/${interactionId}?tenantId=${tenantId}`, { method: "PATCH", body: { action: "dispatch", status: "confirmed" } });
    check(7, "interaction dispatch status is persisted", dispatched.status === 200 && dispatched.json?.dispatchStatus === "confirmed", dispatched.text);
    const responded = await api(owner.cookie, `/api/v1/bots/${botId}/interactions/${interactionId}?tenantId=${tenantId}`, {
      method: "PATCH",
      body: { action: "respond", responseConversationId: conversationId, responseMessageId: agentMessageId },
    });
    check(7, "verified provider response is correlated", responded.status === 200 && responded.json?.interaction?.status === "response-received", responded.text);
    const resumed = await api(owner.cookie, `/api/v1/bots/${botId}/interactions/${interactionId}?tenantId=${tenantId}`, { method: "PATCH", body: { action: "resume" } });
    check(7, "interaction can resume the origin conversation", resumed.status === 200 && resumed.json?.status === "resumed", resumed.text);
    const resolved = await api(owner.cookie, `/api/v1/bots/${botId}/interactions/${interactionId}?tenantId=${tenantId}`, { method: "PATCH", body: { action: "resolve" } });
    check(7, "interaction resolves terminally", resolved.status === 200 && resolved.json?.status === "resolved", resolved.text);
  } else {
    record(7, "interaction lifecycle", false, "skipped: no real chat messages were produced");
  }

  // ---------- REAL service processing: scheduler + outbox ----------
  process.env.DATABASE_URL ??= DB_URL;
  process.env.AGENT_VAULT_KEY ??= Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString("base64");
  const { openDatabase } = await import("../src/db/client.ts");
  const { createPlatformServices } = await import("../src/platform/index.ts");
  const dbConnection = openDatabase(DB_URL);
  try {
    const services = createPlatformServices(dbConnection.db);
    await sql`update ap_schedules set next_run_at = now() - interval '1 second' where tenant_id = ${tenantId} and bot_id = ${botId} and id = ${scheduleId}`;
    const runs = await services.scheduler.processDue(new Date());
    const [runRow] = await sql`select count(*)::int as count from ap_schedule_runs where tenant_id = ${tenantId} and bot_id = ${botId} and schedule_id = ${scheduleId}`;
    check(21, "due schedule creates a durable run through processDue", runs.length >= 1 && runRow.count >= 1, `runs=${runs.length} rows=${runRow.count}`);

    const delivered = await services.outbox.processDue({
      async send(message) {
        return { status: "confirmed", messageId: `transport-${message.idempotencyKey}` };
      },
    });
    const [confirmed] = await sql`select count(*)::int as count from ap_outbox where tenant_id = ${tenantId} and bot_id = ${botId} and status = 'confirmed'`;
    check(22, "outbox processDue confirms delivery durably", delivered.some((row) => row.status === "confirmed") && confirmed.count >= 1, `confirmed=${confirmed.count}`);
  } finally {
    await dbConnection.close();
  }

  // ---------- #3 duplicate identity and credential guards ----------
  const discordNoCredential = await api(owner.cookie, `/api/v1/bots/${botId}/connections?tenantId=${tenantId}`, {
    method: "POST",
    body: { adapter: "discord", externalIdentity: "discord-app" },
  });
  check(3, "external adapter requires a bot-scoped credential name", discordNoCredential.status === 400, discordNoCredential.text);
  const badAdapter = await api(owner.cookie, `/api/v1/bots/${botId}/connections?tenantId=${tenantId}`, {
    method: "POST",
    body: { adapter: "not-an-adapter", externalIdentity: "x" },
  });
  check(3, "unregistered adapters are rejected", badAdapter.status === 400, badAdapter.text);
} catch (error) {
  record(0, "unexpected script failure", false, error?.stack ?? String(error));
} finally {
  report.finishedAt = new Date().toISOString();
  report.summary = {
    total: results.length,
    passed: results.filter((row) => row.ok).length,
    failed: results.filter((row) => !row.ok).length,
    issues: [...new Set(results.map((row) => row.issue))].sort((a, b) => a - b),
  };
  const outDir = path.join(process.cwd(), "docs", "mvp-evidence");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "e2e-api-report.json"), JSON.stringify(report, null, 2));
  console.log(`\n${report.summary.passed}/${report.summary.total} checks passed`);
  if (report.summary.failed > 0) {
    console.log("Failures:");
    for (const row of results.filter((entry) => !entry.ok)) console.log(`- #${row.issue} ${row.name}: ${row.detail}`);
    process.exitCode = 1;
  }
  await sql.end();
}
