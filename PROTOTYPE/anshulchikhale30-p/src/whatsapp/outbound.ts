import type { OutboundTransport } from "../platform/outbox.ts";
import type { AdapterSendResult, Connection } from "../platform/types.ts";
import type { WhatsAppCredentials, WhatsAppCredentialResolver } from "./credentials.ts";
import { decodeWhatsAppThreadId } from "./threads.ts";

/**
 * Durable-outbox transport for WhatsApp.
 *
 * Each connection owns its own Meta access token, app secret, verify token, and
 * phone number ID. A send therefore resolves that connection's encrypted
 * credentials and posts through an official adapter constructed for exactly
 * that credential set. Credentials never cross connection boundaries, and a
 * rotated token produces a fresh adapter rather than reusing a cached client.
 */

export type WhatsAppThreadPoster = (
  threadId: string,
  body: string,
  credentials: WhatsAppCredentials,
  options: Readonly<{ apiUrl?: string | undefined; apiVersion?: string | undefined }>,
) => Promise<Readonly<{ id?: string }>>;

const TRANSIENT_HTTP_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const PERMANENT_MESSAGES =
  /Invalid WhatsApp thread ID|accessToken is required|appSecret is required|phoneNumberId is required|verifyToken is required|does not accept credentials/iu;

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function httpStatusOf(cause: unknown): number | null {
  if (!cause || typeof cause !== "object") return null;
  const status = (cause as Record<string, unknown>).status;
  return typeof status === "number" && Number.isInteger(status) ? status : null;
}

/**
 * A WhatsApp 4xx (except rate limiting) is permanent. Network and 5xx failures
 * stay transient so the durable outbox retries them with bounded backoff.
 */
export function isTransientWhatsAppError(cause: unknown): boolean {
  const status = httpStatusOf(cause);
  if (status !== null) return TRANSIENT_HTTP_STATUS.has(status);
  return !PERMANENT_MESSAGES.test(errorMessage(cause));
}

async function defaultPoster(
  threadId: string,
  body: string,
  credentials: WhatsAppCredentials,
  options: Readonly<{ apiUrl?: string | undefined; apiVersion?: string | undefined }>,
): Promise<Readonly<{ id?: string }>> {
  const { createWhatsAppAdapter } = await import("@chat-adapter/whatsapp");
  const adapter = createWhatsAppAdapter({
    accessToken: credentials.accessToken,
    appSecret: credentials.appSecret,
    phoneNumberId: credentials.phoneNumberId,
    verifyToken: credentials.verifyToken,
    apiUrl: options.apiUrl,
    apiVersion: options.apiVersion,
    userName: "agent-platform",
  });
  const message = await adapter.postMessage(threadId, body);
  return typeof message.id === "string" ? { id: message.id } : {};
}

export function createWhatsAppOutboundTransport(deps: {
  resolveCredentials: WhatsAppCredentialResolver;
  post?: WhatsAppThreadPoster;
  apiUrl?: string | undefined;
  apiVersion?: string | undefined;
}): OutboundTransport {
  const post = deps.post ?? defaultPoster;
  return {
    async send(message): Promise<AdapterSendResult> {
      if (message.connection.adapter !== "whatsapp") {
        return {
          status: "failed",
          error: `No outbound transport is configured for adapter "${message.connection.adapter}"`,
          transient: false,
        };
      }

      // The destination thread must belong to this connection's number. This
      // prevents a mislinked destination from sending with another tenant's
      // token.
      try {
        const thread = decodeWhatsAppThreadId(message.destination.externalKey);
        if (thread.phoneNumberId !== message.connection.externalIdentity) {
          return {
            status: "failed",
            error: "The destination thread does not belong to this WhatsApp connection",
            transient: false,
          };
        }
      } catch (cause) {
        return { status: "failed", error: errorMessage(cause), transient: false };
      }

      let credentials: WhatsAppCredentials | null;
      try {
        credentials = await deps.resolveCredentials(message.connection);
      } catch (cause) {
        return { status: "failed", error: errorMessage(cause), transient: false };
      }
      if (!credentials) {
        return {
          status: "failed",
          error: "WhatsApp credentials are unavailable for this connection",
          transient: false,
        };
      }

      try {
        const result = await post(
          message.destination.externalKey,
          message.body,
          credentials,
          { apiUrl: deps.apiUrl, apiVersion: deps.apiVersion },
        );
        return result.id
          ? { status: "confirmed", externalMessageId: result.id }
          : { status: "confirmed" };
      } catch (cause) {
        return {
          status: "failed",
          error: errorMessage(cause),
          transient: isTransientWhatsAppError(cause),
        };
      }
    },
  };
}

/** Re-exported so worker wiring only imports one module. */
export type { WhatsAppCredentialResolver };
export type { Connection };
