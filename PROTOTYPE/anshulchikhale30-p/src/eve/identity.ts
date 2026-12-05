import type { BotScope, Connection } from "../platform/types.ts";

/**
 * Trusted identity mapping for EVE sessions.
 *
 * Web scope is established in `getUser`, which validates the Better Auth
 * session and the caller's tenant membership, then returns a stable encoded
 * principal carrying `userId`, `tenantId`, `botId`. The browser cannot choose
 * its own tenant or bot: those ids come only from server-side verified state.
 *
 * Provider scope (Discord/WhatsApp) is resolved from the verified provider
 * identity that the Chat SDK adapter authenticated, matched against an active
 * `ap_connections` row. An EVE session id is never accepted as proof of
 * tenant/bot ownership.
 */

export type VerifiedPrincipal = Readonly<{
  userId: string;
  tenantId: string;
  botId: string;
}>;

const FIELD = /[|\n]/;

function encodeField(value: string, name: string): string {
  if (!value || FIELD.test(value)) {
    throw new Error(`Invalid ${name} for verified principal`);
  }
  return value;
}

/**
 * Encode `userId|tenantId|botId` as a URL-safe, colon-free token. Web user ids
 * reject `:` for Chat SDK round-tripping, so we emit no separators it cares
 * about; we always recover scope by decoding, never by trusting message text.
 */
export function encodeWebPrincipal(principal: VerifiedPrincipal): string {
  const payload = [
    encodeField(principal.userId, "userId"),
    encodeField(principal.tenantId, "tenantId"),
    encodeField(principal.botId, "botId"),
  ].join("|");
  return `ap_${Buffer.from(payload, "utf8").toString("base64url")}`;
}

export function decodeWebPrincipal(encoded: string | null | undefined): VerifiedPrincipal | null {
  if (!encoded || !encoded.startsWith("ap_")) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(encoded.slice(3), "base64url").toString("utf8");
  } catch {
    return null;
  }
  const parts = decoded.split("|");
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) return null;
  const [userId, tenantId, botId] = parts as [string, string, string];
  return { userId, tenantId, botId };
}

export type ProviderScopeResolution =
  | { kind: "resolved"; scope: BotScope; connection: Connection }
  | { kind: "unresolved"; adapter: string; externalIdentity: string };

/** Minimal store surface needed for provider identity resolution. */
export type ProviderIdentityStore = Readonly<{
  listActiveConnectionsByAdapterIdentity(
    adapter: string,
    externalIdentity: string,
  ): Promise<Connection[]>;
}>;

/**
 * Resolve a provider-authenticated event to tenant/bot scope by matching the
 * adapter name plus verified provider identity against active connections.
 */
export async function resolveProviderScope(
  store: ProviderIdentityStore,
  adapter: string,
  externalIdentity: string,
): Promise<ProviderScopeResolution> {
  if (!adapter || !externalIdentity) {
    return { kind: "unresolved", adapter, externalIdentity };
  }
  const candidates = await store.listActiveConnectionsByAdapterIdentity(adapter, externalIdentity);
  // A verified identity must map to exactly one tenant/bot; ambiguity fails closed.
  const [first, second] = candidates;
  if (!first || second) return { kind: "unresolved", adapter, externalIdentity };
  return {
    kind: "resolved",
    scope: { tenantId: first.tenantId, botId: first.botId },
    connection: first,
  };
}

/**
 * Recover web scope from the EVE/Chat SDK auth context. The principal id is the
 * encoded verified principal emitted by `getUser`; attributes are checked for
 * consistency but never trusted over it.
 */
export function scopeFromAuthAttributes(
  principalId: string,
  attributes: Readonly<Record<string, string | readonly string[]>> | undefined,
): VerifiedPrincipal | null {
  const decoded = decodeWebPrincipal(principalId);
  if (!decoded) return null;
  if (attributes) {
    const tenant = attributes.tenantId;
    const bot = attributes.botId;
    if (typeof tenant === "string" && tenant !== decoded.tenantId) return null;
    if (typeof bot === "string" && bot !== decoded.botId) return null;
  }
  return decoded;
}
