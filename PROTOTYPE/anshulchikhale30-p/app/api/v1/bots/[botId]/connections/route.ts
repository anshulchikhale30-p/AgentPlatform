import { z } from "zod";
import { botRoute, readPlatformJson } from "../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

const addConnection = z
  .object({
    adapter: z.string().min(1).max(100),
    externalIdentity: z.string().trim().min(1).max(300),
    label: z.string().trim().max(200).nullable().optional(),
    credentialName: z.string().trim().max(200).nullable().optional(),
    capabilities: z.record(z.string(), z.boolean()).optional(),
  })
  .strict();

export function GET(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => ctx.services.connections.list(scope))(request);
}

export function POST(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    const input = addConnection.parse(await readPlatformJson(request));
    return ctx.services.connections.add({
      scope,
      adapter: input.adapter,
      externalIdentity: input.externalIdentity,
      label: input.label ?? null,
      credentialName: input.credentialName ?? null,
      capabilities: input.capabilities as never,
    });
  })(request);
}
