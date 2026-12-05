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
    return createOpenAI({
      baseURL: config.baseUrl,
      apiKey: config.apiKey ?? "unset",
    }).chat(config.model);
  }),
  experimental: { workflow: { world: "@workflow/world-postgres" } },
});
