/**
 * Same-origin bridge for WhatsApp webhooks.
 *
 * Meta requires a stable public HTTPS origin, while the EVE chat SDK channel
 * listens on a private service. This helper forwards the untouched body and only
 * the Meta signature header so the real adapter still performs HMAC
 * verification. Browser cookies and arbitrary client headers never cross the
 * bridge. Meta verifies the callback URL with a GET request, so both methods are
 * forwarded.
 */

export const whatsappWebhookHeaders = ["content-type", "x-hub-signature-256"] as const;

export type WhatsAppWebhookBridgeOptions = Readonly<{
  /** EVE base URL, for example `http://agent-eve:2000`. */
  eveBaseUrl: string;
  /** Injected for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Upper bound for a forwarded request. */
  timeoutMs?: number;
}>;

const DEFAULT_TIMEOUT_MS = 30_000;

export async function forwardWhatsAppWebhook(
  request: Request,
  options: WhatsAppWebhookBridgeOptions,
): Promise<Response> {
  if (request.method !== "POST" && request.method !== "GET") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { allow: "GET, POST" },
    });
  }

  const body = request.method === "POST" ? await request.arrayBuffer() : undefined;
  const headers = new Headers();
  for (const name of whatsappWebhookHeaders) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  const base = options.eveBaseUrl.replace(/\/+$/u, "");
  const search = new URL(request.url).search;
  const target = `${base}/eve/v1/whatsapp${search}`;
  const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  let upstream: Response;
  try {
    upstream = await (options.fetchImpl ?? fetch)(target, {
      method: request.method,
      headers,
      body,
      signal,
    });
  } catch {
    return Response.json(
      { error: "WhatsApp bridge unavailable" },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }

  const responseBody = await upstream.arrayBuffer();
  return new Response(responseBody, {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "text/plain",
      "cache-control": "no-store",
    },
  });
}
