import { z } from "zod";
import { botRoute, readPlatformJson } from "../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

const transcribeInput = z
  .object({
    audioBase64: z.string().min(1),
    mimeType: z.string().trim().min(1).max(200),
    language: z.string().trim().min(1).max(20).optional(),
  })
  .strict();

export function GET(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx) => ctx.services.voice.disclosure())(request);
}

/**
 * Backend speech-to-text submission. This is a separate authenticated resource
 * operation; the resulting text is then sent through the EVE web chat channel.
 * Raw audio is never stored by the platform.
 */
export function POST(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    const input = transcribeInput.parse(await readPlatformJson(request));
    const [bot, grants] = await Promise.all([
      ctx.services.store.getBotSettings(scope),
      ctx.services.store.getTenantGrants(scope.tenantId),
    ]);
    if (!bot) return { error: "Bot not found" };
    const result = await ctx.services.voice.promptFor(
      {
        text: "",
        audio: {
          mimeType: input.mimeType,
          data: Buffer.from(input.audioBase64, "base64"),
        },
      },
      {
        tenantVoiceEnabled: grants.voiceInput,
        botVoiceEnabled: bot.voiceInput,
        language: input.language,
      },
    );
    return { text: result.text, source: result.source };
  })(request);
}
