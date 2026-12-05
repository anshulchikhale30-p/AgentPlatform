import { z } from "zod";
import { botRoute } from "../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    const params = new URL(request.url).searchParams;
    return ctx.services.history.search(scope, {
      conversationId: z.uuid().parse(params.get("conversationId")),
      query: z.string().trim().min(1).max(500).parse(params.get("query")),
      limit: params.get("limit")
        ? z.coerce.number().int().min(1).max(50).parse(params.get("limit"))
        : 10,
      offset: params.get("offset")
        ? z.coerce.number().int().min(0).max(10000).parse(params.get("offset"))
        : 0,
      otherConversationId: params.get("otherConversationId") ?? undefined,
    });
  })(request);
}
