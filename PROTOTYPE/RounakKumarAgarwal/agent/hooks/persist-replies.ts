// Saves each finished agent reply as a message in its conversation (EVE delivers it).
import { defineHook } from "eve/hooks";
import { maybeScope } from "../lib/turn-auth.js";

export default defineHook({
  events: {
    async "content.completed"(event, ctx) {
      const { kind, phase, value } = event.data as { kind?: string; phase?: string; value?: unknown };
      if (kind !== "text" || phase !== "reply" || typeof value !== "string" || !value.trim()) return;
      const scope = maybeScope(ctx.session.auth.current);
      if (!scope) return;
      const { recordMessage } = await import("../lib/repo.js");
      // The id is stable per event, so a repeated hook call doesn't save the reply twice.
      await recordMessage({ scope, role: "agent", externalMessageId: `eve:${ctx.occurrence.idempotencyKey}`, text: value });
    },
  },
});
