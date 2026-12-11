import { forwardDiscordWebhook } from "../../../../../src/discord/webhook.ts";

export const dynamic = "force-dynamic";

/**
 * Public Discord ingress.
 *
 * Discord requires a stable public origin, but the EVE chat SDK channel listens
 * on a private service. Forward the raw body and only the Discord
 * authentication headers; EVE still performs signature or gateway-token
 * verification against the registered adapter.
 */
export async function POST(request: Request): Promise<Response> {
  const eveBaseUrl = process.env.EVE_WEB_URL;
  if (!eveBaseUrl) {
    return Response.json({ error: "The agent runtime is not configured" }, { status: 503 });
  }
  return forwardDiscordWebhook(request, { eveBaseUrl });
}
