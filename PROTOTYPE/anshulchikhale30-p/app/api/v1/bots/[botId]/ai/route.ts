import { botRoute, readPlatformJson } from "../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => ctx.services.ai.describe(scope))(request);
}

export function PUT(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    const saved = await ctx.services.ai.save(scope, await readPlatformJson(request));
    return {
      configured: true,
      baseUrl: saved.baseUrl,
      model: saved.model,
      hasApiKey: saved.apiKeyCiphertext !== null,
    };
  })(request);
}

export function DELETE(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    await ctx.services.ai.remove(scope);
    return { status: "removed" };
  })(request);
}
