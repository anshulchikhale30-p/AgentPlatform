import { z } from "zod";

export type ClaimedTask = {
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
  lease_id: string;
  lease_until: string;
};

export type TaskLease = { id: string; leaseId: string };

export type TaskRepositoryLike = {
  claim(leaseSeconds: number): Promise<ClaimedTask | null>;
  heartbeat(lease: TaskLease, leaseSeconds: number): Promise<void>;
  checkpoint(lease: TaskLease, value: unknown): Promise<void>;
  finish(
    lease: TaskLease,
    outcome:
      | { status: "succeeded"; result: unknown }
      | { status: "failed"; reason: string }
      | { status: "waiting-for-human" }
      | { status: "waiting-for-external-event" },
  ): Promise<void>;
  retry(lease: TaskLease, delaySeconds: number, reason: string): Promise<void>;
  fenceExpired(id: string): Promise<void>;
};

export type TaskHandlerContext = {
  task: ClaimedTask;
  checkpoint(value: unknown): Promise<void>;
  heartbeat(): Promise<void>;
  signal: AbortSignal;
};

export type TaskHandler = (ctx: TaskHandlerContext) => Promise<
  | { status: "succeeded"; result: unknown }
  | { status: "waiting-for-human" }
  | { status: "waiting-for-external-event" }
>;

const configSchema = z
  .object({
    leaseSeconds: z.number().int().min(1).max(3600).default(30),
    heartbeatSeconds: z.number().int().min(1).max(3600).default(10),
    retryDelaySeconds: z.number().int().min(1).max(3600).default(5),
  })
  .strict();

export type TaskWorkerConfig = z.input<typeof configSchema>;

export function createTaskWorker(
  repo: TaskRepositoryLike,
  handlers: Record<string, TaskHandler>,
  requestedConfig: TaskWorkerConfig = {},
) {
  const config = configSchema.parse(requestedConfig);
  const inFlight = new Set<string>();

  async function runClaimed(task: ClaimedTask): Promise<void> {
    const lease = { id: task.id, leaseId: task.lease_id };
    const handler = handlers[task.handler];
    if (!handler) {
      await repo.retry(lease, config.retryDelaySeconds, `No handler for ${task.handler}`);
      return;
    }

    const controller = new AbortController();
    const timer = setInterval(() => {
      void repo.heartbeat(lease, config.leaseSeconds).catch(() => {
        controller.abort();
      });
    }, config.heartbeatSeconds * 1000);

    try {
      const outcome = await handler({
        task,
        signal: controller.signal,
        checkpoint: (value) => repo.checkpoint(lease, value),
        heartbeat: () => repo.heartbeat(lease, config.leaseSeconds),
      });
      await repo.finish(lease, outcome);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      try {
        await repo.retry(lease, config.retryDelaySeconds, reason);
      } catch {
        // Lease may have been fenced/cancelled by another process.
      }
    } finally {
      clearInterval(timer);
    }
  }

  return {
    async runOnce(): Promise<boolean> {
      const task = await repo.claim(config.leaseSeconds);
      if (!task) return false;
      if (inFlight.has(task.id)) return false;
      inFlight.add(task.id);
      try {
        await runClaimed(task);
      } finally {
        inFlight.delete(task.id);
      }
      return true;
    },

    async reconcileExpired(taskIds: string[]): Promise<void> {
      for (const id of taskIds) {
        await repo.fenceExpired(id);
      }
    },
  };
}
