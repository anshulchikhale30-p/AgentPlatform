import { z } from "zod";
import { botRoute, readPlatformJson } from "../../../../../../src/platform/route.ts";
import { configuredDatabase } from "../../../../../../src/db/client.ts";
import { botVault } from "../../../../../../src/secrets/vault.ts";
import { trustedExecutor } from "../../../../../../src/platform/executor.ts";
import { ForbiddenError } from "../../../../../../src/platform/errors.ts";

export const dynamic = "force-dynamic";

const executorInput = z
  .object({
    conversationId: z.uuid(),
    url: z.url(),
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.string().max(1_000_000).optional(),
    timeoutMs: z.number().int().min(1).max(30_000).optional(),
  })
  .strict();

/**
 * Trusted secret executor. Credentials are resolved server-side from the
 * bot-scoped vault for the verified conversation, never returned to the model.
 */
export function POST(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    const key = process.env.AGENT_VAULT_KEY;
    if (!key) throw new ForbiddenError("Credential storage is not configured");
    const input = executorInput.parse(await readPlatformJson(request));
    const [bot, grants, conversation] = await Promise.all([
      ctx.services.store.getBotSettings(scope),
      ctx.services.store.getTenantGrants(scope.tenantId),
      ctx.services.store.getConversation(scope, input.conversationId),
    ]);
    if (!bot) throw new ForbiddenError("Bot is unavailable");
    if (!conversation) throw new ForbiddenError("Conversation is unavailable in this scope");
    const vault = botVault(configuredDatabase(), scope, key);
    const executor = trustedExecutor({
      resolveSecret: (conversationId, name, endpoint) =>
        vault.resolveForRequest(conversationId, name, endpoint),
    });
    return executor.execute(
      {
        conversationId: input.conversationId,
        internetEnabled: bot.internet && grants.internet,
      },
      {
        url: input.url,
        method: input.method,
        headers: input.headers,
        body: input.body,
        timeoutMs: input.timeoutMs,
      },
    );
  })(request);
}
