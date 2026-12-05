import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { adapterRegistry } from "../src/platform/adapters.ts";
import { attachmentService } from "../src/platform/attachments.ts";
import type { AiService } from "../src/platform/ai.ts";
import { connectionService } from "../src/platform/connections.ts";
import { eventService } from "../src/platform/events.ts";
import { ForbiddenError, NotFoundError } from "../src/platform/errors.ts";
import { unifiedGateway, type AgentRuntime, type GatewayDeps } from "../src/platform/gateway.ts";
import { memoryStore } from "../src/platform/memory.ts";
import { outboxService } from "../src/platform/outbox.ts";
import type { BotScope, InboundTurn } from "../src/platform/types.ts";
import { unconfiguredSpeechProvider, voiceService } from "../src/platform/voice.ts";

const scope: BotScope = {
  tenantId: "11111111-1111-1111-1111-111111111111",
  botId: "22222222-2222-2222-2222-222222222222",
};

const ai: AiService = {
  async effective() {
    return {
      source: "shared",
      baseUrl: "https://api.example.com/v1",
      model: "test-model",
      apiKey: null,
    };
  },
} as unknown as AiService;

const respondRuntime = (
  body: (prompt: string) => string = (prompt) => `echo: ${prompt}`,
): AgentRuntime => ({
  async respond(turn) {
    return { body: body(turn.prompt) };
  },
});

async function setup(runtime: AgentRuntime = respondRuntime(), adapter = "web") {
  const store = memoryStore();
  const registry = adapterRegistry();
  let counter = 0;
  const newId = () => `id-${++counter}`;

  store.setBotSettings({
    tenantId: scope.tenantId,
    botId: scope.botId,
    name: "Test bot",
    systemPrompt: "Be helpful",
    context: null,
    requireMention: true,
    attachments: false,
    voiceInput: false,
    internet: false,
  });
  store.setTenantGrants({
    tenantId: scope.tenantId,
    scheduleOverride: false,
    attachments: false,
    voiceInput: false,
    internet: false,
    maxActiveSchedules: null,
    minScheduleIntervalSeconds: null,
  });

  const connections = connectionService(store, registry, newId);
  const connection = await connections.add({
    scope,
    adapter,
    externalIdentity: "identity-1",
    credentialName: adapter === "web" ? null : "credential-1",
  });
  await connections.verify(scope, connection.id);
  await connections.linkDestination(scope, { connectionId: connection.id, externalKey: "room-1" });

  const deps: GatewayDeps = {
    store,
    registry,
    voice: voiceService(unconfiguredSpeechProvider()),
    attachments: attachmentService(store, newId),
    ai,
    events: eventService(store),
    outbox: outboxService(store, undefined, newId),
    runtime,
    newId,
  };

  return { store, connections, connection, gateway: unifiedGateway(deps) };
}

function turn(connectionId: string, overrides: Partial<InboundTurn> = {}): InboundTurn {
  return {
    connectionId,
    adapter: "web",
    externalIdentity: "identity-1",
    externalThread: "thread-1",
    externalMessageId: "msg-1",
    externalSenderId: "sender-1",
    destinationExternalKey: "room-1",
    text: "hello",
    eventTime: new Date("2024-01-01T00:00:00Z"),
    mentionsBot: true,
    isDirectMessage: true,
    ...overrides,
  };
}

test("happy path persists canonical incoming + agent messages and returns ok", async () => {
  const { store, connection, gateway } = await setup();
  const result = await gateway.handleInbound(scope, turn(connection.id));

  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.equal(result.reply.body, "echo: hello");
  assert.equal(result.delivery, "inline"); // web
  const messages = await store.listMessages(scope, result.conversationId, {});
  assert.deepEqual(
    messages.map((m) => m.direction),
    ["incoming", "agent"],
  );
  assert.equal(messages[0]!.body, "hello");
  assert.equal(messages[1]!.body, "echo: hello");
  assert.ok(messages.every((m) => m.senderId === null || m.direction === "incoming"));
});

test("non-web connections queue outbound delivery through the outbox", async () => {
  const { store, connection, gateway } = await setup(respondRuntime(), "discord");
  const result = await gateway.handleInbound(scope, turn(connection.id, { adapter: "discord" }));
  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.equal(result.delivery, "queued");
  const outbox = await store.listOutbox(scope);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0]!.body, "echo: hello");
  assert.equal(outbox[0]!.status, "pending");
  assert.equal(outbox[0]!.idempotencyKey, "reply:msg-1");
});

