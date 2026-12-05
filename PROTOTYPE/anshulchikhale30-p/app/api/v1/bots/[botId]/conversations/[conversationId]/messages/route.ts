import { z } from "zod";
import { botRoute } from "../../../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ botId: string; conversationId: string }> };

export function GET(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) => {
    const conversationId = z.uuid().parse((await context.params).conversationId);
    const params = new URL(request.url).searchParams;
    const before = params.get("before") ? new Date(params.get("before")!) : undefined;
    if (before && Number.isNaN(before.getTime())) throw new Error("Invalid before timestamp");
    const limit = params.get("limit")
      ? z.coerce.number().int().min(1).max(100).parse(params.get("limit"))
      : 50;
    return {
      conversationId,
      messages: await ctx.services.history.page(scope, { conversationId, before, limit }),
    };
  })(request);
}
