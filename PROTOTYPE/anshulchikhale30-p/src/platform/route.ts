import { z } from "zod";
import { platformHandler, readPlatformJson, tenantIdFrom, type PlatformContext } from "./http.ts";
import type { BotScope } from "./types.ts";

export type BotRouteContext = Readonly<{ params: Promise<{ botId: string }> }>;

/**
 * Resolve the authoritative tenant/bot scope for a dashboard request. The tenant
 * is named in the query string and re-checked against the authenticated
 * principal; the bot id comes from the path. No body or model input can widen it.
 */
export function botRoute(
  context: BotRouteContext,
  operation: (ctx: PlatformContext, scope: BotScope, botId: string) => Promise<unknown>,
) {
  return async (request: Request) => {
    const botId = z.uuid().parse((await context.params).botId);
    return platformHandler(request, async (ctx) => {
      const scope = await ctx.requireScope(tenantIdFrom(request), botId);
      return operation(ctx, scope, botId);
    });
  };
}

export { readPlatformJson };
