// The asker's questions still waiting for the team.
import { defineTool } from "eve/tools";
import { z } from "zod";
import { openInteractionsFor } from "../lib/repo.js";
import { scopeFromAuth } from "../lib/turn-auth.js";

export default defineTool({
  description: "List this person's requests that are still waiting for the provider team, so you do not forward the same question twice.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const scope = scopeFromAuth(ctx.session.auth.current);
    if (scope.kind === "provider_group") return { error: "Use list_open_requests with the provider team." };
    const rows = await openInteractionsFor(scope);
    return rows.map((r) => ({ request_id: r.id, summary: r.summary, status: r.status, asked_at: r.createdAt.toISOString() }));
  },
});
