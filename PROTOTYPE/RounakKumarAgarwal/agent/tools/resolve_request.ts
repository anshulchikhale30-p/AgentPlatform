// Marks one request as answered.
import { defineTool } from "eve/tools";
import { z } from "zod";
import { openInteractionsFor, resolveInteraction } from "../lib/repo.js";
import { scopeFromAuth } from "../lib/turn-auth.js";

export default defineTool({
  description: "Mark one of this person's requests resolved after you relayed the provider's answer. Resolve only the exact request that was answered.",
  inputSchema: z.object({ request_id: z.string().uuid() }),
  async execute({ request_id }, ctx) {
    const scope = scopeFromAuth(ctx.session.auth.current);
    // Only the asker's own requests can be resolved.
    const own = await openInteractionsFor(scope);
    if (!own.some((r) => r.id === request_id)) return { error: "No such open request for this person." };
    return { resolved: await resolveInteraction(scope, request_id) };
  },
});
