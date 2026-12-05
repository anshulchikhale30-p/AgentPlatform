import { createOpenAI } from "@ai-sdk/openai";
import { generateText, tool, type ModelMessage } from "ai";
import { z } from "zod";
import type { AiService } from "../platform/ai.ts";
import type { AgentRuntime, RuntimeReply, RuntimeTurn } from "../platform/gateway.ts";
import { UnavailableError } from "../platform/errors.ts";
import { priorMessagesFor, systemPromptFor, userMessageFor } from "./prompt.ts";

/**
 * AI SDK answer engine. This is the shared fallback runtime used when a turn
 * cannot be routed through an active EVE Chat SDK handler (for example
 * scheduled or owner-initiated contexts). It uses the per-bot effective AI
 * provider configuration — endpoint, model and server-side credentials —
 * exactly as EVE resolves it; secrets never reach the model.
 */

export type AnswerEngineDeps = Readonly<{ ai: AiService }>;

const HISTORY_SEARCH_SCHEMA = z.object({ query: z.string().min(1).max(500) });

export async function answerOnce(turn: RuntimeTurn, ai: AiService): Promise<RuntimeReply> {
  const config = await ai.effective(turn.scope);
  if (!config.model) {
    throw new UnavailableError("No model is configured for this bot.", "ai_model_unavailable");
  }
  const openai = createOpenAI({
    baseURL: config.baseUrl,
    apiKey: config.apiKey ?? "unset",
  });
  const messages: ModelMessage[] = [
    ...priorMessagesFor(turn).map((m) => ({ role: m.role, content: m.content }) as ModelMessage),
    { role: "user", content: userMessageFor(turn) },
  ];

  const result = await generateText({
    model: openai.chat(config.model),
    system: systemPromptFor(turn),
    messages,
    tools: turn.searchHistory
      ? {
          searchHistory: tool({
            description:
              "Search the full history of this conversation for relevant earlier messages.",
            inputSchema: HISTORY_SEARCH_SCHEMA,
            execute: async ({ query }) => turn.searchHistory!(query),
          }),
        }
      : undefined,
  });

  const body = result.text.trim();
  if (!body)
    throw new UnavailableError("The AI provider returned an empty reply.", "ai_empty_reply");
  return { body, replyToMessageId: null, deliveredByRuntime: false };
}

export function createAnswerEngine(deps: AnswerEngineDeps): AgentRuntime {
  return {
    respond(turn: RuntimeTurn): Promise<RuntimeReply> {
      return answerOnce(turn, deps.ai);
    },
  };
}
