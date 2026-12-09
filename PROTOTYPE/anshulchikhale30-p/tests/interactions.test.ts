import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { interactionService } from "../src/platform/interactions.ts";
import { memoryStore } from "../src/platform/memory.ts";
import type { BotScope } from "../src/platform/types.ts";

const scope: BotScope = { tenantId: "11111111-1111-1111-1111-111111111111", botId: "22222222-2222-2222-2222-222222222222" };

async function seed() {
  const store = memoryStore();
  const conn = await store.createConnection({ scope, id: "aaaaaaaa-0000-4000-8000-000000000001", adapter: "discord", externalIdentity: "discord:app", capabilities: { directMessages:true, groupMessages:true, mentions:true, replies:true, threads:true, fullMessageSubscription:true, edits:false, reactions:false, attachments:true, outboundInitiation:true, deliveryReceipts:false, dynamicCredentials:false }, status: "active" });
  const dest = await store.createDestination({ scope, id: "bbbbbbbb-0000-4000-8000-000000000001", connectionId: conn.id, externalKey: "channel-1", provider: true, active: true });
  const originConv = await store.createConversation({ scope, id: "cccccccc-0000-4000-8000-000000000001", destinationId: dest.id, externalThread: "thread-origin" });
  const originMsg = await store.appendMessage({ scope, conversationId: originConv.id, id: "10000000-0000-4000-8000-000000000001", sourceEvent: "evt-1", direction: "incoming", body: "I need help", senderId: "u1", eventTime: new Date("2026-01-01T00:00:00Z") });
  const respConv = await store.createConversation({ scope, id: "cccccccc-0000-4000-8000-000000000002", destinationId: dest.id, externalThread: "thread-resp" });
  const respMsg = await store.appendMessage({ scope, conversationId: respConv.id, id: "10000000-0000-4000-8000-000000000002", sourceEvent: "evt-2", direction: "incoming", body: "provider response", senderId: "provider", eventTime: new Date("2026-01-01T00:01:00Z") });
  let id = 0;
  const svc = interactionService(store, async () => [{ connection: conn, destination: dest }], () => `i-${++id}`);
  return { store, conn, dest, originConv, originMsg, respConv, respMsg, svc };
}

test("interaction routes, waits, correlates response, and resumes", async () => {
  const { svc, conn, dest, originConv, originMsg, respConv, respMsg } = await seed();
  const opened = await svc.open(scope, { originConversationId: originConv.id, originMessageId: originMsg.id, category: "support", summary: "Need provider help" });
  assert.equal(opened.status, "open");

  const routed = await svc.route(scope, opened.id, { connectionId: conn.id, destinationId: dest.id, idempotencyKey: "k1" }, async () => {});
  assert.equal(routed.status, "waiting-for-response");
  assert.equal(routed.dispatchStatus, "pending");

  await svc.markDispatch(scope, opened.id, "accepted");
  const accepted = await svc.get(scope, opened.id);
  assert.equal(accepted.dispatchStatus, "accepted");

  const responded = await svc.respond(scope, opened.id, { responseConversationId: respConv.id, responseMessageId: respMsg.id });
  assert.equal(responded.interaction.status, "response-received");
  assert.equal(responded.response.body, "provider response");

  const resumed = await svc.resume(scope, opened.id);
  assert.equal(resumed.status, "resumed");
});

test("handoff fails gracefully when no provider route is available", async () => {
  const store = memoryStore();
  const conn = await store.createConnection({ scope, id: "aaaaaaaa-0000-4000-8000-000000000011", adapter: "web", externalIdentity: "web:x", capabilities: { directMessages:true, groupMessages:false, mentions:false, replies:false, threads:false, fullMessageSubscription:false, edits:false, reactions:false, attachments:false, outboundInitiation:false, deliveryReceipts:false, dynamicCredentials:true }, status: "active" });
  const dest = await store.createDestination({ scope, id: "bbbbbbbb-0000-4000-8000-000000000011", connectionId: conn.id, externalKey: "thread-1", provider: false, active: true });
  const conv = await store.createConversation({ scope, id: "cccccccc-0000-4000-8000-000000000011", destinationId: dest.id, externalThread: "thread-1" });
  const msg = await store.appendMessage({ scope, conversationId: conv.id, id: "10000000-0000-4000-8000-000000000011", sourceEvent: "evt-1", direction: "incoming", body: "hi", eventTime: new Date() });
  let id = 0;
  const svc = interactionService(store, async () => [], () => `i-${++id}`);
  const opened = await svc.open(scope, { originConversationId: conv.id, originMessageId: msg.id, category: "q", summary: "s" });
  await assert.rejects(() => svc.route(scope, opened.id, { connectionId: conn.id, destinationId: dest.id, idempotencyKey: "k" }, async () => {}));
});

test("revoked/inactive route is rejected at routing time", async () => {
  const store = memoryStore();
  const conn = await store.createConnection({ scope, id: "aaaaaaaa-0000-4000-8000-000000000021", adapter: "discord", externalIdentity: "discord:app2", capabilities: { directMessages:true, groupMessages:true, mentions:true, replies:true, threads:true, fullMessageSubscription:true, edits:false, reactions:false, attachments:true, outboundInitiation:true, deliveryReceipts:false, dynamicCredentials:false }, status: "active" });
  const dest = await store.createDestination({ scope, id: "bbbbbbbb-0000-4000-8000-000000000021", connectionId: conn.id, externalKey: "channel-2", provider: true, active: true });
  const conv = await store.createConversation({ scope, id: "cccccccc-0000-4000-8000-000000000021", destinationId: dest.id, externalThread: "thread-origin2" });
  const msg = await store.appendMessage({ scope, conversationId: conv.id, id: "10000000-0000-4000-8000-000000000021", sourceEvent: "evt-1", direction: "incoming", body: "I need help", senderId: "u1", eventTime: new Date("2026-01-01T00:00:00Z") });
  let id = 0;
  let active = true;
  const svc = interactionService(store, async () => active ? [{ connection: conn, destination: dest }] : [], () => `i-${++id}`);
  const opened = await svc.open(scope, { originConversationId: conv.id, originMessageId: msg.id, category: "q", summary: "s" });
  active = false;
  await assert.rejects(() => svc.route(scope, opened.id, { connectionId: conn.id, destinationId: dest.id, idempotencyKey: "k" }, async () => {}));
});
