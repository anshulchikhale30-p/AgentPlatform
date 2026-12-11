import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createDiscordAdapter } from "@chat-adapter/discord";
import { test } from "vite-plus/test";
import { backoffDelayMs, runDiscordGatewaySupervisor } from "../src/discord/gateway.ts";
import {
  createDiscordOutboundTransport,
  isTransientDiscordError,
} from "../src/discord/outbound.ts";
import { forwardDiscordWebhook } from "../src/discord/webhook.ts";
import { resolveProviderScope, type ProviderIdentityStore } from "../src/eve/identity.ts";
import { adapterRegistry } from "../src/platform/adapters.ts";
import { connectionService } from "../src/platform/connections.ts";
import { memoryStore } from "../src/platform/memory.ts";
import { outboxService } from "../src/platform/outbox.ts";
import type { BotScope, Connection, Destination } from "../src/platform/types.ts";

type Logger = Readonly<{
  child(prefix: string): Logger;
  debug(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
}>;

const silentLogger: Logger = {
  child: () => silentLogger,
  debug: () => undefined,
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const jwk = publicKey.export({ format: "jwk" }) as JsonWebKey;
const publicKeyHex = Buffer.from(jwk.x ?? "", "base64url").toString("hex");

const capabilities = {
  directMessages: true,
  groupMessages: true,
  mentions: true,
  replies: true,
  threads: true,
  fullMessageSubscription: true,
  edits: true,
  reactions: true,
  attachments: true,
  outboundInitiation: true,
  deliveryReceipts: false,
  dynamicCredentials: true,
} as const;

function connection(overrides: Partial<Connection> = {}): Connection {
  return {
    tenantId: "11111111-1111-4111-8111-111111111111",
    botId: "22222222-2222-4222-8222-222222222222",
    id: "33333333-3333-4333-8333-333333333333",
    adapter: "discord",
    externalIdentity: "app-1",
    label: null,
    credentialName: "discord-local",
    status: "active",
    capabilities,
    replacedBy: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    revokedAt: null,
    ...overrides,
  };
}

function destination(overrides: Partial<Destination> = {}): Destination {
  return {
    tenantId: "11111111-1111-4111-8111-111111111111",
    botId: "22222222-2222-4222-8222-222222222222",
    id: "44444444-4444-4444-8444-444444444444",
    connectionId: "33333333-3333-4333-8333-333333333333",
    externalKey: "discord:@me:dm-1",
    provider: false,
    active: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

function identityStore(connections: Connection[]): ProviderIdentityStore {
  return {
    async listActiveConnectionsByAdapterIdentity() {
      return connections;
    },
  };
}

test("Discord bridge forwards the raw body and only Discord authentication headers", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: input instanceof Request ? input.url : String(input), init: init ?? {} });
    return new Response(JSON.stringify({ type: 1 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const request = new Request("http://app/api/v1/discord/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: "session=secret",
      authorization: "Bearer secret",
      "x-signature-ed25519": "aa",
      "x-signature-timestamp": "123",
      "x-discord-gateway-token": "token",
    },
    body: '{"type":1}',
  });

  const response = await forwardDiscordWebhook(request, {
    eveBaseUrl: "http://agent-eve:2000/",
    fetchImpl,
  });

  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "http://agent-eve:2000/eve/v1/discord");
  const headers = new Headers(calls[0]?.init.headers);
  assert.equal(headers.get("cookie"), null);
  assert.equal(headers.get("authorization"), null);
  assert.equal(headers.get("x-signature-ed25519"), "aa");
  assert.equal(headers.get("x-signature-timestamp"), "123");
  assert.equal(headers.get("x-discord-gateway-token"), "token");
  assert.equal(Buffer.from(calls[0]?.init.body as ArrayBuffer).toString("utf8"), '{"type":1}');
  assert.deepEqual(await response.json(), { type: 1 });
});

test("Discord bridge rejects non-POST requests", async () => {
  const response = await forwardDiscordWebhook(new Request("http://app/", { method: "GET" }), {
    eveBaseUrl: "http://agent-eve:2000",
    fetchImpl: async () => new Response("unused"),
  });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
});

test("Discord bridge fails closed when the runtime is unreachable", async () => {
  const response = await forwardDiscordWebhook(
    new Request("http://app/", { method: "POST", body: "{}" }),
    {
      eveBaseUrl: "http://agent-eve:2000",
      fetchImpl: async () => {
        throw new Error("connection refused");
      },
    },
  );
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "Discord bridge unavailable" });
});

