import { defineAgent, defineDynamic } from "eve";
import { createOpenAI } from "@ai-sdk/openai";
import { scopeFromSession } from "../src/eve/scope.ts";
import { platformServices } from "../src/eve/services.ts";

/**
 * Shared EVE runtime. One shared runtime pool serves many tenant- and
 * bot-scoped sessions; tenant/bot scope always comes from verified session
 * auth, never from prompts. The model is chosen per turn from the bot's
 * effective AI provider configuration (per-bot override or shared
 * `CHATBOT_AI_CONFIG`): HTTPS base URL, model id and server-side credential.
 * The model never sees provider credentials.
 */
export default defineAgent({
  model: defineDynamic(async (ctx) => {
    const scope = scopeFromSession(ctx.session.auth.current);
    const services = platformServices();
    const config = await ctx.memo(["bot-ai", scope.tenantId, scope.botId], () =>
      services.ai.effective(scope),
    );
    if (!config.model) {
      throw new Error("No model is configured for this bot.");
    }
    return {
      model: createOpenAI({
        baseURL: config.baseUrl,
        apiKey: config.apiKey ?? "unset",
      }).chat(config.model),
      // The per-bot endpoint is not in the AI Gateway catalog, so the context
      // window must travel with the dynamic selection. Operators can raise this
      // for models with a larger window without rebuilding the agent.
      modelContextWindowTokens: Number(
        process.env.CHATBOT_AI_CONTEXT_WINDOW_TOKENS ?? 128_000,
      ),
    };
  }),
  experimental: { workflow: { world: "@workflow/world-postgres" } },
});
