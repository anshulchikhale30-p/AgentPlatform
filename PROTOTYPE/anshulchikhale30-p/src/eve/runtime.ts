import type { AiService } from "../platform/ai.ts";
import { UnavailableError } from "../platform/errors.ts";
import type { AgentRuntime, RuntimeReply, RuntimeTurn } from "../platform/gateway.ts";
import { createAnswerEngine } from "./answerEngine.ts";
import { currentEveHandler, type EveHandlerContext } from "./context.ts";
import { platformContextFor, userMessageFor } from "./prompt.ts";

/**
 * The shared EVE agent runtime bridge.
 *
 * Inside a Chat SDK handler the runtime hands the trusted turn to EVE through
 * the channel's `send`, awaits the settled delivery, and returns the reply so
 * the gateway can persist canonical state. The originating Chat SDK thread is
 * used for delivery; `deliveredByRuntime` prevents a duplicate outbox send.
 *
 * Outside a handler (scheduled work, owner-initiated outbound, durable-outbox
 * retries) it falls back to the AI SDK answer engine using the same per-bot
 * effective AI configuration, returning `deliveredByRuntime: false` so the
 * durable outbox performs authorized delivery.
 */
export type EVEAgentRuntimeDeps = Readonly<{ ai: AiService }>;

export function createEVEAgentRuntime(deps: EVEAgentRuntimeDeps): AgentRuntime {
  const fallback = createAnswerEngine({ ai: deps.ai });
  return {
    async respond(turn: RuntimeTurn): Promise<RuntimeReply> {
      const handler = currentEveHandler();
      if (handler) return respondThroughEVE(handler, turn);
      return fallback.respond(turn);
    },
  };
}

async function respondThroughEVE(
  handler: EveHandlerContext,
  turn: RuntimeTurn,
): Promise<RuntimeReply> {
  const context = platformContextFor(turn);
  // One delivery per inbound message. A conversation-wide key would dedupe
  // every later turn against the first, so EVE would answer only once.
  const idempotencyKey = `conversation:${turn.conversationId}:${turn.incomingMessageId}`;
  const delivery = await handler.send(userMessageFor(turn), {
    thread: handler.thread,
    idempotencyKey,
    auth: handler.auth,
    context,
  });
  const result = await delivery.result();
  if (result.status === "failed") {
    const detail = result.error;
    const message =
      typeof detail === "string"
        ? detail
        : detail instanceof Error
          ? detail.message
          : "EVE turn failed";
    throw new UnavailableError(`EVE turn failed: ${message}`, "eve_turn_failed");
  }
  const body = (result.reply ?? "").trim();
  if (!body) throw new UnavailableError("EVE produced no reply text.", "eve_empty_reply");
  // Deliver through the originating Chat SDK thread (EVE channel/adapter),
  // never a direct platform API, and mark so the gateway does not re-send.
  await postThroughThread(handler.thread, body);
  return { body, replyToMessageId: null, deliveredByRuntime: true };
}

async function postThroughThread(thread: unknown, body: string): Promise<void> {
  const post = (thread as { post?: (message: string) => Promise<unknown> } | null)?.post;
  if (typeof post === "function") await post.call(thread, body);
}

/** Wrap an EVE `send` into the runtime's transport shape. */
export function adaptEVESend(
  send: (
    message: string,
    options: unknown,
  ) => Promise<{ result(options?: unknown): Promise<unknown> }>,
): EveHandlerContext["send"] {
  return async (message, options) => {
    const delivery = await send(message, options);
    return {
      result: () => delivery.result() as Promise<import("./context.ts").EveDeliveryResult>,
    };
  };
}
