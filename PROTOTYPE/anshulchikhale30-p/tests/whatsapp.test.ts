import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { WhatsAppAdapter } from "@chat-adapter/whatsapp";
import { test } from "vite-plus/test";
import {
  whatsappCredentialFingerprint,
  whatsappCredentialsSchema,
  type WhatsAppCredentials,
} from "../src/whatsapp/credentials.ts";
import type {
  WhatsAppConnectionCredentials,
  WhatsAppDirectory,
} from "../src/whatsapp/directory.ts";
import {
  createWhatsAppOutboundTransport,
  isTransientWhatsAppError,
} from "../src/whatsapp/outbound.ts";
import {
  TenantWhatsAppAdapter,
  phoneNumberIdsFromWebhookPayload,
  verifyWhatsAppSignature,
} from "../src/whatsapp/tenant-adapter.ts";
import {
  decodeWhatsAppThreadId,
  encodeWhatsAppThreadId,
  whatsappPhoneNumberIdFromThreadId,
} from "../src/whatsapp/threads.ts";
import { forwardWhatsAppWebhook } from "../src/whatsapp/webhook.ts";
import type { Connection, Destination } from "../src/platform/types.ts";

const capabilities = {
  directMessages: true,
  groupMessages: false,
  mentions: false,
  replies: true,
  threads: true,
  fullMessageSubscription: false,
  edits: false,
  reactions: true,
  attachments: true,
  outboundInitiation: true,
  deliveryReceipts: false,
  dynamicCredentials: true,
} as const;

function connection(phoneNumberId: string, overrides: Partial<Connection> = {}): Connection {
  return {
    tenantId: "11111111-1111-4111-8111-111111111111",
    botId: "22222222-2222-4222-8222-222222222222",
    id: `conn-${phoneNumberId}`,
    adapter: "whatsapp",
    externalIdentity: phoneNumberId,
    label: null,
    credentialName: null,
    status: "active",
    capabilities,
    replacedBy: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    revokedAt: null,
    ...overrides,
  };
}

function credentials(phoneNumberId: string, suffix = ""): WhatsAppCredentials {
  return {
    accessToken: `token-${phoneNumberId}${suffix}`,
    appSecret: `secret-${phoneNumberId}${suffix}`,
    phoneNumberId,
    verifyToken: `verify-${phoneNumberId}${suffix}`,
  };
}

function entry(phoneNumberId: string, suffix = ""): WhatsAppConnectionCredentials {
  return { connection: connection(phoneNumberId), credentials: credentials(phoneNumberId, suffix) };
}

function directoryOf(read: () => WhatsAppConnectionCredentials[]): WhatsAppDirectory {
  return {
    async listActive() {
      return read();
    },
    async findByPhoneNumberId(phoneNumberId) {
      return read().filter((candidate) => candidate.connection.externalIdentity === phoneNumberId);
    },
  };
}

type Call =
  | { kind: "initialize"; key: string }
  | { kind: "webhook"; key: string; body: string }
  | { kind: "post"; key: string; threadId: string; message: unknown }
  | { kind: "reply"; key: string; threadId: string; messageId: string }
  | { kind: "edit"; key: string; threadId: string; messageId: string }
  | { kind: "typing"; key: string; threadId: string }
  | { kind: "reaction"; key: string; threadId: string; messageId: string };

function adapterKey(input: { credentials: WhatsAppCredentials }): string {
  return `${input.credentials.phoneNumberId}|${input.credentials.accessToken}`;
}

