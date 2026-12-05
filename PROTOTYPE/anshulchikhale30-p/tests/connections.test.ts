import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { adapterRegistry } from "../src/platform/adapters.ts";
import { connectionService } from "../src/platform/connections.ts";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../src/platform/errors.ts";
import { memoryStore } from "../src/platform/memory.ts";
import type { BotScope } from "../src/platform/types.ts";

const scope: BotScope = {
  tenantId: "11111111-1111-1111-1111-111111111111",
  botId: "22222222-2222-2222-2222-222222222222",
};

function setup() {
  const store = memoryStore();
  let counter = 0;
  const service = connectionService(store, adapterRegistry(), () => `id-${++counter}`);
  return { store, service };
}

async function activeConnection(
  service: ReturnType<typeof connectionService>,
  overrides: Partial<Parameters<ReturnType<typeof connectionService>["add"]>[0]> = {},
) {
  const connection = await service.add({
    scope,
    adapter: "web",
    externalIdentity: "web-identity",
    ...overrides,
  });
  return service.verify(scope, connection.id);
}

test("add rejects an unregistered adapter", async () => {
  const { service } = setup();
  await assert.rejects(
    service.add({ scope, adapter: "not-installed", externalIdentity: "x" }),
    (error) => error instanceof ValidationError,
  );
});

test("adapters that need credentials require a bot-scoped credential name", async () => {
  const { service } = setup();
  await assert.rejects(
    service.add({ scope, adapter: "discord", externalIdentity: "app-123" }),
    (error) => error instanceof ValidationError,
  );
  await assert.rejects(
    service.add({
      scope,
      adapter: "whatsapp",
      externalIdentity: "phone-123",
      credentialName: "  ",
    }),
    (error) => error instanceof ValidationError,
  );
});

test("built-in web needs no external credential and starts pending", async () => {
  const { service } = setup();
  const connection = await service.add({ scope, adapter: "web", externalIdentity: "browser" });
  assert.equal(connection.adapter, "web");
  assert.equal(connection.status, "pending");
  assert.equal(connection.credentialName, null);
  assert.equal(connection.capabilities.dynamicCredentials, true);
});

test("requested capabilities can only narrow adapter capabilities, never widen", async () => {
  const { service } = setup();
  await assert.rejects(
    service.add({
      scope,
      adapter: "web",
      externalIdentity: "x",
      capabilities: { outboundInitiation: true, fullMessageSubscription: true },
    }),
    (error) => error instanceof ValidationError,
  );
  const connection = await service.add({
    scope,
    adapter: "web",
    externalIdentity: "x",
    capabilities: { outboundInitiation: false },
  });
  assert.equal(connection.capabilities.outboundInitiation, false);
});

test("destinations can only be linked on an active connection", async () => {
  const { service } = setup();
  const connection = await service.add({ scope, adapter: "web", externalIdentity: "x" });
  await assert.rejects(
    service.linkDestination(scope, { connectionId: connection.id, externalKey: "thread" }),
    (error) => error instanceof ForbiddenError,
  );
  await service.verify(scope, connection.id);
  const destination = await service.linkDestination(scope, {
    connectionId: connection.id,
    externalKey: "thread",
  });
  assert.equal(destination.active, true);
  assert.equal(destination.connectionId, connection.id);
});

test("duplicate active destination link is a conflict", async () => {
  const { service } = setup();
  const connection = await activeConnection(service);
  await service.linkDestination(scope, { connectionId: connection.id, externalKey: "thread" });
  await assert.rejects(
    service.linkDestination(scope, { connectionId: connection.id, externalKey: "thread" }),
    (error) => error instanceof ConflictError,
  );
});

test("unlink is a soft deactivation that preserves the row and its conversation history", async () => {
  const { store, service } = setup();
  const connection = await activeConnection(service);
  const destination = await service.linkDestination(scope, {
    connectionId: connection.id,
    externalKey: "thread",
  });
  const conversation = await store.createConversation({
    scope,
    id: "conv",
    destinationId: destination.id,
    externalThread: "thread",
  });
  await store.appendMessage({
    scope,
    conversationId: conversation.id,
    id: "msg",
    sourceEvent: "e",
    direction: "incoming",
    body: "hi",
    eventTime: new Date(),
  });

  const unlinked = await service.unlinkDestination(scope, destination.id);
  assert.equal(unlinked.active, false);
  // Still readable, history still attached.
  assert.ok(await store.getDestination(scope, destination.id));
  assert.equal((await store.listMessages(scope, conversation.id, {})).length, 1);
  assert.equal(
    (await store.findConversation(scope, destination.id, "thread"))?.id,
    conversation.id,
  );
  // Idempotent unlink.
  await service.unlinkDestination(scope, destination.id);
});

