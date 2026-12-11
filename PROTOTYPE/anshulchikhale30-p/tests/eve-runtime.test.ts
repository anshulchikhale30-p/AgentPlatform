import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { eveHandlerContext, type EveHandlerContext } from "../src/eve/context.ts";
import { createEVEAgentRuntime } from "../src/eve/runtime.ts";
import type { AiService } from "../src/platform/ai.ts";
import type { RuntimeTurn } from "../src/platform/gateway.ts";

const ai = {
  async effective() {
    return {
      source: "shared",
      baseUrl: "https://api.example.com/v1",
      model: "test-model",
      apiKey: null,
    };
  },
} as unknown as AiService;

const turn = {
  scope: {
    tenantId: "11111111-1111-1111-1111-111111111111",
    botId: "22222222-2222-2222-2222-222222222222",
  },
  conversationId: "33333333-3333-3333-3333-333333333333",
  incomingMessageId: "in-1",
  instructions: null,
  botContext: null,
  knowledge: [],
  messages: [],
  prompt: "hello",
  providerDestination: false,
  attachments: [],
} as unknown as RuntimeTurn;

test("The EVE runtime leaves reply delivery to send instead of posting twice", async () => {
  let posts = 0;
  let sent: { message: string; idempotencyKey: string } | null = null;
  const handler: EveHandlerContext = {
    scope: {
      tenantId: turn.scope.tenantId,
      botId: turn.scope.botId,
      principalId: "user-1",
      adapter: "discord",
    },
    thread: {
      async post() {
        posts += 1;
      },
    },
    auth: null,
    async send(message, options) {
      sent = { message, idempotencyKey: options.idempotencyKey };
      return {
        async result() {
          return { status: "completed" as const, reply: "hello from EVE" };
        },
      };
    },
  };

  const reply = await eveHandlerContext.run(handler, () =>
    createEVEAgentRuntime({ ai }).respond(turn),
  );

  assert.deepEqual(sent, {
    message: "hello",
    idempotencyKey: `conversation:${turn.conversationId}:${turn.incomingMessageId}`,
  });
  assert.equal(posts, 0);
  assert.equal(reply.body, "hello from EVE");
  assert.equal(reply.deliveredByRuntime, true);
});

test("The EVE runtime surfaces a failed send as an unavailable turn", async () => {
  const handler: EveHandlerContext = {
    scope: {
      tenantId: turn.scope.tenantId,
      botId: turn.scope.botId,
      principalId: "user-1",
      adapter: "discord",
    },
    thread: {},
    auth: null,
    async send() {
      return {
        async result() {
          return { status: "failed" as const, error: new Error("agent exploded") };
        },
      };
    },
  };

  await assert.rejects(
    eveHandlerContext.run(handler, () => createEVEAgentRuntime({ ai }).respond(turn)),
    /EVE turn failed: agent exploded/,
  );
});
