import { createHmac, timingSafeEqual } from "node:crypto";
import {
  createWhatsAppAdapter,
  type WhatsAppAdapter,
  type WhatsAppRawMessage,
  type WhatsAppThreadId,
} from "@chat-adapter/whatsapp";
import type {
  Adapter,
  AdapterPostableMessage,
  Attachment,
  ChatInstance,
  EmojiValue,
  FetchOptions,
  FetchResult,
  FormattedContent,
  Message,
  RawMessage,
  StreamChunk,
  StreamOptions,
  ThreadInfo,
  WebhookOptions,
} from "chat";
import {
  whatsappCredentialFingerprint,
  type WhatsAppCredentials,
} from "./credentials.ts";
import type {
  WhatsAppConnectionCredentials,
  WhatsAppDirectory,
} from "./directory.ts";
import {
  decodeWhatsAppThreadId,
  encodeWhatsAppThreadId,
  type WhatsAppThread,
} from "./threads.ts";

/**
 * Tenant-aware WhatsApp adapter.
 *
 * The official `@chat-adapter/whatsapp` adapter owns one fixed set of
 * credentials. This deployment is multi-tenant, so this wrapper keeps one
 * official adapter instance per credential set and routes every call through the
 * connection that owns the WhatsApp phone number ID:
 *
 * - inbound webhooks are matched by `metadata.phone_number_id` and verified with
 *   that connection's Meta app secret before the official adapter sees them;
 * - thread-scoped calls decode the phone number ID from the
 *   `whatsapp:{phoneNumberId}:{userWaId}` thread id;
 * - credential rotation simply produces a new fingerprint and a new instance.
 *
 * Unknown, inactive, or ambiguous identities fail closed instead of falling back
 * to a process-wide default. That is what keeps tenant credentials isolated.
 */

export type WhatsAppAdapterFactory = (input: {
  credentials: WhatsAppCredentials;
  apiUrl?: string | undefined;
  apiVersion?: string | undefined;
  userName: string;
}) => WhatsAppAdapter;

export type TenantWhatsAppAdapterOptions = Readonly<{
  directory: WhatsAppDirectory;
  userName: string;
  apiUrl?: string | undefined;
  apiVersion?: string | undefined;
  /** Injected for tests; defaults to the official adapter factory. */
  factory?: WhatsAppAdapterFactory;
}>;

const DEFAULT_API_VERSION = "v25.0";
const MAX_CACHED_INSTANCES = 64;

function defaultFactory(input: {
  credentials: WhatsAppCredentials;
  apiUrl?: string | undefined;
  apiVersion?: string | undefined;
  userName: string;
}): WhatsAppAdapter {
  return createWhatsAppAdapter({
    accessToken: input.credentials.accessToken,
    appSecret: input.credentials.appSecret,
    phoneNumberId: input.credentials.phoneNumberId,
    verifyToken: input.credentials.verifyToken,
    apiUrl: input.apiUrl,
    apiVersion: input.apiVersion,
    userName: input.userName,
  });
}

