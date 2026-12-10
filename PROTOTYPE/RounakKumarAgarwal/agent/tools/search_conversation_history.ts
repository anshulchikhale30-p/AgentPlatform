// Spec §6: searches every saved message of the CURRENT conversation, including those
// the AI no longer has in context after compaction.
import { defineTool } from "eve/tools";
import { z } from "zod";
import { getMessage, searchConversation } from "../lib/repo.js";
import { scopeFromAuth } from "../lib/turn-auth.js";

export default defineTool({
  description:
    "Search this conversation's complete stored message history (user and assistant messages, from the very first one). Use it when the person refers to something said earlier that is not in your current context, before asking them to repeat it. Pass message_id to fetch one full message.",
  inputSchema: z.object({
    query: z.string().optional().describe("Words or a quoted phrase to find"),
    message_id: z.string().uuid().optional().describe("Fetch the exact full text of one message returned earlier"),
    limit: z.number().int().min(1).max(20).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  async execute(input, ctx) {
    const scope = scopeFromAuth(ctx.session.auth.current);
    const conv = { tenantId: scope.tenantId, botId: scope.botId, conversationId: scope.conversationId };

    if (input.message_id) {
      const m = await getMessage(conv, input.message_id);
      return m ? { found: true, message: m } : { found: false };
    }
    if (!input.query?.trim()) return { error: "Provide query or message_id" };

    const limit = input.limit ?? 8;
    const offset = input.offset ?? 0;
    const rows = await searchConversation(conv, input.query, limit + 1, offset);
    const page = rows.slice(0, limit);
    return {
      found: page.length > 0,
      results: page.map((r) => ({
        message_id: r.messageId,
        speaker: r.role,
        sent_at: r.sentAt.toISOString(),
        text: r.text.length > 600 ? `${r.text.slice(0, 600)}… [use message_id for the full text]` : r.text,
      })),
      next_offset: rows.length > limit ? offset + limit : null,
    };
  },
});
