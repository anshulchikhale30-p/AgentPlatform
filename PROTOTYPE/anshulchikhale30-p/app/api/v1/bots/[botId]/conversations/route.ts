import { z } from "zod";
import { botRoute, readPlatformJson } from "../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

const ensureInput = z
  .object({
    connectionId: z.uuid(),
    clientConversationId: z.string().trim().min(1).max(500),
    provider: z.boolean().optional(),
  })
  .strict();

export function GET(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => ctx.services.store.listConversations(scope))(
    request,
  );
}

export function POST(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    const input = ensureInput.parse(await readPlatformJson(request));
    return ctx.services.gateway.ensureWebConversation(scope, input);
  })(request);
}
