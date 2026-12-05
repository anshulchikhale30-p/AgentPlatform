import type { PlatformStore } from "./store.ts";
import type { BotScope } from "./types.ts";

/**
 * Durable event intake. A source event is acknowledged only after its accepted
 * work is durably recorded. Duplicate delivery is ignored by stable source ID;
 * a failed handler releases the receipt so the platform can retry.
 */
export function eventService(store: PlatformStore) {
  const isNumericCursor = (value: string) => /^\d+$/.test(value);

  return {
    async accept(
      scope: BotScope,
      input: Readonly<{
        connectionId: string;
        sourceEvent: string;
        cursor?: string | null;
        at?: Date;
      }>,
      recordWork: () => Promise<void>,
    ) {
      const at = input.at ?? new Date();
      const claimed = await store.recordEventReceipt(
        scope,
        input.connectionId,
        input.sourceEvent,
        at,
      );
      if (!claimed) return { status: "duplicate" as const };
      try {
        await recordWork();
      } catch (cause) {
        await store.removeEventReceipt(scope, input.connectionId, input.sourceEvent);
        throw cause;
      }
      if (input.cursor) {
        const current = await store.getEventCursor(scope, input.connectionId);
        if (
          !current ||
          !isNumericCursor(current) ||
          !isNumericCursor(input.cursor) ||
          BigInt(input.cursor) > BigInt(current)
        ) {
          await store.setEventCursor(scope, input.connectionId, input.cursor, at);
        }
      }
      return { status: "accepted" as const };
    },

    async cursor(scope: BotScope, connectionId: string) {
      return store.getEventCursor(scope, connectionId);
    },
  };
}

export type EventService = ReturnType<typeof eventService>;