test("duplicate delivery of the same source event is ignored idempotently", async () => {
  const { store, connection, gateway } = await setup();
  const first = await gateway.handleInbound(scope, turn(connection.id));
  const second = await gateway.handleInbound(scope, turn(connection.id));
  assert.equal(first.status, "ok");
  assert.equal(second.status, "duplicate");
  if (second.status !== "duplicate" || first.status !== "ok") return;
  assert.equal(second.conversationId, first.conversationId);
  const messages = await store.listMessages(scope, first.conversationId, {});
  assert.equal(messages.filter((m) => m.direction === "incoming").length, 1);
  assert.equal(messages.filter((m) => m.direction === "agent").length, 1);
});

test("a revoked connection is rejected before any persistence", async () => {
  const { store, connections, connection, gateway } = await setup();
  await connections.revoke(scope, connection.id);
  await assert.rejects(
    gateway.handleInbound(scope, turn(connection.id)),
    (error) => error instanceof ForbiddenError,
  );
  // nothing persisted
  assert.equal((await store.listConversations(scope)).length, 0);
});

test("mismatched adapter is rejected", async () => {
  const { connection, gateway } = await setup();
  await assert.rejects(
    gateway.handleInbound(scope, turn(connection.id, { adapter: "discord" })),
    (error) => error instanceof ForbiddenError,
  );
});

test("mismatched external identity is rejected", async () => {
  const { connection, gateway } = await setup();
  await assert.rejects(
    gateway.handleInbound(scope, turn(connection.id, { externalIdentity: "someone-else" })),
    (error) => error instanceof ForbiddenError,
  );
});

test("unknown connection is rejected", async () => {
  const { gateway } = await setup();
  await assert.rejects(
    gateway.handleInbound(scope, turn("id-does-not-exist")),
    (error) => error instanceof NotFoundError,
  );
});

test("an inactive (unlinked) destination is rejected", async () => {
  const { connections, connection, gateway } = await setup();
  const destinations = await connections.listDestinations(scope, connection.id);
  await connections.unlinkDestination(scope, destinations[0]!.id);
  await assert.rejects(
    gateway.handleInbound(scope, turn(connection.id)),
    (error) => error instanceof ForbiddenError,
  );
});

test("an unlinked destination key is rejected", async () => {
  const { connection, gateway } = await setup();
  await assert.rejects(
    gateway.handleInbound(scope, turn(connection.id, { destinationExternalKey: "not-linked" })),
    (error) => error instanceof ForbiddenError,
  );
});

test("group messages in a group chat require a mention", async () => {
  const { connection, gateway } = await setup();
  const ignored = await gateway.handleInbound(
    scope,
    turn(connection.id, { isDirectMessage: false, mentionsBot: false }),
  );
  assert.equal(ignored.status, "ignored");
  if (ignored.status === "ignored") assert.equal(ignored.reason, "mention-required");

  const ok = await gateway.handleInbound(
    scope,
    turn(connection.id, { isDirectMessage: false, mentionsBot: true, externalMessageId: "msg-2" }),
  );
  assert.equal(ok.status, "ok");
});

test("agent failure persists an application message and does not fabricate a reply", async () => {
  const failing: AgentRuntime = {
    async respond() {
      throw new Error("model down");
    },
  };
  const { store, connection, gateway } = await setup(failing);
  const result = await gateway.handleInbound(scope, turn(connection.id));
  assert.equal(result.status, "failed");
  if (result.status !== "failed") return;
  assert.ok(result.conversationId);
  const messages = await store.listMessages(scope, result.conversationId!, {});
  assert.equal(
    messages.some((m) => m.direction === "agent"),
    false,
  );
  assert.equal(
    messages.some((m) => m.direction === "application" && m.sourceEvent === "msg-1:agent-failure"),
    true,
  );
});

test("a message must contain text or authorized audio", async () => {
  const { connection, gateway } = await setup();
  const result = await gateway.handleInbound(scope, turn(connection.id, { text: "" }));
  assert.equal(result.status, "failed");
});
