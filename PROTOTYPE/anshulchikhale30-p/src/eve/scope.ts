import type { BotScope } from "../platform/types.ts";
import { scopeFromAuthAttributes } from "./identity.ts";

/** Minimal shape of EVE's authenticated session caller. */
export type SessionAuthLike =
  | { principalId?: string; attributes?: Readonly<Record<string, string | readonly string[]>> }
  | null
  | undefined;

/**
 * Recover tenant/bot scope from trusted EVE session auth. The scope comes only
 * from verified server-side identity, never from prompt text or tool arguments.
 */
export function scopeFromSession(auth: SessionAuthLike): BotScope {
  const principalId = auth?.principalId ?? "";
  const attributes = auth?.attributes;
  // Web principals carry the encoded verified principal id.
  const verified = scopeFromAuthAttributes(principalId, attributes);
  if (verified) return { tenantId: verified.tenantId, botId: verified.botId };

  // Provider events pass trusted scope as attributes resolved before `send`.
  const tenantId = stringAttr(attributes, "tenantId");
  const botId = stringAttr(attributes, "botId");
  if (tenantId && botId) return { tenantId, botId };
  throw new Error("A verified tenant/bot scope is required for this turn.");
}

function stringAttr(
  attributes: Readonly<Record<string, string | readonly string[]>> | undefined,
  key: string,
): string | null {
  const value = attributes?.[key];
  return typeof value === "string" ? value : null;
}