function fakeFactory(calls: Call[]) {
  return (input: {
    credentials: WhatsAppCredentials;
    apiUrl?: string | undefined;
    apiVersion?: string | undefined;
    userName: string;
  }): WhatsAppAdapter => {
    const key = adapterKey(input);
    const fake = {
      async initialize() {
        calls.push({ kind: "initialize", key });
      },
      async handleWebhook(request: Request) {
        calls.push({ kind: "webhook", key, body: await request.text() });
        return new Response("ok", { status: 200 });
      },
      async postMessage(threadId: string, message: unknown) {
        calls.push({ kind: "post", key, threadId, message });
        return { id: `wamid.${input.credentials.phoneNumberId}` };
      },
      async reply(threadId: string, messageId: string, message: unknown) {
        calls.push({ kind: "reply", key, threadId, messageId });
        return { id: `wamid.${input.credentials.phoneNumberId}` };
      },
      async editMessage(threadId: string, messageId: string) {
        calls.push({ kind: "edit", key, threadId, messageId });
        return { id: `wamid.${input.credentials.phoneNumberId}` };
      },
      async deleteMessage() {},
      async addReaction(threadId: string, messageId: string) {
        calls.push({ kind: "reaction", key, threadId, messageId });
      },
      async removeReaction() {},
      async startTyping(threadId: string) {
        calls.push({ kind: "typing", key, threadId });
      },
      async markAsRead() {},
      async fetchMessages() {
        return { messages: [] };
      },
      async fetchThread(threadId: string) {
        return { id: threadId, channelId: `whatsapp:${input.credentials.phoneNumberId}`, isDM: true };
      },
      async stream() {
        return { id: `wamid.${input.credentials.phoneNumberId}` };
      },
      parseMessage() {
        return {};
      },
      renderFormatted() {
        return "";
      },
      async downloadMedia() {
        return Buffer.from("media");
      },
    };
    return fake as unknown as WhatsAppAdapter;
  };
}

