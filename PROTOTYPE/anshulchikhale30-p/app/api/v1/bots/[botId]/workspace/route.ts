import { botRoute } from "../../../../../../src/platform/route.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request, context: { params: Promise<{ botId: string }> }) {
  return botRoute(context, async (ctx, scope) => {
    const { store, registry, ai, connections, scheduler, interactions, outbox, knowledge, voice } =
      ctx.services;
    const [
      settings,
      grants,
      aiConfig,
      connectionList,
      destinationList,
      scheduleList,
      interactionList,
      outboxList,
      knowledgeList,
      conversationList,
    ] = await Promise.all([
      store.getBotSettings(scope),
      store.getTenantGrants(scope.tenantId),
      ai.describe(scope),
      connections.list(scope),
      connections.listDestinations(scope),
      scheduler.list(scope),
      interactions.list(scope),
      outbox.list(scope),
      knowledge.list(scope),
      store.listConversations(scope),
    ]);
    return {
      settings,
      grants,
      ai: aiConfig,
      connections: connectionList,
      destinations: destinationList,
      schedules: scheduleList,
      interactions: interactionList,
      outbox: outboxList,
      knowledge: knowledgeList,
      conversations: conversationList,
      adapters: registry.list(),
      voice: voice.disclosure(),
    };
  })(request);
}