test("Discord Gateway backoff is exponential and capped", () => {
  assert.equal(backoffDelayMs(1, 100, 600), 100);
  assert.equal(backoffDelayMs(2, 100, 600), 200);
  assert.equal(backoffDelayMs(3, 100, 600), 400);
  assert.equal(backoffDelayMs(10, 100, 600), 600);
});

test("Discord Gateway supervisor reconnects when the bot token rotates", async () => {
  const tokens = ["t1", "t1", "t2"];
  const seen: string[] = [];
  const events: string[] = [];
  const controller = new AbortController();

  await runDiscordGatewaySupervisor(
    {
      resolveToken: async () => tokens.shift() ?? "t2",
      sleep: async () => undefined,
      onEvent: (event) => events.push(event.type),
      async runListener(token) {
        seen.push(token);
        if (seen.length === 3) controller.abort();
      },
    },
    controller.signal,
  );

  assert.deepEqual(seen, ["t1", "t1", "t2"]);
  assert.equal(events.filter((event) => event === "rotated").length, 1);
});

test("Discord Gateway supervisor backs off and stops at the failure limit", async () => {
  const delays: number[] = [];
  const controller = new AbortController();

  await runDiscordGatewaySupervisor(
    {
      resolveToken: async () => "t1",
      baseBackoffMs: 100,
      maxBackoffMs: 600,
      maxConsecutiveFailures: 4,
      sleep: async (ms) => {
        delays.push(ms);
      },
      async runListener() {
        throw new Error("socket closed");
      },
    },
    controller.signal,
  );

  assert.deepEqual(delays, [100, 200, 400]);
});

test("Discord Gateway supervisor waits for credentials instead of crashing", async () => {
  const delays: number[] = [];
  let listeners = 0;
  const controller = new AbortController();

  await runDiscordGatewaySupervisor(
    {
      resolveToken: async () => null,
      baseBackoffMs: 100,
      maxBackoffMs: 600,
      maxConsecutiveFailures: 2,
      sleep: async (ms) => {
        delays.push(ms);
      },
      async runListener() {
        listeners += 1;
      },
    },
    controller.signal,
  );

  assert.deepEqual(delays, [100]);
  assert.equal(listeners, 0);
});

test("Discord Gateway supervisor honors an abort before starting", async () => {
  const controller = new AbortController();
  controller.abort();
  let touched = false;

  await runDiscordGatewaySupervisor(
    {
      resolveToken: async () => {
        touched = true;
        return "t1";
      },
      async runListener() {
        touched = true;
      },
    },
    controller.signal,
  );

  assert.equal(touched, false);
});

test("Discord outbound delivery uses each connection's own credentials", async () => {
  const first = connection({ id: "conn-a", externalIdentity: "app-a" });
  const second = connection({ id: "conn-b", externalIdentity: "app-b" });
  const credentials = new Map([
    ["conn-a", { botToken: "token-a", publicKey: "key-a" }],
    ["conn-b", { botToken: "token-b", publicKey: "key-b" }],
  ]);
  const posts: {
    threadId: string;
    body: string;
    botToken: string;
    applicationId: string;
  }[] = [];

  const transport = createDiscordOutboundTransport({
    resolveCredentials: async (candidate) => credentials.get(candidate.id) ?? null,
    post: async (threadId, body, resolved) => {
      posts.push({
        threadId,
        body,
        botToken: resolved.botToken,
        applicationId: resolved.applicationId,
      });
      return { id: `message-${resolved.botToken}` };
    },
  });

  const firstResult = await transport.send({
    connection: first,
    destination: destination({ externalKey: "discord:@me:dm-a" }),
    body: "hello a",
    idempotencyKey: "k1",
  });
  const secondResult = await transport.send({
    connection: second,
    destination: destination({ externalKey: "discord:g:c:thread-t" }),
    body: "hello b",
    idempotencyKey: "k2",
  });

  assert.deepEqual(firstResult, { status: "confirmed", externalMessageId: "message-token-a" });
  assert.deepEqual(secondResult, { status: "confirmed", externalMessageId: "message-token-b" });
  assert.deepEqual(posts, [
    { threadId: "discord:@me:dm-a", body: "hello a", botToken: "token-a", applicationId: "app-a" },
    {
      threadId: "discord:g:c:thread-t",
      body: "hello b",
      botToken: "token-b",
      applicationId: "app-b",
    },
  ]);
});

