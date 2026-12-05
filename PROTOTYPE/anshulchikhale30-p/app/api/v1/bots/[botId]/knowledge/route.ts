import { botRoute, readPlatformJson } from "../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => ctx.services.knowledge.list(scope))(request);
}

export function POST(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    const input = (await readPlatformJson(request)) as {
      conversationId: string;
      sourceMessageId: string;
      body: string;
      explicitRetention: boolean;
    };
    return ctx.services.knowledge.remember(scope, input);
  })(request);
}
