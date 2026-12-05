import { z } from "zod";
import { botRoute, readPlatformJson } from "../../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

const update = z
  .object({
    provider: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .strict();

type Context = { params: Promise<{ botId: string; destinationId: string }> };

export function PATCH(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    const destinationId = z.uuid().parse((await context.params).destinationId);
    const input = update.parse(await readPlatformJson(request));
    if (input.active !== undefined) {
      await ctx.services.store.setDestinationActive(scope, destinationId, input.active);
    }
    if (input.provider !== undefined) {
      return ctx.services.connections.setProviderDestination(scope, destinationId, input.provider);
    }
    return { status: "ok" };
  })(request);
}

export function DELETE(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    const destinationId = z.uuid().parse((await context.params).destinationId);
    await ctx.services.connections.unlinkDestination(scope, destinationId);
    return { status: "ok" };
  })(request);
}
