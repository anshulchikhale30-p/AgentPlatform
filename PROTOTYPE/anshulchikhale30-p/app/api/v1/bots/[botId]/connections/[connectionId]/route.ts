import { z } from "zod";
import { botRoute, readPlatformJson } from "../../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("verify") }).strict(),
  z.object({ action: z.literal("revoke") }).strict(),
  z
    .object({ action: z.literal("rotate"), credentialName: z.string().trim().min(1).max(200) })
    .strict(),
  z
    .object({
      action: z.literal("replace"),
      adapter: z.string().min(1).max(100),
      externalIdentity: z.string().trim().min(1).max(300),
      label: z.string().trim().max(200).nullable().optional(),
      credentialName: z.string().trim().max(200).nullable().optional(),
    })
    .strict(),
]);

type Context = { params: Promise<{ botId: string; connectionId: string }> };

async function connectionId(context: Context) {
  return z.uuid().parse((await context.params).connectionId);
}

export function PATCH(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    const id = await connectionId(context);
    const input = action.parse(await readPlatformJson(request));
    if (input.action === "verify") return ctx.services.connections.verify(scope, id);
    if (input.action === "revoke") return ctx.services.connections.revoke(scope, id);
    if (input.action === "rotate") {
      return ctx.services.connections.rotateCredential(scope, id, input.credentialName);
    }
    const result = await ctx.services.connections.replace(scope, id, {
      scope,
      adapter: input.adapter,
      externalIdentity: input.externalIdentity,
      label: input.label ?? null,
      credentialName: input.credentialName ?? null,
    });
    return result.replacement;
  })(request);
}

export function DELETE(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) => {
    await ctx.requireManager(scope.tenantId);
    const id = await connectionId(context);
    return ctx.services.connections.revoke(scope, id);
  })(request);
}
