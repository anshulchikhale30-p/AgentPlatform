// Searches the bot's context: shared items plus this conversation's own items.
import { defineTool } from "eve/tools";
import { z } from "zod";
import { searchBotContext } from "../lib/repo.js";
import { scopeFromAuth } from "../lib/turn-auth.js";

export default defineTool({
  description:
    "Search what the provider has told this bot (policies, schedules, events, earlier answers). Expired items are excluded. Results are ranked keyword matches: use an item only if it actually answers the question; otherwise forward the question instead of guessing.",
  inputSchema: z.object({ query: z.string().min(2) }),
  async execute({ query }, ctx) {
    const scope = scopeFromAuth(ctx.session.auth.current);
    const rows = await searchBotContext(
      { tenantId: scope.tenantId, botId: scope.botId, conversationId: scope.conversationId },
      query,
    );
    if (rows.length === 0) return { found: false };
    return {
      found: true,
      items: rows.map((r) => ({
        id: r.id,
        scope: r.scope,
        content: r.content,
        valid_until: r.validUntil?.toISOString() ?? null,
        saved_at: r.createdAt.toISOString(),
      })),
    };
  },
});