test("Discord outbound delivery fails closed for missing credentials and other adapters", async () => {
  const missing = createDiscordOutboundTransport({
    resolveCredentials: async () => null,
    post: async () => ({ id: "never" }),
  });
  const missingResult = await missing.send({
    connection: connection(),
    destination: destination(),
    body: "hello",
    idempotencyKey: "k1",
  });
  assert.deepEqual(missingResult, {
    status: "failed",
    error: "Discord credentials are unavailable for this connection",
    transient: false,
  });

  const wrongAdapter = await missing.send({
    connection: connection({ adapter: "web" }),
    destination: destination(),
    body: "hello",
    idempotencyKey: "k2",
  });
  assert.equal(wrongAdapter.status, "failed");
  assert.equal(wrongAdapter.status === "failed" && wrongAdapter.transient, false);
});

test("Discord outbound delivery classifies transient failures", async () => {
  const transport = createDiscordOutboundTransport({
    resolveCredentials: async () => ({ botToken: "token", publicKey: "key" }),
    post: async () => {
      throw new Error("Discord API error: 503 service unavailable");
    },
  });
  const transient = await transport.send({
    connection: connection(),
    destination: destination(),
    body: "hello",
    idempotencyKey: "k1",
  });
  assert.equal(transient.status === "failed" && transient.transient, true);

  assert.equal(isTransientDiscordError(new Error("Discord API error: 429 rate limited")), true);
  assert.equal(isTransientDiscordError(new Error("Discord API error: 401 unauthorized")), false);
  assert.equal(isTransientDiscordError(new Error("Invalid Discord thread ID: nope")), false);
  assert.equal(isTransientDiscordError(new Error("read ECONNRESET")), true);
});

test("Provider identity resolution fails closed on an ambiguous Discord identity", async () => {
  const unresolved = await resolveProviderScope(identityStore([]), "discord", "app-1");
  assert.equal(unresolved.kind, "unresolved");

  const single = await resolveProviderScope(identityStore([connection()]), "discord", "app-1");
  assert.equal(single.kind, "resolved");

  const ambiguous = await resolveProviderScope(
    identityStore([
      connection({ id: "one", tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
      connection({ id: "two", tenantId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }),
    ]),
    "discord",
    "app-1",
  );
  assert.equal(ambiguous.kind, "unresolved");
});

function signedPing(publicKeyValue: string, tamper = false) {
  const body = JSON.stringify({ type: 1 });
  const timestamp = "1765000000";
  const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString("hex");
  const headers = {
    "content-type": "application/json",
    "x-signature-ed25519": tamper
      ? signature.replace(/.$/u, (ch) => (ch === "0" ? "1" : "0"))
      : signature,
    "x-signature-timestamp": timestamp,
  };
  return {
    publicKeyValue,
    request: new Request("http://app/api/v1/discord/webhook", {
      method: "POST",
      headers,
      body,
    }),
  };
}

test("Discord PING returns PONG only with a valid Ed25519 signature", async () => {
  const adapter = createDiscordAdapter({
    botToken: "token",
    applicationId: "app",
    publicKey: publicKeyHex,
    logger: silentLogger,
  });

  const valid = await adapter.handleWebhook(signedPing(publicKeyHex).request, {});
  assert.equal(valid.status, 200);
  assert.deepEqual(await valid.json(), { type: 1 });

  const invalid = await adapter.handleWebhook(signedPing(publicKeyHex, true).request, {});
  assert.equal(invalid.status, 401);
});

type CapturedMessage = {
  threadId: string;
  text: string;
  isMention: boolean | undefined;
  isMe: boolean;
};

type ChatStub = {
  handleIncomingMessage: (
    adapter: unknown,
    threadId: string,
    message: {
      text?: string;
      isMention?: boolean;
      author: { isMe: boolean };
    },
  ) => Promise<void>;
};

function gatewayAdapter(captured: CapturedMessage[]) {
  const adapter = createDiscordAdapter({
    botToken: "token",
    applicationId: "app",
    publicKey: publicKeyHex,
    mentionRoleIds: [],
    respondToChannelIds: [],
    respondToGlobalMentions: false,
    logger: silentLogger,
  });
  (adapter as unknown as { chat: ChatStub }).chat = {
    async handleIncomingMessage(_adapter, threadId, message) {
      captured.push({
        threadId,
        text: message.text ?? "",
        isMention: message.isMention,
        isMe: message.author.isMe,
      });
    },
  };
  return adapter;
}

function forwardedRequest(data: Record<string, unknown>) {
  return new Request("http://app/api/v1/discord/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-discord-gateway-token": "token",
    },
    body: JSON.stringify({ type: "GATEWAY_MESSAGE_CREATE", timestamp: Date.now(), data }),
  });
}

