import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { adapterRegistry } from "../src/platform/adapters.ts";
import { attachmentService } from "../src/platform/attachments.ts";
import type { AiService } from "../src/platform/ai.ts";
import { connectionService } from "../src/platform/connections.ts";
import { eventService } from "../src/platform/events.ts";
import { unifiedGateway, type AgentRuntime, type GatewayDeps } from "../src/platform/gateway.ts";
import { memoryStore } from "../src/platform/memory.ts";
import { outboxService } from "../src/platform/outbox.ts";
import type { BotScope, InboundTurn } from "../src/platform/types.ts";
import { voiceService, type SpeechProvider } from "../src/platform/voice.ts";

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

const audio = { mimeType: "audio/webm", data: new Uint8Array([0x01, 0x02, 0x03]) };

function botSettings(voiceInput: boolean) {
  return {
    tenantId: scope.tenantId,
    botId: scope.botId,
    name: "Test bot",
    systemPrompt: "Be helpful",
    context: null,
    requireMention: true,
    attachments: false,
    voiceInput,
    internet: false,
  };
}

function tenantGrants(voiceInput: boolean) {
  return {
    tenantId: scope.tenantId,
    scheduleOverride: false,
    attachments: false,
    voiceInput,
    internet: false,
    maxActiveSchedules: null,
    minScheduleIntervalSeconds: null,
  };
}

type RuntimeSpy = AgentRuntime & { calls: number; prompts: string[] };

function runtimeSpy(): RuntimeSpy {
  const spy: RuntimeSpy = {
    calls: 0,
    prompts: [],
    async respond(turn) {
      spy.calls += 1;
      spy.prompts.push(turn.prompt);
      return { body: `echo: ${turn.prompt}` };
    },
  };
  return spy;
}

async function setup(options: {
  provider: SpeechProvider;
  tenantVoice: boolean;
  botVoice: boolean;
  runtime: AgentRuntime;
}) {
  const store = memoryStore();
  const registry = adapterRegistry();
  let counter = 0;
  const newId = () => `id-${++counter}`;

  store.setBotSettings(botSettings(options.botVoice));
  store.setTenantGrants(tenantGrants(options.tenantVoice));

  const connections = connectionService(store, registry, newId);
  const connection = await connections.add({
    scope,
    adapter: "web",
    externalIdentity: "identity-1",
    credentialName: null,
  });
  await connections.verify(scope, connection.id);
  await connections.linkDestination(scope, { connectionId: connection.id, externalKey: "room-1" });

  const deps: GatewayDeps = {
    store,
    registry,
    voice: voiceService(options.provider),
    attachments: attachmentService(store, newId),
    ai,
    events: eventService(store),
    outbox: outboxService(store, undefined, newId),
    runtime: options.runtime,
    newId,
  };

  return { store, connection, gateway: unifiedGateway(deps) };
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

test("typed text skips speech-to-text even when audio is attached", async () => {
  let transcriberCalls = 0;
  const provider: SpeechProvider = {
    name: "test-speech",
    location: "server",
    languages: ["en"],
    async transcribe() {
      transcriberCalls += 1;
      return { text: "should not be used", language: "en" };
    },
  };
  const runtime = runtimeSpy();
  const { store, connection, gateway } = await setup({
    provider,
    tenantVoice: true,
    botVoice: true,
    runtime,
  });

  const result = await gateway.handleInbound(
    scope,
    turn(connection.id, { text: "typed message", audio }),
  );

  assert.equal(result.status, "ok");
  assert.equal(transcriberCalls, 0);
  assert.equal(runtime.calls, 1);
  assert.deepEqual(runtime.prompts, ["typed message"]);
  const messages = await store.listMessages(scope, result.conversationId!, {});
  const incoming = messages.find((message) => message.direction === "incoming");
  assert.equal(incoming?.body, "typed message");
});

test("authorized audio-only input is transcribed and the canonical transcript is used", async () => {
  const runtime = runtimeSpy();
  const { store, connection, gateway } = await setup({
    provider: {
      name: "test-speech",
      location: "server",
      languages: ["en"],
      async transcribe() {
        return { text: "spoken words", language: "en" };
      },
    },
    tenantVoice: true,
    botVoice: true,
    runtime,
  });

  const result = await gateway.handleInbound(scope, turn(connection.id, { text: "", audio }));

  assert.equal(result.status, "ok");
  assert.equal(runtime.calls, 1);
  assert.deepEqual(runtime.prompts, ["spoken words"]);
  const messages = await store.listMessages(scope, result.conversationId!, {});
  const incoming = messages.find((message) => message.direction === "incoming");
  assert.equal(incoming?.body, "spoken words");
});

test("revoking the voice grant immediately blocks later audio-only input", async () => {
  let transcriberCalls = 0;
  const provider: SpeechProvider = {
    name: "test-speech",
    location: "server",
    languages: ["en"],
    async transcribe() {
      transcriberCalls += 1;
      return { text: "spoken words", language: "en" };
    },
  };
  const runtime = runtimeSpy();
  const { store, connection, gateway } = await setup({
    provider,
    tenantVoice: true,
    botVoice: true,
    runtime,
  });

  const first = await gateway.handleInbound(
    scope,
    turn(connection.id, { text: "", audio, externalMessageId: "msg-1" }),
  );
  assert.equal(first.status, "ok");
  assert.equal(transcriberCalls, 1);

  store.setTenantGrants(tenantGrants(false));

  const second = await gateway.handleInbound(
    scope,
    turn(connection.id, { text: "", audio, externalMessageId: "msg-2" }),
  );

  assert.equal(second.status, "failed");
  if (second.status === "failed") assert.match(second.error, /not enabled/i);
  assert.equal(transcriberCalls, 1, "revoked permission must not reach the speech provider");
  assert.equal(runtime.calls, 1, "revoked voice input must not dispatch a turn");

  const messages = await store.listMessages(scope, first.conversationId!, {});
  assert.equal(messages.filter((message) => message.direction === "agent").length, 1);
});

test("a provider failure fails the turn without dispatching to the agent", async () => {
  const runtime = runtimeSpy();
  const { store, connection, gateway } = await setup({
    provider: {
      name: "test-speech",
      location: "server",
      languages: ["en"],
      async transcribe() {
        throw new Error("speech backend down");
      },
    },
    tenantVoice: true,
    botVoice: true,
    runtime,
  });

  const result = await gateway.handleInbound(scope, turn(connection.id, { text: "", audio }));

  assert.equal(result.status, "failed");
  if (result.status === "failed") assert.match(result.error, /transcription failed/i);
  assert.equal(runtime.calls, 0);
  const messages = await store.listMessages(scope, result.conversationId!, {});
  assert.equal(messages.some((message) => message.direction === "agent"), false);
  const outbox = await store.listOutbox(scope);
  assert.equal(outbox.length, 0);
});

test("an empty transcript fails the turn without dispatching to the agent", async () => {
  const runtime = runtimeSpy();
  const { store, connection, gateway } = await setup({
    provider: {
      name: "test-speech",
      location: "server",
      languages: ["en"],
      async transcribe() {
        return { text: "   ", language: "en" };
      },
    },
    tenantVoice: true,
    botVoice: true,
    runtime,
  });

  const result = await gateway.handleInbound(scope, turn(connection.id, { text: "", audio }));

  assert.equal(result.status, "failed");
  if (result.status === "failed") assert.match(result.error, /no text/i);
  assert.equal(runtime.calls, 0);
  const messages = await store.listMessages(scope, result.conversationId!, {});
  assert.equal(messages.some((message) => message.direction === "agent"), false);
});
