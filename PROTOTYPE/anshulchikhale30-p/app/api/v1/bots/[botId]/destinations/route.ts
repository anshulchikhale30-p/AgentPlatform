import { z } from "zod";
import { botRoute, readPlatformJson } from "../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

const linkDestination = z
  .object({
    connectionId: z.uuid(),
    externalKey: z.string().trim().min(1).max(500),
    provider: z.boolean().default(false),
  })
  .strict();

export function GET(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    const connectionId = new URL(request.url).searchParams.get("connectionId") ?? undefined;
    return ctx.services.connections.listDestinations(scope, connectionId);
  })(request);
}

export function POST(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    const input = linkDestination.parse(await readPlatformJson(request));
    return ctx.services.connections.linkDestination(scope, input);
  })(request);
}
