/**
 * Same-origin bridge for Discord webhooks.
 *
 * Discord (and the gateway forwarder) must reach a public HTTPS origin, while
 * the EVE chat SDK channel listens on a private service. This helper forwards
 * the untouched body and only the Discord authentication headers so the real
 * adapter still performs Ed25519 or gateway-token verification. Browser cookies
 * and arbitrary client headers never cross the bridge.
 */

export const discordWebhookHeaders = [
  "content-type",
  "x-signature-ed25519",
  "x-signature-timestamp",
  "x-discord-gateway-token",
] as const;

export type DiscordWebhookBridgeOptions = Readonly<{
  /** EVE base URL, for example `http://agent-eve:2000`. */
  eveBaseUrl: string;
  /** Injected for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Upper bound for a forwarded request. */
  timeoutMs?: number;
}>;

const DEFAULT_TIMEOUT_MS = 30_000;

export async function forwardDiscordWebhook(
  request: Request,
  options: DiscordWebhookBridgeOptions,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { allow: "POST" },
    });
  }

  const body = await request.arrayBuffer();
  const headers = new Headers();
  for (const name of discordWebhookHeaders) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!headers.has("content-type")) headers.set("content-type", "application/json");

  const base = options.eveBaseUrl.replace(/\/+$/u, "");
  const target = `${base}/eve/v1/discord`;
  const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  let upstream: Response;
  try {
    upstream = await (options.fetchImpl ?? fetch)(target, {
      method: "POST",
      headers,
      body,
      signal,
    });
  } catch {
    return Response.json(
      { error: "Discord bridge unavailable" },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }

  const responseBody = await upstream.arrayBuffer();
  return new Response(responseBody, {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
    },
  });
}