function messagePayload(phoneNumberId: string, text = "hello"): unknown {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba-1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15550001111",
                phone_number_id: phoneNumberId,
              },
              contacts: [{ profile: { name: "Customer" }, wa_id: "15551234567" }],
              messages: [
                {
                  from: "15551234567",
                  id: "wamid.in.1",
                  timestamp: "1700000000",
                  type: "text",
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function signedRequest(body: string, appSecret: string, contentType = "application/json"): Request {
  const signature = `sha256=${createHmac("sha256", appSecret).update(body, "utf8").digest("hex")}`;
  return new Request("http://app.local/api/v1/whatsapp/webhook", {
    method: "POST",
    headers: { "content-type": contentType, "x-hub-signature-256": signature },
    body,
  });
}

test("WhatsApp thread helpers round-trip and reject malformed identifiers", () => {
  const thread = { phoneNumberId: "1001", userWaId: "15551234567" };
  assert.equal(encodeWhatsAppThreadId(thread), "whatsapp:1001:15551234567");
  assert.deepEqual(decodeWhatsAppThreadId("whatsapp:1001:15551234567"), thread);
  assert.equal(whatsappPhoneNumberIdFromThreadId("whatsapp:1001:15551234567"), "1001");
  assert.equal(whatsappPhoneNumberIdFromThreadId("whatsapp:1001"), null);
  assert.equal(whatsappPhoneNumberIdFromThreadId("discord:g:c:t"), null);
  assert.throws(() => encodeWhatsAppThreadId({ phoneNumberId: "", userWaId: "1" }));
  assert.throws(() => decodeWhatsAppThreadId("whatsapp:1001:1555:extra"));
});

test("WhatsApp credentials require every tenant-supplied field", () => {
  assert.equal(whatsappCredentialsSchema.safeParse(credentials("1001")).success, true);
  assert.equal(
    whatsappCredentialsSchema.safeParse({
      accessToken: "token",
      phoneNumberId: "1001",
      verifyToken: "verify",
    }).success,
    false,
  );
  assert.equal(
    whatsappCredentialsSchema.safeParse({ ...credentials("1001"), unexpected: "value" }).success,
    false,
  );
  const first = credentials("1001");
  const rotated = { ...first, accessToken: "rotated" };
  assert.notEqual(
    whatsappCredentialFingerprint(first),
    whatsappCredentialFingerprint(rotated),
  );
});

test("WhatsApp GET verification accepts only an active connection's verify token", async () => {
  const calls: Call[] = [];
  const adapter = new TenantWhatsAppAdapter({
    directory: directoryOf(() => [entry("1001")]),
    userName: "support-bot",
    factory: fakeFactory(calls),
  });

  const success = await adapter.handleWebhook(
    new Request(
      "http://app.local/api/v1/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-1001&hub.challenge=challenge-1",
    ),
  );
  assert.equal(success.status, 200);
  assert.equal(await success.text(), "challenge-1");

  const wrong = await adapter.handleWebhook(
    new Request(
      "http://app.local/api/v1/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=not-valid&hub.challenge=challenge-1",
    ),
  );
  assert.equal(wrong.status, 403);

  const missingMode = await adapter.handleWebhook(
    new Request(
      "http://app.local/api/v1/whatsapp/webhook?hub.verify_token=verify-1001&hub.challenge=challenge-1",
    ),
  );
  assert.equal(missingMode.status, 403);
});

test("WhatsApp webhook signatures route to the matching tenant connection", async () => {
  const calls: Call[] = [];
  const adapter = new TenantWhatsAppAdapter({
    directory: directoryOf(() => [entry("1001"), entry("2002")]),
    userName: "support-bot",
    factory: fakeFactory(calls),
  });

  const body = JSON.stringify(messagePayload("2002", "I need help"));
  const response = await adapter.handleWebhook(signedRequest(body, "secret-2002"));
  assert.equal(response.status, 200);
  assert.deepEqual(
    calls.filter((call) => call.kind === "webhook"),
    [{ kind: "webhook", key: "2002|token-2002", body }],
  );
  assert.equal(
    calls.some((call) => call.kind === "webhook" && call.key.startsWith("1001|")),
    false,
  );
});

test("WhatsApp webhook verification rejects a signature from another connection", async () => {
  const calls: Call[] = [];
  const adapter = new TenantWhatsAppAdapter({
    directory: directoryOf(() => [entry("1001"), entry("2002")]),
    userName: "support-bot",
    factory: fakeFactory(calls),
  });

  const body = JSON.stringify(messagePayload("2002"));
  const response = await adapter.handleWebhook(signedRequest(body, "secret-1001"));
  assert.equal(response.status, 401);
  assert.equal(calls.some((call) => call.kind === "webhook"), false);
});

test("WhatsApp webhook rejects unknown numbers, ambiguous secrets and multi-number payloads", async () => {
  const calls: Call[] = [];
  const adapter = new TenantWhatsAppAdapter({
    directory: directoryOf(() => [entry("1001"), entry("2002")]),
    userName: "support-bot",
    factory: fakeFactory(calls),
  });

  const unknown = await adapter.handleWebhook(
    signedRequest(JSON.stringify(messagePayload("9999")), "secret-9999"),
  );
  assert.equal(unknown.status, 401);

  const missing = await adapter.handleWebhook(
    signedRequest(JSON.stringify({ object: "whatsapp_business_account", entry: [] }), "secret-1001"),
  );
  assert.equal(missing.status, 400);

  const multi = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      { id: "waba", changes: [{ field: "messages", value: (messagePayload("1001") as any).entry[0].changes[0].value }] },
      { id: "waba", changes: [{ field: "messages", value: (messagePayload("2002") as any).entry[0].changes[0].value }] },
    ],
  });
  const multiResponse = await adapter.handleWebhook(signedRequest(multi, "secret-1001"));
  assert.equal(multiResponse.status, 400);

  assert.equal(
    calls.some((call) => call.kind === "webhook"),
    false,
  );
});

test("WhatsApp webhook rejects an ambiguous app secret fail closed", async () => {
  const calls: Call[] = [];
  const shared = credentials("1001");
  const adapter = new TenantWhatsAppAdapter({
    directory: directoryOf(() => [
      { connection: connection("1001", { id: "conn-a" }), credentials: shared },
      { connection: connection("1001", { id: "conn-b" }), credentials: shared },
    ]),
    userName: "support-bot",
    factory: fakeFactory(calls),
  });

  const body = JSON.stringify(messagePayload("1001"));
  const response = await adapter.handleWebhook(signedRequest(body, shared.appSecret));
  assert.equal(response.status, 409);
  assert.equal(calls.some((call) => call.kind === "webhook"), false);
});

