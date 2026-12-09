import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { historyService } from "../src/platform/history.ts";
import { memoryStore } from "../src/platform/memory.ts";
import type { BotScope } from "../src/platform/types.ts";

const scopeA: BotScope = { tenantId: "11111111-1111-1111-1111-111111111111", botId: "22222222-2222-2222-2222-222222222222" };
const scopeB: BotScope = { tenantId: "11111111-1111-1111-1111-111111111111", botId: "33333333-3333-3333-3333-333333333333" };

async function seed() {
  const store = memoryStore();
  const conn = await store.createConnection({ scope: scopeA, id: "aaaaaaaa-0000-4000-8000-000000000001", adapter: "web", externalIdentity: "web:x", capabilities: { directMessages:true, groupMessages:false, mentions:false, replies:false, threads:false, fullMessageSubscription:false, edits:false, reactions:false, attachments:false, outboundInitiation:false, deliveryReceipts:false, dynamicCredentials:true }, status: "active" });
  const dest = await store.createDestination({ scope: scopeA, id: "bbbbbbbb-0000-4000-8000-000000000001", connectionId: conn.id, externalKey: "thread-1", provider: false, active: true });
  const conv = await store.createConversation({ scope: scopeA, id: "cccccccc-0000-4000-8000-000000000001", destinationId: dest.id, externalThread: "thread-1" });
  await store.appendMessage({ scope: scopeA, conversationId: conv.id, id: "10000000-0000-4000-8000-000000000001", sourceEvent: "evt-1", direction: "incoming", body: "hello from user", senderId: "u1", eventTime: new Date("2026-01-01T00:00:00Z") });
  await store.appendMessage({ scope: scopeA, conversationId: conv.id, id: "20000000-0000-4000-8000-000000000002", sourceEvent: "evt-2", direction: "agent", body: "hello back", eventTime: new Date("2026-01-01T00:00:01Z") });
  await store.appendMessage({ scope: scopeA, conversationId: conv.id, id: "30000000-0000-4000-8000-000000000003", sourceEvent: "evt-3", direction: "incoming", body: "need the exact decision", senderId: "u1", eventTime: new Date("2026-01-01T00:00:02Z") });
  return { store, conv };
}

test("history search returns exact matches with opaque reply refs and pagination", async () => {
  const { store, conv } = await seed();
  const history = historyService(store);
  const page1 = await history.search(scopeA, { conversationId: conv.id, query: "hello", limit: 1, offset: 0 });
  assert.equal(page1.results.length, 1);
  assert.equal(page1.results[0].body, "hello from user");
  assert.match(page1.results[0].replyRef, /^rr1_/);
  assert.equal(page1.results[0].messageId, "10000000-0000-4000-8000-000000000001");

  const page2 = await history.search(scopeA, { conversationId: conv.id, query: "hello", limit: 1, offset: 1 });
  assert.equal(page2.results.length, 1);
  assert.equal(page2.results[0].body, "hello back");

  const fetched = await history.getMessage(scopeA, conv.id, page1.results[0].replyRef);
  assert.equal(fetched.messageId, page1.results[0].messageId);
  assert.equal(fetched.body, "hello from user");
});

test("history page returns persisted messages in order and respects before/limit", async () => {
  const { store, conv } = await seed();
  const history = historyService(store);
  const first = await history.page(scopeA, { conversationId: conv.id, limit: 2 });
  assert.deepEqual(first.map((m) => m.body), ["hello back", "need the exact decision"]);
  const older = await history.page(scopeA, { conversationId: conv.id, before: new Date("2026-01-01T00:00:01Z"), limit: 10 });
  assert.deepEqual(older.map((m) => m.body), ["hello from user"]);
});

test("conversation history is isolated by bot scope", async () => {
  const { store, conv } = await seed();
  const history = historyService(store);
  await assert.rejects(() => history.search(scopeB, { conversationId: conv.id, query: "hello", limit: 10, offset: 0 }));
  await assert.rejects(() => history.getMessage(scopeB, conv.id, "10000000-0000-4000-8000-000000000001"));
});

test("reply ref cannot be used across conversations", async () => {
  const { store, conv } = await seed();
  const conn = await store.createConnection({ scope: scopeA, id: "aaaaaaaa-0000-4000-8000-000000000002", adapter: "web", externalIdentity: "web:y", capabilities: { directMessages:true, groupMessages:false, mentions:false, replies:false, threads:false, fullMessageSubscription:false, edits:false, reactions:false, attachments:false, outboundInitiation:false, deliveryReceipts:false, dynamicCredentials:true }, status: "active" });
  const dest = await store.createDestination({ scope: scopeA, id: "bbbbbbbb-0000-4000-8000-000000000002", connectionId: conn.id, externalKey: "thread-2", provider: false, active: true });
  const conv2 = await store.createConversation({ scope: scopeA, id: "cccccccc-0000-4000-8000-000000000002", destinationId: dest.id, externalThread: "thread-2" });
  await store.appendMessage({ scope: scopeA, conversationId: conv2.id, id: "40000000-0000-4000-8000-000000000004", sourceEvent: "evt-4", direction: "incoming", body: "other convo", eventTime: new Date("2026-01-01T00:00:03Z") });
  const history = historyService(store);
  const r = await history.search(scopeA, { conversationId: conv2.id, query: "other", limit: 10, offset: 0 });
  await assert.rejects(() => history.getMessage(scopeA, conv.id, r.results[0].replyRef));
});

test("message deduplication keeps canonical record for same source event", async () => {
  const { store, conv } = await seed();
  const dup = await store.appendMessage({ scope: scopeA, conversationId: conv.id, id: "50000000-0000-4000-8000-000000000005", sourceEvent: "evt-1", direction: "incoming", body: "hello from user", senderId: "u1", eventTime: new Date("2026-01-01T00:00:00Z") });
  assert.equal(dup.id, "10000000-0000-4000-8000-000000000001");
  const history = historyService(store);
  const page = await history.page(scopeA, { conversationId: conv.id, limit: 10 });
  assert.equal(page.filter((m) => m.body === "hello from user").length, 1);
});
