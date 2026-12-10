// The trusted "who is asking, where" for a turn. The gateway attaches it to each turn
// sent to EVE; tools read it back. The AI never supplies these ids itself.
import type { TurnScope } from "./repo.js";

export interface TurnAuth {
  authenticator: string;
  principalType: string;
  principalId: string;
  attributes: Record<string, string>;
}

export function turnAuth(scope: TurnScope, platformUserId: string): TurnAuth {
  return {
    authenticator: "chatbot-gateway",
    principalType: scope.kind === "provider_group" ? "provider" : "participant",
    principalId: scope.participantId,
    attributes: {
      tenantId: scope.tenantId,
      botId: scope.botId,
      connectionId: scope.connectionId,
      conversationId: scope.conversationId,
      participantId: scope.participantId,
      kind: scope.kind,
      platformUserId,
    },
  };
}

interface AuthLike {
  readonly authenticator: string;
  readonly attributes: Readonly<Record<string, string | readonly string[]>>;
}

/** Reads the scope inside a tool or hook. Throws if the turn did not come through the gateway. */
export function scopeFromAuth(auth: AuthLike | null | undefined): TurnScope {
  if (!auth || auth.authenticator !== "chatbot-gateway") {
    throw new Error("No verified gateway scope for this turn");
  }
  const a = auth.attributes;
  const get = (k: string) => {
    const v = a[k];
    if (typeof v !== "string" || !v) throw new Error(`Missing scope attribute ${k}`);
    return v;
  };
  const kind = get("kind");
  if (kind !== "dm" && kind !== "group" && kind !== "provider_group") throw new Error("Invalid conversation kind");
  return {
    tenantId: get("tenantId"),
    botId: get("botId"),
    connectionId: get("connectionId"),
    conversationId: get("conversationId"),
    participantId: get("participantId"),
    kind,
  };
}

/** Same, but returns null instead of throwing. */
export function maybeScope(auth: AuthLike | null | undefined): TurnScope | null {
  try {
    return scopeFromAuth(auth);
  } catch {
    return null;
  }
}