test("WhatsApp outbound calls resolve credentials by thread phone number ID", async () => {
  const calls: Call[] = [];
  let entries = [entry("1001"), entry("2002")];
  const adapter = new TenantWhatsAppAdapter({
    directory: directoryOf(() => entries),
    userName: "support-bot",
    factory: fakeFactory(calls),
  });

  const first = await adapter.postMessage("whatsapp:2002:15551234567", "hello");
  assert.equal(first.id, "wamid.2002");
  assert.deepEqual(
    calls.filter((call) => call.kind === "post"),
    [
      {
        kind: "post",
        key: "2002|token-2002",
        threadId: "whatsapp:2002:15551234567",
        message: "hello",
      },
    ],
  );

  // A different number never reuses the first connection's adapter.
  await adapter.postMessage("whatsapp:1001:15557654321", "hello");
  assert.deepEqual(
    calls.filter((call) => call.kind === "post").map((call) => call.key),
    ["2002|token-2002", "1001|token-1001"],
  );
});

test("WhatsApp outbound creates a new adapter after credential rotation", async () => {
  const calls: Call[] = [];
  let entries = [entry("1001")];
  const adapter = new TenantWhatsAppAdapter({
    directory: directoryOf(() => entries),
    userName: "support-bot",
    factory: fakeFactory(calls),
  });

  await adapter.postMessage("whatsapp:1001:15551234567", "before");
  entries = [entry("1001", "-rotated")];
  await adapter.postMessage("whatsapp:1001:15551234567", "after");

  assert.deepEqual(
    calls.filter((call) => call.kind === "post").map((call) => call.key),
    ["1001|token-1001", "1001|token-1001-rotated"],
  );
});

test("WhatsApp outbound fails closed for unknown and ambiguous phone number IDs", async () => {
  const calls: Call[] = [];
  let entries = [entry("1001")];
  const adapter = new TenantWhatsAppAdapter({
    directory: directoryOf(() => entries),
    userName: "support-bot",
    factory: fakeFactory(calls),
  });

  await assert.rejects(
    () => adapter.postMessage("whatsapp:9999:15551234567", "hello"),
    /No active WhatsApp connection/,
  );

  entries = [
    { connection: connection("1001", { id: "conn-a" }), credentials: credentials("1001") },
    { connection: connection("1001", { id: "conn-b" }), credentials: credentials("1001", "-b") },
  ];
  await assert.rejects(
    () => adapter.postMessage("whatsapp:1001:15551234567", "hello"),
    /ambiguous/,
  );
});

