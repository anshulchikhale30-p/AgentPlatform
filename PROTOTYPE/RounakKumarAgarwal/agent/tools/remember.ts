// Keeps context for later. The AI decides shared vs. conversation-only from the bot's
// instructions and the provider's own words. The one fixed rule (spec §2.3): shared context
// can only come from the provider's conversations; a customer conversation never writes it.
import { defineTool } from "eve/tools";
import { z } from "zod";
import { storeBotContext } from "../lib/repo.js";
import { scopeFromAuth } from "../lib/turn-auth.js";

export default defineTool({
  description:
    "Keep information for later. scope 'shared' = bot-level knowledge reused in every conversation (only allowed in the provider team's conversation, and never with personal or conversation-specific details); scope 'conversation' = kept only for this conversation. When unsure, use 'conversation'. Write a self-contained statement with concrete dates/times and timezone.",
  inputSchema: z.object({
    content: z.string().min(3).max(4000),
    scope: z.enum(["shared", "conversation"]),
    valid_until: z.string().datetime({ offset: true }).optional().describe("When this stops being true (ISO-8601 with offset)"),
    request_id: z.string().uuid().optional().describe("The request this relates to, if any"),
  }),
  async execute(input, ctx) {
    const scope = scopeFromAuth(ctx.session.auth.current);
    if (input.scope === "shared" && scope.kind !== "provider_group") {
      return { saved: false, error: "Shared context can only be added from the provider team's conversation. Keep this as 'conversation' context instead." };
    }
    const row = await storeBotContext({
      tenantId: scope.tenantId,
      botId: scope.botId,
      scope: input.scope,
      conversationId: scope.conversationId,
      content: input.content,
      validUntil: input.valid_until ? new Date(input.valid_until) : null,
      interactionId: input.request_id ?? null,
    });
    return { saved: true, id: row.id, scope: input.scope };
  },
});
