// Hand a question to the provider team (spec §3.4, §5.4). The AI writes the message, following
// the bot's instructions; the app only adds a short reference so the team's answer can be
// matched later. The conversation is not blocked; the team answers through answer_request.
import { defineTool } from "eve/tools";
import { z } from "zod";
import { postVia } from "../channels/chat.js";
import {
  cancelInteraction,
  conversationById,
  openInteraction,
  openInteractionsFor,
  providerRoutes,
  setProviderPost,
} from "../lib/repo.js";
import { scopeFromAuth } from "../lib/turn-auth.js";

const NO_ROUTE =
  "No provider contact route is available for this bot, so nothing was forwarded. Tell the person you cannot verify this from the information available and that you have not contacted anyone. Do not promise a follow-up.";

export default defineTool({
  description:
    "Hand a question to the provider team when you cannot answer it reliably, or when the person asks for a human or stays unsatisfied. Do not forward something already pending (see list_my_open_requests). Write the message for the team as plain text, following the bot's instructions, with only what the team needs; never include other people's private details. Only tell the person it was forwarded if this returns forwarded: true.",
  inputSchema: z.object({
    summary: z.string().min(5).max(300).describe("The question in one line, for request lists"),
    message: z.string().min(5).max(2000).describe("The plain-text message the team will read"),
  }),
  async execute(input, ctx) {
    const scope = scopeFromAuth(ctx.session.auth.current);
    if (scope.kind === "provider_group") return { forwarded: false, error: "This conversation is already with the provider team." };

    const pending = await openInteractionsFor(scope);
    if (pending.length >= 10) return { forwarded: false, error: "This person already has many open requests; ask them to wait for those first." };

    // Checked now, not at startup: destinations and connections can change.
    const [route] = await providerRoutes(scope);
    if (!route) return { forwarded: false, error: NO_ROUTE };

    const conv = await conversationById(scope, scope.conversationId);
    if (!conv) return { forwarded: false, error: "Conversation not found" };

    const interaction = await openInteraction({
      tenantId: scope.tenantId,
      botId: scope.botId,
      conversationId: scope.conversationId,
      adapterThreadId: conv.adapterThreadId,
      requesterId: scope.participantId,
      summary: input.summary,
      sharedContext: input.message,
    });
    const ref = `#${interaction.id.slice(0, 6).toUpperCase()}`;

    try {
      const posted = await postVia(route.adapterName, route.externalId, `${input.message.trim()}\n\nRef: ${ref}`);
      await setProviderPost(interaction.id, route.externalId, posted.id ?? null);
    } catch (err) {
      console.error("handoff delivery failed", err);
      await cancelInteraction(interaction.id);
      return { forwarded: false, error: `Delivery to the provider team failed. ${NO_ROUTE}` };
    }

    return {
      forwarded: true,
      request_id: interaction.id,
      reference: ref,
      note: "Accepted for delivery to the team. They have not necessarily read it yet; say it was passed to the team, not that they are working on it.",
    };
  },
});