test("WhatsApp signature and phone ID helpers reject malformed input", () => {
  const body = "{}";
  const good = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`;
  assert.equal(verifyWhatsAppSignature(body, good, "secret"), true);
  assert.equal(verifyWhatsAppSignature(body, good, "other"), false);
  assert.equal(verifyWhatsAppSignature(body, null, "secret"), false);
  assert.equal(verifyWhatsAppSignature(body, "sha256=zz", "secret"), false);
  assert.deepEqual(phoneNumberIdsFromWebhookPayload({}), []);
  assert.deepEqual(
    phoneNumberIdsFromWebhookPayload({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: "1001" } } }] }],
    }),
    ["1001"],
  );
});

function destination(externalKey: string): Destination {
  return {
    tenantId: "11111111-1111-4111-8111-111111111111",
    botId: "22222222-2222-4222-8222-222222222222",
    id: "44444444-4444-4444-8444-444444444444",
    connectionId: "conn-1001",
    externalKey,
    provider: false,
    active: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };
}

test("WhatsApp outbound delivery uses the connection's own credentials", async () => {
  const posts: {
    threadId: string;
    body: string;
    credentials: WhatsAppCredentials;
    apiUrl?: string | undefined;
  }[] = [];
  const transport = createWhatsAppOutboundTransport({
    resolveCredentials: async (candidate) =>
      candidate.id === "conn-1001" ? credentials("1001") : null,
    apiUrl: "http://127.0.0.1:18082",
    apiVersion: "v22.0",
    post: async (threadId, body, resolved, options) => {
      posts.push({ threadId, body, credentials: resolved, apiUrl: options.apiUrl });
      return { id: "wamid.out.1" };
    },
  });

  const result = await transport.send({
    connection: connection("1001"),
    destination: destination("whatsapp:1001:15551234567"),
    body: "hello",
    idempotencyKey: "k1",
  });
  assert.deepEqual(result, { status: "confirmed", externalMessageId: "wamid.out.1" });
  assert.deepEqual(posts, [
    {
      threadId: "whatsapp:1001:15551234567",
      body: "hello",
      credentials: credentials("1001"),
      apiUrl: "http://127.0.0.1:18082",
    },
  ]);
});

test("WhatsApp outbound fails closed for mismatched threads, missing credentials and other adapters", async () => {
  const transport = createWhatsAppOutboundTransport({
    resolveCredentials: async () => null,
    post: async () => ({ id: "never" }),
  });

  const mismatched = await transport.send({
    connection: connection("1001"),
    destination: destination("whatsapp:2002:15551234567"),
    body: "hello",
    idempotencyKey: "k1",
  });
  assert.deepEqual(mismatched, {
    status: "failed",
    error: "The destination thread does not belong to this WhatsApp connection",
    transient: false,
  });

  const missing = await transport.send({
    connection: connection("1001"),
    destination: destination("whatsapp:1001:15551234567"),
    body: "hello",
    idempotencyKey: "k2",
  });
  assert.deepEqual(missing, {
    status: "failed",
    error: "WhatsApp credentials are unavailable for this connection",
    transient: false,
  });

  const wrongAdapter = await transport.send({
    connection: connection("1001", { adapter: "discord" }),
    destination: destination("whatsapp:1001:15551234567"),
    body: "hello",
    idempotencyKey: "k3",
  });
  assert.equal(wrongAdapter.status, "failed");
  assert.equal(wrongAdapter.status === "failed" && wrongAdapter.transient, false);
});

test("WhatsApp outbound classifies transient failures", async () => {
  const transport = createWhatsAppOutboundTransport({
    resolveCredentials: async () => credentials("1001"),
    post: async () => {
      throw Object.assign(new Error("upstream unavailable"), { status: 503 });
    },
  });
  const transient = await transport.send({
    connection: connection("1001"),
    destination: destination("whatsapp:1001:15551234567"),
    body: "hello",
    idempotencyKey: "k1",
  });
  assert.equal(transient.status === "failed" && transient.transient, true);

  assert.equal(isTransientWhatsAppError(Object.assign(new Error("limited"), { status: 429 })), true);
  assert.equal(isTransientWhatsAppError(Object.assign(new Error("bad"), { status: 400 })), false);
  assert.equal(isTransientWhatsAppError(new Error("Invalid WhatsApp thread ID: nope")), false);
  assert.equal(isTransientWhatsAppError(new Error("read ECONNRESET")), true);
});

test("WhatsApp webhook bridge forwards the raw body, signature and query string", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init: init ?? {} });
    return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
  };

  const body = '{"entry":[]}';
  const forwarded = await forwardWhatsAppWebhook(
    new Request("http://app.local/api/v1/whatsapp/webhook?hub.mode=subscribe&hub.challenge=abc", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=abc" },
      body,
    }),
    { eveBaseUrl: "http://agent-eve:2000/", fetchImpl: fetchImpl as typeof fetch },
  );
  assert.equal(forwarded.status, 200);
  assert.equal(requests[0]?.url, "http://agent-eve:2000/eve/v1/whatsapp?hub.mode=subscribe&hub.challenge=abc");
  assert.equal(requests[0]?.init.method, "POST");
  assert.equal(new Headers(requests[0]?.init.headers).get("x-hub-signature-256"), "sha256=abc");
  assert.equal(Buffer.from(requests[0]?.init.body as ArrayBuffer).toString("utf8"), body);

  const verified = await forwardWhatsAppWebhook(
    new Request("http://app.local/api/v1/whatsapp/webhook?hub.mode=subscribe", { method: "GET" }),
    { eveBaseUrl: "http://agent-eve:2000", fetchImpl: fetchImpl as typeof fetch },
  );
  assert.equal(verified.status, 200);
  assert.equal(requests[1]?.init.method, "GET");
  assert.equal(requests[1]?.url, "http://agent-eve:2000/eve/v1/whatsapp?hub.mode=subscribe");
});
