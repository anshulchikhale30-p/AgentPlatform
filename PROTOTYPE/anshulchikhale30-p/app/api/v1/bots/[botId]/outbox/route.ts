import { botRoute, readPlatformJson } from "../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => ctx.services.outbox.list(scope))(request);
}

export function POST(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    return ctx.services.outbox.enqueueOwnerMessage(scope, await readPlatformJson(request));
  })(request);
}
