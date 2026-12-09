import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { createTaskWorker } from "../src/tasks/worker.ts";

type Task = {
  id: string;
  conversation_id: string | null;
  handler: string;
  status: string;
  attempts: number;
  max_attempts: number;
  payload: unknown;
  checkpoint: unknown | null;
  result: unknown | null;
  failure: string | null;
  lease_id: string | null;
  lease_until: string | null;
};

function makeRepo(seed: Task[]) {
  const tasks = new Map(seed.map((t) => [t.id, structuredClone(t)]));
  let leaseSeq = 0;
  return {
    tasks,
    async claim(leaseSeconds: number) {
      const now = Date.now();
      for (const task of tasks.values()) {
        if ((task.status === "queued" || task.status === "retrying") && task.attempts < task.max_attempts) {
          task.status = "running";
          task.attempts += 1;
          task.lease_id = `lease-${++leaseSeq}`;
          task.lease_until = new Date(now + leaseSeconds * 1000).toISOString();
          return { ...structuredClone(task), lease_id: task.lease_id, lease_until: task.lease_until };
        }
      }
      return null;
    },
    async heartbeat(lease: { id: string; leaseId: string }, leaseSeconds: number) {
      const task = tasks.get(lease.id);
      assert.ok(task && task.lease_id === lease.leaseId && task.status === "running");
      task.lease_until = new Date(Date.now() + leaseSeconds * 1000).toISOString();
    },
    async checkpoint(lease: { id: string; leaseId: string }, value: unknown) {
      const task = tasks.get(lease.id);
      assert.ok(task && task.lease_id === lease.leaseId && task.status === "running");
      task.checkpoint = value;
    },
    async finish(lease: { id: string; leaseId: string }, outcome: any) {
      const task = tasks.get(lease.id);
      assert.ok(task && task.lease_id === lease.leaseId && task.status === "running");
      task.status = outcome.status;
      task.result = outcome.status === "succeeded" ? outcome.result : null;
      task.failure = outcome.status === "failed" ? outcome.reason : null;
      task.lease_id = null;
      task.lease_until = null;
    },
    async retry(lease: { id: string; leaseId: string }, _delaySeconds: number, reason: string) {
      const task = tasks.get(lease.id);
      assert.ok(task && task.lease_id === lease.leaseId && task.status === "running");
      task.failure = reason;
      task.status = task.attempts < task.max_attempts ? "retrying" : "failed";
      task.lease_id = null;
      task.lease_until = null;
    },
    async fenceExpired(id: string) {
      const task = tasks.get(id);
      assert.ok(task && task.status === "running");
      task.status = "waiting-for-external-event";
      task.failure = "Expired worker lease requires reconciliation";
      task.lease_id = null;
      task.lease_until = null;
    },
  };
}

const baseTask: Task = {
  id: "11111111-1111-1111-1111-111111111111",
  conversation_id: null,
  handler: "echo",
  status: "queued",
  attempts: 0,
  max_attempts: 3,
  payload: { hello: "world" },
  checkpoint: null,
  result: null,
  failure: null,
  lease_id: null,
  lease_until: null,
};

test("worker claims and completes a task", async () => {
  const repo = makeRepo([baseTask]);
  const worker = createTaskWorker(repo, {
    echo: async ({ task, checkpoint }) => {
      await checkpoint({ step: "started" });
      return { status: "succeeded", result: { ok: true, payload: task.payload } };
    },
  });
  const ran = await worker.runOnce();
  assert.equal(ran, true);
  const task = repo.tasks.get(baseTask.id)!;
  assert.equal(task.status, "succeeded");
  assert.deepEqual(task.checkpoint, { step: "started" });
  assert.deepEqual(task.result, { ok: true, payload: { hello: "world" } });
});

test("worker retries on handler failure and respects max attempts", async () => {
  const repo = makeRepo([{ ...baseTask, max_attempts: 2 }]);
  let calls = 0;
  const worker = createTaskWorker(repo, {
    echo: async () => {
      calls += 1;
      throw new Error("boom");
    },
  }, { retryDelaySeconds: 1 });
  await worker.runOnce();
  assert.equal(calls, 1);
  assert.equal(repo.tasks.get(baseTask.id)!.status, "retrying");
  await worker.runOnce();
  assert.equal(calls, 2);
  assert.equal(repo.tasks.get(baseTask.id)!.status, "failed");
  assert.equal(repo.tasks.get(baseTask.id)!.failure, "boom");
});

test("worker fences expired running task for reconciliation", async () => {
  const repo = makeRepo([{ ...baseTask, status: "running", attempts: 1, lease_id: "old", lease_until: new Date().toISOString() }]);
  const worker = createTaskWorker(repo, {});
  await worker.reconcileExpired([baseTask.id]);
  const task = repo.tasks.get(baseTask.id)!;
  assert.equal(task.status, "waiting-for-external-event");
  assert.equal(task.lease_id, null);
  assert.match(task.failure ?? "", /reconciliation/);
});

test("worker does not run when no task is available", async () => {
  const repo = makeRepo([]);
  const worker = createTaskWorker(repo, { echo: async () => ({ status: "succeeded", result: null }) });
  assert.equal(await worker.runOnce(), false);
});

test("cancelled tasks are not claimed", async () => {
  const repo = makeRepo([{ ...baseTask, status: "cancelled" }]);
  const worker = createTaskWorker(repo, { echo: async () => ({ status: "succeeded", result: null }) });
  assert.equal(await worker.runOnce(), false);
  assert.equal(repo.tasks.get(baseTask.id)!.status, "cancelled");
});

test("concurrent workers do not process the same task twice", async () => {
  const repo = makeRepo([baseTask]);
  let calls = 0;
  const worker = createTaskWorker(repo, {
    echo: async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { status: "succeeded", result: { calls } };
    },
  });
  const [a, b] = await Promise.all([worker.runOnce(), worker.runOnce()]);
  assert.equal(calls, 1);
  assert.equal([a, b].filter(Boolean).length, 1);
  assert.equal(repo.tasks.get(baseTask.id)!.status, "succeeded");
});