test("relinking restores the same destination row and reactivates it", async () => {
  const { store, service } = setup();
  const connection = await activeConnection(service);
  const destination = await service.linkDestination(scope, {
    connectionId: connection.id,
    externalKey: "thread",
    provider: true,
  });
  await store.createConversation({
    scope,
    id: "conv",
    destinationId: destination.id,
    externalThread: "thread",
  });
  await service.unlinkDestination(scope, destination.id);

  const relinked = await service.linkDestination(scope, {
    connectionId: connection.id,
    externalKey: "thread",
  });
  assert.equal(relinked.id, destination.id);
  assert.equal(relinked.active, true);
  assert.equal(relinked.provider, true);
  assert.ok(await store.findConversation(scope, destination.id, "thread"));
});

test("unknown destination operations raise NotFound", async () => {
  const { service } = setup();
  await assert.rejects(
    service.unlinkDestination(scope, "missing"),
    (error) => error instanceof NotFoundError,
  );
});

test("rotate keeps the connection working and never clears credentials silently", async () => {
  const { store, service } = setup();
  const connection = await service.add({
    scope,
    adapter: "discord",
    externalIdentity: "app",
    credentialName: "discord_token",
  });
  await service.verify(scope, connection.id);

  const rotated = await service.rotateCredential(scope, connection.id, "discord_token_v2");
  assert.equal(rotated.credentialName, "discord_token_v2");
  assert.equal(rotated.status, "pending");
  assert.equal(
    (await store.getConnection(scope, connection.id))?.credentialName,
    "discord_token_v2",
  );
  await assert.rejects(
    service.rotateCredential(scope, connection.id, ""),
    (error) => error instanceof ValidationError,
  );
});

test("revoked connections cannot be reactivated, rotated or given new destinations; history is retained", async () => {
  const { store, service } = setup();
  const connection = await activeConnection(service);
  const destination = await service.linkDestination(scope, {
    connectionId: connection.id,
    externalKey: "thread",
  });
  const conversation = await store.createConversation({
    scope,
    id: "conv",
    destinationId: destination.id,
    externalThread: "thread",
  });
  await store.appendMessage({
    scope,
    conversationId: conversation.id,
    id: "msg",
    sourceEvent: "e",
    direction: "incoming",
    body: "hi",
    eventTime: new Date(),
  });

  await service.revoke(scope, connection.id);

  const revoked = await store.getConnection(scope, connection.id);
  assert.equal(revoked?.status, "revoked");
  assert.ok(revoked?.revokedAt);
  // Destinations deactivated, not deleted; conversation history retained.
  assert.equal(
    (await store.listDestinations(scope, connection.id)).every((d) => !d.active),
    true,
  );
  assert.equal((await store.listMessages(scope, conversation.id, {})).length, 1);
  await assert.rejects(
    service.verify(scope, connection.id),
    (error) => error instanceof ConflictError,
  );
  await assert.rejects(
    service.rotateCredential(scope, connection.id, "x"),
    (error) => error instanceof ConflictError,
  );
  await assert.rejects(
    service.linkDestination(scope, { connectionId: connection.id, externalKey: "new" }),
    (error) => error instanceof ForbiddenError,
  );
  // Revoking an already revoked connection is a no-op.
  await service.revoke(scope, connection.id);
});

test("replace marks the previous connection replaced and moves it to a fresh pending connection", async () => {
  const { store, service } = setup();
  const previous = await activeConnection(service, { externalIdentity: "old-identity" });
  const destination = await service.linkDestination(scope, {
    connectionId: previous.id,
    externalKey: "thread",
  });

  const { previous: replaced, replacement } = await service.replace(scope, previous.id, {
    scope,
    adapter: "web",
    externalIdentity: "new-identity",
  });

  assert.equal(replaced.status, "replaced");
  assert.equal(replaced.replacedBy, replacement.id);
  assert.notEqual(replacement.id, previous.id);
  assert.equal(replacement.status, "pending");
  assert.equal((await store.getDestination(scope, destination.id))?.active, false);
  await assert.rejects(
    service.replace(scope, previous.id, { scope, adapter: "web", externalIdentity: "again" }),
    (error) => error instanceof ConflictError,
  );
  // Old identity is no longer active for this bot.
  assert.equal(
    (await store.listActiveConnectionsByAdapterIdentity("web", "old-identity")).length,
    0,
  );
});
