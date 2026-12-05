import { z } from "zod";
import { botRoute } from "../../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ botId: string; attachmentId: string }> };

export function GET(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) => {
    const attachmentId = z.uuid().parse((await context.params).attachmentId);
    const result = await ctx.services.attachments.retrieve(scope, attachmentId);
    if (result.kind === "content") {
      const body = new Uint8Array(result.content);
      return new Response(body, {
        headers: {
          "content-type": result.attachment.mimeType,
          "content-disposition": `inline; filename="${result.attachment.filename.replace(/"/g, "")}"`,
          "cache-control": "no-store",
        },
      });
    }
    if (result.kind === "reference") {
      return {
        kind: "reference",
        filename: result.attachment.filename,
        mimeType: result.attachment.mimeType,
        reference: result.reference,
      };
    }
    return {
      kind: "unavailable",
      filename: result.attachment.filename,
      message: result.message,
    };
  })(request);
}

export function DELETE(request: Request, context: Context) {
  return botRoute(context, async (ctx, scope) => {
    const attachmentId = z.uuid().parse((await context.params).attachmentId);
    await ctx.services.attachments.remove(scope, attachmentId);
    return { status: "removed" };
  })(request);
}
