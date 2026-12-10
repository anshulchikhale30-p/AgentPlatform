// Team side only: deliver a team member's answer to the person who asked. The answer goes
// back through EVE into the asker's own conversation (ctx.to), where the agent relays it,
// saves it per the bot's instructions and resolves the request.
import { defineTool } from "eve/tools";
import { z } from "zod";
import channel from "../channels/chat.js";
import { conversationById, findInteraction, participantById, recordInteractionResponse } from "../lib/repo.js";
import { scopeFromAuth, turnAuth } from "../lib/turn-auth.js";

export default defineTool({
  description:
    "Provider team only. When a team member answers a request that is waiting (its reference looks like #B139E8; see list_open_requests), pass their answer to the person who asked. Use the team member's words; do not add facts. If it is unclear which request they mean, ask them.",
  inputSchema: z.object({
    request: z.string().min(4).describe("The request id or reference, e.g. #B139E8"),
    answer: z.string().min(1).max(4000).describe("The team's answer, in their words"),
  }),
  async execute(input, ctx) {
    const scope = scopeFromAuth(ctx.session.auth.current);
    if (scope.kind !== "provider_group") return { delivered: false, error: "Only the provider team can answer requests." };

    const interaction = await findInteraction(scope, input.request);
    if (!interaction) return { delivered: false, error: "No request matches that reference." };
    if (interaction.status === "resolved" || interaction.status === "cancelled") {
      return { delivered: false, error: `That request is already ${interaction.status}.` };
    }

    const responder = await participantById(scope, scope.participantId);
    const first = await recordInteractionResponse(interaction.id, input.answer, responder?.externalId ?? "unknown");
    const requester = await participantById(scope, interaction.requesterId);
    const origin = await conversationById(scope, interaction.originConversationId);
    if (!requester || !origin) return { delivered: false, error: "The original conversation no longer exists." };

    // A new turn in the asker's conversation, running as the asker.
    const askerAuth = turnAuth(
      { tenantId: scope.tenantId, botId: scope.botId, connectionId: origin.connectionId, conversationId: origin.id, participantId: requester.id, kind: origin.kind === "dm" ? "dm" : "group" },
      requester.externalId,
    );
    await ctx.to(channel, { adapterName: origin.platform, threadId: origin.adapterThreadId }).send(
      `[${first ? "Provider response" : "Additional provider note"} for pending request ${interaction.id}]\nOriginal request: ${interaction.summary}\nResponse from the team: ${input.answer}`,
      { auth: askerAuth, idempotencyKey: `answer:${interaction.id}:${ctx.callId}` },
    );
    return { delivered: true, to: requester.displayName ?? "the person who asked" };
  },
});
