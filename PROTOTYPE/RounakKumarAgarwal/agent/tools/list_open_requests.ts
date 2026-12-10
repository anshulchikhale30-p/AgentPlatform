// Provider team only: all questions still waiting for an answer.
import { defineTool } from "eve/tools";
import { z } from "zod";
import { openInteractionsForBot } from "../lib/repo.js";
import { scopeFromAuth } from "../lib/turn-auth.js";

export default defineTool({
  description: "Provider team only: list questions from members that are still waiting for an answer (summaries only).",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const scope = scopeFromAuth(ctx.session.auth.current);
    if (scope.kind !== "provider_group") return { error: "Only available to the provider team." };
    const rows = await openInteractionsForBot(scope);
    return rows.map((r) => ({ reference: `#${r.id.slice(0, 6).toUpperCase()}`, summary: r.summary, asked_at: r.createdAt.toISOString() }));
  },
});
