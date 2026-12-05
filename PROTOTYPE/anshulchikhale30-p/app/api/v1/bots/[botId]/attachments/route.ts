import { z } from "zod";
import { botRoute, readPlatformJson } from "../../../../../../src/platform/route.ts";
import {
  ATTACHMENT_JSON_LIMIT,
  attachmentUploadInput,
} from "../../../../../../src/platform/http.ts";
import { NotFoundError } from "../../../../../../src/platform/errors.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    const conversationId = z.uuid().parse(new URL(request.url).searchParams.get("conversationId"));
    return ctx.services.attachments.list(scope, conversationId);
  })(request);
}

export function POST(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    const input = attachmentUploadInput.parse(
      await readPlatformJson(request, ATTACHMENT_JSON_LIMIT),
    );
    const [bot, grants] = await Promise.all([
      ctx.services.store.getBotSettings(scope),
      ctx.services.store.getTenantGrants(scope.tenantId),
    ]);
    if (!bot) throw new NotFoundError("Bot not found");
    await ctx.services.attachments.assertIngestAllowed({
      tenantEnabled: grants.attachments,
      botEnabled: bot.attachments,
      retainByDefault: false,
    });
    const content = Buffer.from(input.base64, "base64");
    const result = await ctx.services.attachments.ingest(
      scope,
      {
        conversationId: input.conversationId,
        messageId: input.messageId ?? null,
        attachments: [{ filename: input.filename, mimeType: input.mimeType, data: content }],
        retentionRequested: input.retentionRequested,
      },
      { tenantEnabled: true, botEnabled: true, retainByDefault: false },
    );
    return result.accepted[0] ?? null;
  })(request);
}
