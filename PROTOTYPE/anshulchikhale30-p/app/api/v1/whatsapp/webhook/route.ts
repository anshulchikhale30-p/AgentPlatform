import { forwardWhatsAppWebhook } from "../../../../../src/whatsapp/webhook.ts";

export const dynamic = "force-dynamic";

/**
 * Public WhatsApp ingress.
 *
 * Meta requires a stable public HTTPS origin, but the EVE chat SDK channel
 * listens on a private service. Forward the raw body (and the query string used
 * by Meta's verification challenge) plus only the signature headers; EVE still
 * resolves the owning tenant connection and verifies the HMAC against that
 * connection's app secret.
 */
async function bridge(request: Request): Promise<Response> {
  const eveBaseUrl = process.env.EVE_WEB_URL;
  if (!eveBaseUrl) {
    return Response.json({ error: "The agent runtime is not configured" }, { status: 503 });
  }
  return forwardWhatsAppWebhook(request, { eveBaseUrl });
}

export const GET = bridge;
export const POST = bridge;