function messageData(overrides: Record<string, unknown> = {}) {
  return {
    id: "message-1",
    channel_id: "dm-1",
    author: { id: "user-1", username: "owner", global_name: "Owner", bot: false },
    content: "hello",
    timestamp: new Date().toISOString(),
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: [],
    mention_roles: [],
    attachments: [],
    embeds: [],
    reactions: [],
    type: 0,
    pinned: false,
    flags: 0,
    ...overrides,
  };
}

test("Forwarded Discord DMs dispatch with the canonical DM thread id", async () => {
  const captured: CapturedMessage[] = [];
  const adapter = gatewayAdapter(captured);

  const response = await adapter.handleWebhook(forwardedRequest(messageData()), {});
  assert.equal(response.status, 200);
  assert.deepEqual(captured, [
    { threadId: "discord:@me:dm-1", text: "hello", isMention: undefined, isMe: false },
  ]);
});

test("Forwarded Discord channel mentions create a thread and mark the mention", async () => {
  const captured: CapturedMessage[] = [];
  const adapter = gatewayAdapter(captured);
  (
    adapter as unknown as { createDiscordThread: () => Promise<{ id: string }> }
  ).createDiscordThread = async () => ({ id: "thread-1" });

  const response = await adapter.handleWebhook(
    forwardedRequest(
      messageData({
        id: "message-2",
        channel_id: "channel-1",
        guild_id: "guild-1",
        content: "<@app> hello from a channel",
        mentions: [{ id: "app", username: "support-bot" }],
      }),
    ),
    {},
  );

  assert.equal(response.status, 200);
  assert.deepEqual(captured, [
    {
      threadId: "discord:guild-1:channel-1:thread-1",
      text: "<@app> hello from a channel",
      isMention: true,
      isMe: false,
    },
  ]);
});

test("The Discord outbox worker only claims Discord rows", async () => {
  const store = memoryStore();
  const scope: BotScope = { tenantId: connection().tenantId, botId: connection().botId };
  let counter = 0;
  const newId = () => `id-${++counter}`;
  const connections = connectionService(store, adapterRegistry(), newId);

  const discord = await connections.add({
    scope,
    adapter: "discord",
    externalIdentity: "app-a",
    credentialName: "discord-local",
  });
  await connections.verify(scope, discord.id);
  const discordDestination = await connections.linkDestination(scope, {
    connectionId: discord.id,
    externalKey: "discord:@me:dm-1",
  });

  const web = await connections.add({
    scope,
    adapter: "web",
    externalIdentity: "web-a",
    credentialName: null,
  });
  await connections.verify(scope, web.id);
  const webDestination = await connections.linkDestination(scope, {
    connectionId: web.id,
    externalKey: "room-1",
  });

  const now = new Date("2026-01-01T00:00:00Z");
  const discordItem = await store.enqueueOutbox({
    scope,
    id: newId(),
    connectionId: discord.id,
    destinationId: discordDestination.id,
    idempotencyKey: "k-discord",
    body: "discord",
    availableAt: now,
  });
  const webItem = await store.enqueueOutbox({
    scope,
    id: newId(),
    connectionId: web.id,
    destinationId: webDestination.id,
    idempotencyKey: "k-web",
    body: "web",
    availableAt: now,
  });

  const sent: string[] = [];
  const results = await outboxService(store, undefined, newId).processDue(
    {
      async send(message) {
        sent.push(message.body);
        return { status: "confirmed" };
      },
    },
    now,
    { adapters: ["discord"] },
  );

  assert.deepEqual(sent, ["discord"]);
  assert.deepEqual(
    results.map((row) => row.id),
    [discordItem.id],
  );

  const untouched = await store.getOutbox(scope, webItem.id);
  assert.equal(untouched?.status, "pending");
  assert.equal(untouched?.attempts, 0);
});

test("Forwarded Discord channel messages without a mention are not definitive mentions", async () => {
  const captured: CapturedMessage[] = [];
  const adapter = gatewayAdapter(captured);

  await adapter.handleWebhook(
    forwardedRequest(
      messageData({
        id: "message-3",
        channel_id: "channel-2",
        guild_id: "guild-1",
        content: "ambient chatter",
      }),
    ),
    {},
  );

  assert.equal(captured.length, 1);
  assert.notEqual(captured[0]?.isMention, true);
});
