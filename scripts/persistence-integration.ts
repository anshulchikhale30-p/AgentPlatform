import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { botVault } from "../src/secrets/vault.ts";
import { taskRepository } from "../src/tasks/repository.ts";
import { sql } from "drizzle-orm";
import { openDatabase } from "../src/db/client.ts";
import { migrate } from "../src/db/migrate.ts";
import { conversationRepository } from "../src/db/conversation-repository.ts";
import { bots, connections, destinations, tenants } from "../src/db/schema.ts";

const url = process.env.DATABASE_URL;
assert(url, "DATABASE_URL is required for real PostgreSQL integration");
assert.equal(process.env.AGENT_DISPOSABLE_DATABASE, "true");
const localUrl = new URL(url);
assert(localUrl.hostname === "agent-db-rw" || localUrl.hostname.startsWith("agent-db-rw."));
localUrl.hostname = "127.0.0.1";
localUrl.port = "15432";
const connection = openDatabase(localUrl.toString());
const db = connection.db;
try {
  await Promise.all([migrate(db), migrate(db)]);
  const a = { tenantId: randomUUID(), botId: randomUUID() };
  const b = { tenantId: randomUUID(), botId: a.botId };
  const c = { tenantId: a.tenantId, botId: randomUUID() };
  await db.insert(tenants).values([
    { id: a.tenantId, name: "CI tenant A" },
    { id: b.tenantId, name: "CI tenant B" },
  ]);
  await db
    .insert(bots)
    .values([a, b, c].map(({ tenantId, botId }) => ({ tenantId, id: botId, name: "CI bot" })));
  const connectionId = randomUUID();
  const providerId = randomUUID();
  const customerId = randomUUID();
  for (const scope of [a, b, c]) {
    await db.insert(connections).values({
      ...scope,
      id: connectionId,
      name: "CI connection",
      adapter: "ci-only",
      externalIdentity: "same-external-id",
      active: true,
    });
    await db.insert(destinations).values([
      {
        ...scope,
        id: providerId,
        connectionId,
        externalKey: "provider",
        provider: true,
        active: true,
      },
      { ...scope, id: customerId, connectionId, externalKey: "customer", active: true },
    ]);
  }
  const repo = conversationRepository(db, a);
  const other = conversationRepository(db, b);
  const sibling = conversationRepository(db, c);
  const [first, duplicate] = await Promise.all([
    repo.resolve(providerId, "thread"),
    repo.resolve(providerId, "thread"),
  ]);
  assert.equal(first, duplicate);
  const customer = await repo.resolve(customerId, "thread");
  const foreign = await other.resolve(providerId, "thread");
  const siblingConversation = await sibling.resolve(providerId, "thread");
  assert.notEqual(first, customer);
  assert.notEqual(first, foreign);
  assert.notEqual(first, siblingConversation);

  const input = {
    sourceEvent: "message-1",
    direction: "incoming" as const,
    body: "Unique lighthouse policy",
    senderId: "private-platform-account",
    eventTime: new Date("2024-01-01T00:00:00Z"),
  };
  const writes = await Promise.all([repo.append(first, input), repo.append(first, input)]);
  assert.equal(writes.filter((w) => !w.duplicate).length, 1);
  assert.equal(writes[0].message.id, writes[1].message.id);
  await assert.rejects(repo.append(first, { ...input, body: "conflicting" }));
  const own = await repo.append(customer, { ...input, body: "private lighthouse" });
  await other.append(foreign, input);
  await sibling.append(siblingConversation, input);
  assert.equal((await repo.history(first, 10)).length, 1);
  assert.equal((await repo.search(first, "lighthouse", 10)).length, 1);
  assert.equal((await repo.search(first, "nonexistent", 10)).length, 0);
  assert(!JSON.stringify(await repo.history(first, 10)).includes(input.senderId));
  await assert.rejects(repo.history(foreign, 10));
  await assert.rejects(repo.search(siblingConversation, "lighthouse", 10));
  await assert.rejects(repo.append(foreign, input));
  await assert.rejects(repo.retainKnowledge(customer, own.message.id, "private"));
  await assert.rejects(repo.retainKnowledge(first, own.message.id, "incorrect source"));
  await repo.retainKnowledge(first, writes[0].message.id, "General lighthouse policy");
  assert.equal((await repo.sharedKnowledge()).length, 1);
  assert.equal((await other.sharedKnowledge()).length, 0);
  assert.equal((await sibling.sharedKnowledge()).length, 0);
  const key = randomBytes(32).toString("base64");
  const vault = botVault(db, a, key);
  const foreignVault = botVault(db, b, key);
  const origin = "https://service.example.invalid";
  const token = randomUUID();
  await vault.save("TOKEN", token, origin, { kind: "provider", destinations: [providerId] });
  assert.equal(await vault.resolveForRequest(first, "TOKEN", origin), token);
  await assert.rejects(vault.resolveForRequest(customer, "TOKEN", origin));
  await assert.rejects(vault.resolveForRequest(first, "TOKEN", "https://other.example.invalid"));
  await assert.rejects(foreignVault.resolveForRequest(foreign, "TOKEN", origin));
  await assert.rejects(vault.resolveForRequest(siblingConversation, "TOKEN", origin));
  assert(!JSON.stringify(await vault.list()).includes(token));
  const stored = await db.execute<{ ciphertext: string }>(
    sql`SELECT ciphertext FROM ap_bot_secrets WHERE tenant_id = ${a.tenantId}`,
  );
  assert.equal(stored.length, 1);
  assert(!stored[0].ciphertext.includes(token));
  await assert.rejects(
    vault.save("TOKEN", "replacement", origin, { kind: "provider", destinations: [customerId] }),
  );
  assert.equal(await vault.resolveForRequest(first, "TOKEN", origin), token);
  await vault.save("TOKEN", "rotated", origin, { kind: "all" });
  assert.equal(await vault.resolveForRequest(customer, "TOKEN", origin), "rotated");
  await db.execute(sql`
    UPDATE ap_destinations SET active = false
    WHERE tenant_id = ${a.tenantId} AND bot_id = ${a.botId} AND id = ${customerId}
  `);
  await assert.rejects(vault.resolveForRequest(customer, "TOKEN", origin));
  await vault.remove("TOKEN");
  await assert.rejects(vault.resolveForRequest(first, "TOKEN", origin));
  console.log("Encrypted bot vault, rotation, revocation and destination checks passed");

  const tasks = taskRepository(db, a);
  const otherTasks = taskRepository(db, b);
  const task = {
    idempotencyKey: "event-1",
    handler: "ci-only",
    payload: { test: "durable" },
    conversationId: first,
    maxAttempts: 3,
  };
  const accepted = await Promise.all([tasks.enqueue(task), tasks.enqueue(task)]);
  assert.equal(accepted[0].id, accepted[1].id);
  assert.equal(accepted.filter((item) => !item.duplicate).length, 1);
  await assert.rejects(tasks.enqueue({ ...task, payload: { different: true } }));
  await assert.rejects(otherTasks.inspect(accepted[0].id));
  await assert.rejects(
    tasks.enqueue({ ...task, idempotencyKey: "wrong", conversationId: foreign }),
  );
  const claims = await Promise.all([tasks.claim(30), tasks.claim(30)]);
  const claimed = claims.find((item) => item !== null);
  assert(claimed);
  assert.equal(claims.filter((item) => item !== null).length, 1);
  const lease = { id: claimed.id, leaseId: claimed.lease_id };
  await tasks.heartbeat(lease, 30);
  await tasks.checkpoint(lease, { position: 1 });
  await db.execute(sql`
    UPDATE ap_tasks SET lease_until = clock_timestamp() - interval '1 second'
    WHERE tenant_id = ${a.tenantId} AND bot_id = ${a.botId} AND id = ${claimed.id}
  `);
  await assert.rejects(tasks.finish(lease, { status: "succeeded", result: null }));
  assert.equal(await tasks.claim(30), null);
  await tasks.fenceExpired(claimed.id);
  assert.equal((await tasks.inspect(claimed.id)).status, "waiting-for-external-event");
  await tasks.resume(claimed.id);
  const resumed = await tasks.claim(30);
  assert(resumed);
  assert.notEqual(resumed.lease_id, lease.leaseId);
  assert.deepEqual(resumed.checkpoint, { position: 1 });
  await assert.rejects(tasks.checkpoint(lease, { position: 2 }));
  await tasks.cancel(resumed.id);
  await assert.rejects(
    tasks.finish(
      { id: resumed.id, leaseId: resumed.lease_id },
      { status: "succeeded", result: null },
    ),
  );
  assert.equal((await tasks.inspect(resumed.id)).status, "cancelled");
  const second = await tasks.enqueue({ ...task, idempotencyKey: "event-2", maxAttempts: 1 });
  const retryClaim = await tasks.claim(30);
  assert(retryClaim);
  assert.equal(retryClaim.id, second.id);
  await tasks.retry({ id: retryClaim.id, leaseId: retryClaim.lease_id }, 1, "CI failure");
  assert.equal((await tasks.inspect(second.id)).status, "failed");
  const third = await tasks.enqueue({ ...task, idempotencyKey: "event-3" });
  const finalClaim = await tasks.claim(30);
  assert(finalClaim);
  assert.equal(finalClaim.id, third.id);
  await tasks.finish(
    { id: finalClaim.id, leaseId: finalClaim.lease_id },
    { status: "succeeded", result: { verified: true } },
  );
  assert.deepEqual((await tasks.inspect(third.id)).result, { verified: true });
  console.log("Durable task idempotency, lease fencing, cancellation and recovery checks passed");
  console.log(
    "PostgreSQL migrations, isolation, deduplication, history and knowledge checks passed",
  );
} finally {
  await connection.close();
}