function sameSecret(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function errorResponse(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

/**
 * Verify Meta's `X-Hub-Signature-256` header (HMAC-SHA256 of the raw body with
 * the Meta app secret). The signature must cover the exact bytes Meta sent.
 */
export function verifyWhatsAppSignature(
  body: string,
  signature: string | null,
  appSecret: string,
): boolean {
  if (!signature) return false;
  const match = /^sha256=([0-9a-f]{64})$/iu.exec(signature.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1], "hex");
  const expected = createHmac("sha256", appSecret).update(body, "utf8").digest();
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

/**
 * Collect the phone number IDs present in a Meta webhook payload.
 *
 * One callback URL can receive events for several numbers in the same Meta app.
 * Routing them all through a single connection would leak credentials, so the
 * wrapper only accepts payloads that map unambiguously to one phone number ID.
 */
export function phoneNumberIdsFromWebhookPayload(payload: unknown): string[] {
  const ids = new Set<string>();
  if (!payload || typeof payload !== "object") return [];
  const entries = (payload as { entry?: unknown }).entry;
  if (!Array.isArray(entries)) return [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const changes = (entry as { changes?: unknown }).changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      if (!change || typeof change !== "object") continue;
      const value = (change as { value?: unknown }).value;
      if (!value || typeof value !== "object") continue;
      const metadata = (value as { metadata?: unknown }).metadata;
      if (!metadata || typeof metadata !== "object") continue;
      const phoneNumberId = (metadata as { phone_number_id?: unknown }).phone_number_id;
      if (typeof phoneNumberId === "string" && phoneNumberId.length > 0) {
        ids.add(phoneNumberId);
      }
    }
  }
  return [...ids];
}

export class TenantWhatsAppAdapter
  implements Adapter<WhatsAppThreadId, WhatsAppRawMessage>
{
  readonly name = "whatsapp";
  readonly userName: string;
  readonly persistThreadHistory = true;
  readonly lockScope = "channel" as const;

  private readonly directory: WhatsAppDirectory;
  private readonly apiUrl: string | undefined;
  private readonly apiVersion: string | undefined;
  private readonly factory: WhatsAppAdapterFactory;
  private readonly instances = new Map<string, WhatsAppAdapter>();
  private readonly protocol: WhatsAppAdapter;
  private chat: ChatInstance | null = null;

  constructor(options: TenantWhatsAppAdapterOptions) {
    this.directory = options.directory;
    this.userName = options.userName;
    this.apiUrl = options.apiUrl;
    this.apiVersion = options.apiVersion;
    this.factory = options.factory ?? defaultFactory;
    // Formatting and parsing are credential-free, but the official adapter
    // keeps them on the instance. A placeholder instance avoids inventing a
    // second markdown implementation.
    this.protocol = this.factory({
      credentials: {
        accessToken: "protocol-only",
        appSecret: "protocol-only",
        phoneNumberId: "0",
        verifyToken: "protocol-only",
      },
      apiUrl: options.apiUrl,
      apiVersion: options.apiVersion,
      userName: options.userName,
    });
  }

  async initialize(chat: ChatInstance): Promise<void> {
    this.chat = chat;
    await this.protocol.initialize(chat);
    for (const instance of this.instances.values()) {
      await instance.initialize(chat);
    }
  }

  async disconnect(): Promise<void> {
    // The official adapter has no disconnect hook; dropping the cached
    // instances releases the per-connection clients and their credentials.
    this.instances.clear();
  }

  private async instanceFor(credentials: WhatsAppCredentials): Promise<WhatsAppAdapter> {
    const key = [
      whatsappCredentialFingerprint(credentials),
      this.apiUrl ?? "",
      this.apiVersion ?? DEFAULT_API_VERSION,
      this.userName,
    ].join("|");
    const existing = this.instances.get(key);
    if (existing) return existing;

    const instance = this.factory({
      credentials,
      apiUrl: this.apiUrl,
      apiVersion: this.apiVersion,
      userName: this.userName,
    });
    if (this.chat) await instance.initialize(this.chat);
    this.instances.set(key, instance);
    if (this.instances.size > MAX_CACHED_INSTANCES) {
      const oldest = this.instances.keys().next().value;
      if (oldest !== undefined && oldest !== key) this.instances.delete(oldest);
    }
    return instance;
  }

  private async credentialsForThread(
    threadId: string,
  ): Promise<WhatsAppConnectionCredentials> {
    const { phoneNumberId } = decodeWhatsAppThreadId(threadId);
    const candidates = await this.directory.findByPhoneNumberId(phoneNumberId);
    const [first, second] = candidates;
    if (!first) {
      throw new Error(
        `No active WhatsApp connection owns phone number ID ${phoneNumberId}`,
      );
    }
    if (second) {
      throw new Error(
        `WhatsApp phone number ID ${phoneNumberId} is ambiguous across connections`,
      );
    }
    return first;
  }

  private async withThread<T>(
    threadId: string,
    run: (adapter: WhatsAppAdapter) => Promise<T>,
  ): Promise<T> {
    const { credentials } = await this.credentialsForThread(threadId);
    return run(await this.instanceFor(credentials));
  }

  async handleWebhook(request: Request, options?: WebhookOptions): Promise<Response> {
    if (request.method === "GET") return this.handleVerification(request);
    if (request.method !== "POST") {
      return errorResponse("Method Not Allowed", 405);
    }
    return this.handleEvent(request, options);
  }

  /**
   * Meta verification challenge. The token is tenant-supplied, so the wrapper
   * accepts the challenge only when it matches an active connection's verify
   * token. No phone number ID is present on this request.
   */
  private async handleVerification(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    if (mode !== "subscribe" || !token || !challenge) {
      return errorResponse("Forbidden", 403);
    }
    const candidates = await this.directory.listActive();
    if (!candidates.some((candidate) => sameSecret(token, candidate.credentials.verifyToken))) {
      return errorResponse("Forbidden", 403);
    }
    return new Response(challenge, {
      status: 200,
      headers: { "cache-control": "no-store" },
    });
  }

  private async handleEvent(
    request: Request,
    options?: WebhookOptions,
  ): Promise<Response> {
    const raw = new Uint8Array(await request.arrayBuffer());
    const body = Buffer.from(raw).toString("utf8");

    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      return errorResponse("Invalid JSON", 400);
    }

    const phoneNumberIds = phoneNumberIdsFromWebhookPayload(payload);
    if (phoneNumberIds.length !== 1) {
      return errorResponse(
        phoneNumberIds.length === 0
          ? "Webhook payload has no phone number ID"
          : "Webhook payload spans multiple phone number IDs",
        400,
      );
    }

    const signature = request.headers.get("x-hub-signature-256");
    const candidates = await this.directory.findByPhoneNumberId(phoneNumberIds[0]);
    if (candidates.length === 0) {
      return errorResponse("Unknown WhatsApp phone number ID", 401);
    }

    const verified = candidates.filter((candidate) =>
      verifyWhatsAppSignature(body, signature, candidate.credentials.appSecret),
    );
    const [match, second] = verified;
    if (!match) {
      return errorResponse("Invalid signature", 401);
    }
    if (second) {
      return errorResponse("Ambiguous WhatsApp app secret", 409);
    }

    const instance = await this.instanceFor(match.credentials);
    const forwarded = new Request(request.url, {
      method: "POST",
      headers: request.headers,
      body: raw,
    });
    return instance.handleWebhook(forwarded, options);
  }

  encodeThreadId(platformData: WhatsAppThreadId): string {
    return encodeWhatsAppThreadId(platformData);
  }

  decodeThreadId(threadId: string): WhatsAppThreadId {
    return decodeWhatsAppThreadId(threadId);
  }

  channelIdFromThreadId(threadId: string): string {
    const { phoneNumberId } = decodeWhatsAppThreadId(threadId);
    return `whatsapp:${phoneNumberId}`;
  }

  isDM(_threadId: string): boolean {
    return true;
  }

  async openDM(_userId: string): Promise<string> {
    throw new Error(
      "Opening a WhatsApp DM requires the business phone number ID; use an existing thread instead",
    );
  }

  parseMessage(raw: WhatsAppRawMessage): Message<WhatsAppRawMessage> {
    return this.protocol.parseMessage(raw);
  }

  renderFormatted(content: FormattedContent): string {
    return this.protocol.renderFormatted(content);
  }

  rehydrateAttachment(attachment: Attachment): Attachment {
    const mediaId = attachment.fetchMetadata?.mediaId;
    if (typeof mediaId !== "string" || mediaId.length === 0) return attachment;
    return {
      ...attachment,
      fetchData: async () => {
        // Serialized attachments do not carry a tenant scope. Try active
        // connections and return the first successful download; media IDs are
        // provider-issued opaque identifiers, never tenant input.
        let lastError: unknown;
        for (const candidate of await this.directory.listActive()) {
          try {
            const instance = await this.instanceFor(candidate.credentials);
            return await instance.downloadMedia(mediaId);
          } catch (cause) {
            lastError = cause;
          }
        }
        throw lastError instanceof Error
          ? lastError
          : new Error("WhatsApp media is unavailable");
      },
    };
  }

  async postMessage(
    threadId: string,
    message: AdapterPostableMessage,
  ): Promise<RawMessage<WhatsAppRawMessage>> {
    return this.withThread(threadId, (adapter) => adapter.postMessage(threadId, message));
  }

  async reply(
    threadId: string,
    messageId: string,
    message: AdapterPostableMessage,
  ): Promise<RawMessage<WhatsAppRawMessage>> {
    return this.withThread(threadId, (adapter) =>
      adapter.reply(threadId, messageId, message),
    );
  }

  async editMessage(
    threadId: string,
    messageId: string,
    message: AdapterPostableMessage,
  ): Promise<RawMessage<WhatsAppRawMessage>> {
    return this.withThread(threadId, (adapter) =>
      adapter.editMessage(threadId, messageId, message),
    );
  }

  async deleteMessage(threadId: string, messageId: string): Promise<void> {
    await this.withThread(threadId, (adapter) => adapter.deleteMessage(threadId, messageId));
  }

  async addReaction(
    threadId: string,
    messageId: string,
    emoji: EmojiValue | string,
  ): Promise<void> {
    await this.withThread(threadId, (adapter) =>
      adapter.addReaction(threadId, messageId, emoji),
    );
  }

  async removeReaction(
    threadId: string,
    messageId: string,
    emoji: EmojiValue | string,
  ): Promise<void> {
    await this.withThread(threadId, (adapter) =>
      adapter.removeReaction(threadId, messageId, emoji),
    );
  }

  async startTyping(threadId: string, status?: string): Promise<void> {
    await this.withThread(threadId, (adapter) => adapter.startTyping(threadId, status));
  }

  async markAsRead(
    threadId: string,
    messageId: string,
    message?: Message<WhatsAppRawMessage>,
  ): Promise<void> {
    await this.withThread(threadId, (adapter) =>
      adapter.markAsRead(threadId, messageId, message),
    );
  }

  async fetchMessages(
    threadId: string,
    options?: FetchOptions,
  ): Promise<FetchResult<WhatsAppRawMessage>> {
    return this.withThread(threadId, (adapter) => adapter.fetchMessages(threadId, options));
  }

  async fetchThread(threadId: string): Promise<ThreadInfo> {
    return this.withThread(threadId, (adapter) => adapter.fetchThread(threadId));
  }

  async stream(
    threadId: string,
    textStream: AsyncIterable<string | StreamChunk>,
    options?: StreamOptions,
  ): Promise<RawMessage<WhatsAppRawMessage> | null> {
    return this.withThread(threadId, (adapter) => adapter.stream(threadId, textStream, options));
  }
}

/** Re-exported for tests and callers that need the thread shape. */
export type { WhatsAppThread };
