import { z } from "zod";
import { botRoute, readPlatformJson } from "../../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

const action = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("route"),
      connectionId: z.uuid(),
      destinationId: z.uuid(),
      idempotencyKey: z.string().trim().min(1).max(200),
    })
    .strict(),
  z
    .object({
      action: z.literal("respond"),
      responseConversationId: z.uuid(),
      responseMessageId: z.uuid(),
    })
    .strict(),
  z.object({ action: z.literal("resume") }).strict(),
  z.object({ action: z.literal("resolve") }).strict(),
  z.object({ action: z.literal("close") }).strict(),
  z.object({ action: z.literal("cancel") }).strict(),
  z
    .object({
      action: z.literal("dispatch"),
      status: z.enum(["accepted", "confirmed", "failed"]),
      failure: z.string().max(1000).optional(),
    })
    .strict(),
]);

type Context = { params: Promise<{ botId: string; interactionId: string }> };

export function GET(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) => {
    const interactionId = z.uuid().parse((await context.params).interactionId);
    return ctx.services.interactions.get(scope, interactionId);
  })(request);
}

export function PATCH(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    const interactionId = z.uuid().parse((await context.params).interactionId);
    const input = action.parse(await readPlatformJson(request));
    const service = ctx.services.interactions;
    if (input.action === "route") {
      return service.route(scope, interactionId, input, (message) =>
        ctx.services.outbox.enqueueOwnerMessage(
          scope,
          { ...message, cause: `interaction:${interactionId}` },
          new Date(),
        ),
      );
    }
    if (input.action === "respond") {
      return service.respond(scope, interactionId, input);
    }
    if (input.action === "resume") return service.resume(scope, interactionId);
    if (input.action === "resolve") return service.resolve(scope, interactionId);
    if (input.action === "close") return service.close(scope, interactionId);
    if (input.action === "cancel") return service.cancel(scope, interactionId);
    return service.markDispatch(scope, interactionId, input.status, input.failure);
  })(request);
}
