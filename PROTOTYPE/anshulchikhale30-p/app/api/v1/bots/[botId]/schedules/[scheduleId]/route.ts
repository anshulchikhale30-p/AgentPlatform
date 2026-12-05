import { z } from "zod";
import { botRoute, readPlatformJson } from "../../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pause") }).strict(),
  z.object({ action: z.literal("resume") }).strict(),
  z.object({ action: z.literal("update"), schedule: z.unknown() }).strict(),
]);

type Context = { params: Promise<{ botId: string; scheduleId: string }> };

async function scheduleId(context: Context) {
  return z.uuid().parse((await context.params).scheduleId);
}

export function GET(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) =>
    ctx.services.scheduler.get(scope, await scheduleId(context)),
  )(request);
}

export function PATCH(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    const id = await scheduleId(context);
    const input = action.parse(await readPlatformJson(request));
    if (input.action === "pause") return ctx.services.scheduler.pause(scope, id);
    if (input.action === "resume") return ctx.services.scheduler.resume(scope, id);
    return ctx.services.scheduler.update(scope, id, input.schedule);
  })(request);
}

export function DELETE(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    return ctx.services.scheduler.deactivate(scope, await scheduleId(context));
  })(request);
}
