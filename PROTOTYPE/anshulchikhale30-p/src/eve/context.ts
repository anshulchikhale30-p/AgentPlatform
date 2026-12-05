import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The trusted scope for one accepted chat turn. It is derived from the verified
 * Chat SDK identity before the gateway runs, never from message text or model
 * output.
 */
export type EveTurnScope = Readonly<{
  tenantId: string;
  botId: string;
  principalId: string;
  adapter: string;
}>;

/**
 * Structural subset of EVE's `DeliveryResult`. `status` is a literal union so
 * `status === "failed"` narrows to the branch that carries `error`.
 */
export type EveDeliveryResult =
  | { status: "failed"; error: unknown }
  | { status: "awaiting-input" | "completed" | "cancelled"; reply: string | undefined };

export type EveSend = (
  message: string,
  options: Readonly<{
    thread: unknown;
    idempotencyKey: string;
    auth: EveAuth | null;
    context?: readonly string[];
    title?: string;
  }>,
) => Promise<{
  result(options?: { signal?: AbortSignal }): Promise<EveDeliveryResult>;
}>;

export type EveAuth = Readonly<{
  attributes: Readonly<Record<string, string | readonly string[]>>;
  authenticator: string;
  principalId: string;
  principalType: string;
}>;

export type EveHandlerContext = Readonly<{
  scope: EveTurnScope;
  thread: unknown;
  auth: EveAuth | null;
  send: EveSend;
}>;

/**
 * The EVE Chat SDK handler installs the originating thread here so the shared
 * gateway runtime can call the channel's `send` operation. Async local storage
 * keeps concurrent adapter requests isolated.
 */
export const eveHandlerContext = new AsyncLocalStorage<EveHandlerContext>();

export function currentEveHandler(): EveHandlerContext | undefined {
  return eveHandlerContext.getStore();
}
