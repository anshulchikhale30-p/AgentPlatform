import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import {
  adapterCatalog,
  credentialRecordSchema,
  credentialFields,
} from "../src/management/adapters.ts";
import {
  connectionCreateInput,
  connectionUpdateInput,
  destinationLinkInput,
} from "../src/management/connections.ts";

const scope = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  botId: "22222222-2222-4222-8222-222222222222",
};
const connectionId = "33333333-3333-4333-8333-333333333333";

test("registered adapters advertise only their declared credential fields", () => {
  assert.deepEqual(
    adapterCatalog().map((adapter) => [adapter.id, adapter.credentialFields]),
    [
      ["web", []],
      ["discord", ["botToken", "publicKey"]],
      ["whatsapp", ["accessToken", "appSecret", "phoneNumberId", "verifyToken"]],
    ],
  );
  assert.equal(credentialFields("discord").length, 2);
});

test("credential objects must match the selected adapter exactly", () => {
  assert.equal(
    credentialRecordSchema("discord").safeParse({
      botToken: "token",
      publicKey: "key",
    }).success,
    true,
  );
  assert.equal(credentialRecordSchema("discord").safeParse({ botToken: "token" }).success, false);
  assert.equal(
    credentialRecordSchema("discord").safeParse({
      botToken: "token",
      publicKey: "key",
      extra: "value",
    }).success,
    false,
  );
  assert.equal(credentialRecordSchema("web").safeParse({}).success, true);
});

test("connection creation validates adapter, identity and credentials", () => {
  assert.equal(
    connectionCreateInput.safeParse({
      ...scope,
      adapter: "discord",
      name: "Support bot",
      externalIdentity: "discord:example",
      credentials: { botToken: "token", publicKey: "key" },
    }).success,
    true,
  );
  assert.equal(
    connectionCreateInput.safeParse({
      ...scope,
      adapter: "unknown",
      name: "Support bot",
      externalIdentity: "discord:example",
    }).success,
    false,
  );
  assert.equal(
    connectionCreateInput.safeParse({
      ...scope,
      adapter: "discord",
      name: "Support bot",
      externalIdentity: "",
    }).success,
    false,
  );
});

test("connection updates require at least one mutable field", () => {
  assert.equal(connectionUpdateInput.safeParse({ ...scope, connectionId }).success, false);
  assert.equal(
    connectionUpdateInput.safeParse({
      ...scope,
      connectionId,
      externalIdentity: "discord:replacement",
    }).success,
    true,
  );
});

test("destination links require a connection, key and provider flag", () => {
  assert.equal(
    destinationLinkInput.safeParse({
      ...scope,
      connectionId,
      externalKey: "channel-1",
      provider: true,
    }).success,
    true,
  );
  assert.equal(
    destinationLinkInput.safeParse({
      ...scope,
      connectionId,
      externalKey: "",
      provider: true,
    }).success,
    false,
  );
});
