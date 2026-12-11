import type { OutboundTransport } from "../platform/outbox.ts";
import type { AdapterSendResult, Connection } from "../platform/types.ts";

/**
 * Durable-outbox transport for Discord.
 *
 * Each connection owns its own bot token and public key. A transport send
 * therefore resolves the connection's encrypted credentials, constructs an
 * adapter for exactly that credential pair, and posts to the destination's
 * canonical thread id. Credentials never cross connection boundaries.
 */

export type DiscordBotCredentials = Readonly<{
  botToken: string;
  publicKey: string;
}>;

export type DiscordCredentialResolver = (
  connection: Connection,
) => Promise<DiscordBotCredentials | null>;

export type DiscordThreadPoster = (
  threadId: string,
  body: string,
  credentials: DiscordBotCredentials & Readonly<{ applicationId: string }>,
) => Promise<Readonly<{ id?: string }>>;

const TRANSIENT_HTTP_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const PERMANENT_MESSAGES =
  /Invalid Discord thread ID|botToken is required|publicKey or webhookVerifier is required|applicationId is required/u;

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function httpStatusOf(cause: unknown): number | null {
  if (!cause || typeof cause !== "object") return null;
  const record = cause as Record<string, unknown>;
  const status = record.status;
  if (typeof status === "number" && Number.isInteger(status)) return status;
  const nested = record.originalError;
  if (nested && nested !== cause) {
    const nestedStatus = httpStatusOf(nested);
    if (nestedStatus !== null) return nestedStatus;
  }
  const message = typeof record.message === "string" ? record.message : "";
  const match = message.match(/Discord API error:\s*(\d{3})/u);
  return match ? Number(match[1]) : null;
}

/**
 * A Discord 4xx (except rate limiting) is permanent. Network and 5xx failures
 * stay transient so the durable outbox retries them with bounded backoff.
 */
export function isTransientDiscordError(cause: unknown): boolean {
  const status = httpStatusOf(cause);
  if (status !== null) return TRANSIENT_HTTP_STATUS.has(status);
  return !PERMANENT_MESSAGES.test(errorMessage(cause));
}

async function defaultPoster(
  threadId: string,
  body: string,
  credentials: DiscordBotCredentials & Readonly<{ applicationId: string }>,
): Promise<Readonly<{ id?: string }>> {
  const { createDiscordAdapter } = await import("@chat-adapter/discord");
  const adapter = createDiscordAdapter({
    botToken: credentials.botToken,
    publicKey: credentials.publicKey,
    applicationId: credentials.applicationId,
  });
  const message = await adapter.postMessage(threadId, body);
  return typeof message.id === "string" ? { id: message.id } : {};
}

export function createDiscordOutboundTransport(deps: {
  resolveCredentials: DiscordCredentialResolver;
  post?: DiscordThreadPoster;
}): OutboundTransport {
  const post = deps.post ?? defaultPoster;
  return {
    async send(message): Promise<AdapterSendResult> {
      if (message.connection.adapter !== "discord") {
        return {
          status: "failed",
          error: `No outbound transport is configured for adapter "${message.connection.adapter}"`,
          transient: false,
        };
      }

      let credentials: DiscordBotCredentials | null;
      try {
        credentials = await deps.resolveCredentials(message.connection);
      } catch (cause) {
        return { status: "failed", error: errorMessage(cause), transient: false };
      }
      if (!credentials) {
        return {
          status: "failed",
          error: "Discord credentials are unavailable for this connection",
          transient: false,
        };
      }

      try {
        const result = await post(message.destination.externalKey, message.body, {
          ...credentials,
          applicationId: message.connection.externalIdentity,
        });
        return result.id
          ? { status: "confirmed", externalMessageId: result.id }
          : { status: "confirmed" };
      } catch (cause) {
        return {
          status: "failed",
          error: errorMessage(cause),
          transient: isTransientDiscordError(cause),
        };
      }
    },
  };
}
