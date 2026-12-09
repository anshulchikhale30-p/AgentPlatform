import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import type { BotScope } from "../db/conversation-repository.ts";

const scopeSchema = z.object({ tenantId: z.uuid(), botId: z.uuid() }).strict();
const taskInput = z
  .object({
    idempotencyKey: z.string().min(1).max(512),
    handler: z.string().min(1).max(128),
    payload: z.json(),
    conversationId: z.uuid().nullable(),
    maxAttempts: z.number().int().min(1).max(20),
  })
  .strict();
const duration = z.number().int().min(1).max(3600);
const leaseSchema = z.object({ id: z.uuid(), leaseId: z.uuid() }).strict();
const outcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("succeeded"), result: z.json() }).strict(),
  z.object({ status: z.literal("failed"), reason: z.string().min(1).max(2000) }).strict(),
  z.object({ status: z.literal("waiting-for-human") }).strict(),
  z.object({ status: z.literal("waiting-for-external-event") }).strict(),
]);
type Lease = z.input<typeof leaseSchema>;
type Task = {
  id: string;
  conversation_id: string | null;
  handler: string;
  status: string;
  attempts: number;
  max_attempts: number;
  payload: z.infer<ReturnType<typeof z.json>>;
  checkpoint: z.infer<ReturnType<typeof z.json>> | null;
  result: z.infer<ReturnType<typeof z.json>> | null;
  failure: string | null;
};
type ClaimedTask = Task & { lease_id: string; lease_until: string };

// Only authorized backend services can construct a scoped repository.
// Never store credentials, account metadata or unapproved transcript copies in task payloads.
export function taskRepository(db: Database, requestedScope: BotScope) {
  const { tenantId, botId } = scopeSchema.parse(requestedScope);
  const owner = sql`tenant_id = ${tenantId} AND bot_id = ${botId}`;
  const projection = sql`id, conversation_id, handler, status, attempts, max_attempts,
    payload, checkpoint, result, failure`;
  const fenced = (requested: Lease) => {
    const lease = leaseSchema.parse(requested);
    return sql`${owner} AND id = ${lease.id} AND lease_id = ${lease.leaseId}
      AND status = 'running' AND lease_until > clock_timestamp()`;
  };
  function requireUpdated(rows: { id: string }[]) {
    if (rows.length !== 1) throw new Error("Task transition rejected");
  }
  return {
    async enqueue(requested: z.input<typeof taskInput>) {
      const input = taskInput.parse(requested);
      const payload = JSON.stringify(input.payload);
      const [created] = await db.execute<{ id: string }>(sql`
        INSERT INTO ap_tasks (tenant_id, bot_id, id, conversation_id, idempotency_key,
          handler, payload, max_attempts)
        VALUES (${tenantId}, ${botId}, ${randomUUID()}, ${input.conversationId},
          ${input.idempotencyKey}, ${input.handler}, ${payload}::jsonb, ${input.maxAttempts})
        ON CONFLICT (tenant_id, bot_id, idempotency_key) DO NOTHING
        RETURNING id
      `);
      if (created) return { id: created.id, duplicate: false };
      const [existing] = await db.execute<{ id: string; matches: boolean }>(sql`
        SELECT id, (handler = ${input.handler} AND payload = ${payload}::jsonb
          AND max_attempts = ${input.maxAttempts} AND conversation_id IS NOT DISTINCT FROM
          ${input.conversationId}::uuid) AS matches
        FROM ap_tasks WHERE ${owner} AND idempotency_key = ${input.idempotencyKey}
      `);
      if (!existing?.matches) throw new Error("Conflicting task idempotency key");
      return { id: existing.id, duplicate: true };
    },

    async inspect(id: string) {
      const [task] = await db.execute<Task>(sql`
        SELECT ${projection} FROM ap_tasks WHERE ${owner} AND id = ${z.uuid().parse(id)}
      `);
      if (!task) throw new Error("Task unavailable in execution scope");
      return task;
    },

    async addDependency(taskId: string, dependsOnTaskId: string) {
      const task = z.uuid().parse(taskId);
      const dependsOn = z.uuid().parse(dependsOnTaskId);
      if (task === dependsOn) throw new Error("Task cannot depend on itself");
      await db.execute(sql`
        INSERT INTO ap_task_dependencies (tenant_id, bot_id, task_id, depends_on_task_id)
        VALUES (${tenantId}, ${botId}, ${task}, ${dependsOn})
        ON CONFLICT DO NOTHING
      `);
    },

    async claim(leaseSeconds: number) {
      const seconds = duration.parse(leaseSeconds);
      const [task] = await db.execute<ClaimedTask>(sql`
        UPDATE ap_tasks SET status = 'running', attempts = attempts + 1,
          lease_id = ${randomUUID()}, lease_until = clock_timestamp() + ${seconds} * interval '1 second',
          updated_at = clock_timestamp()
        WHERE ${owner} AND id = (
          SELECT t.id FROM ap_tasks t
          WHERE t.tenant_id = ${tenantId} AND t.bot_id = ${botId}
            AND t.status IN ('queued', 'retrying')
            AND t.available_at <= clock_timestamp() AND t.attempts < t.max_attempts
            AND NOT EXISTS (
              SELECT 1 FROM ap_task_dependencies d
              JOIN ap_tasks dep ON dep.tenant_id = d.tenant_id AND dep.bot_id = d.bot_id AND dep.id = d.depends_on_task_id
              WHERE d.tenant_id = ${tenantId} AND d.bot_id = ${botId} AND d.task_id = t.id
                AND dep.status <> 'succeeded'
            )
          ORDER BY t.available_at, t.id LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        RETURNING ${projection}, lease_id, lease_until
      `);
      return task ?? null;
    },

    async heartbeat(lease: Lease, leaseSeconds: number) {
      const seconds = duration.parse(leaseSeconds);
      requireUpdated(
        await db.execute<{ id: string }>(sql`
        UPDATE ap_tasks SET lease_until = clock_timestamp() + ${seconds} * interval '1 second',
          updated_at = clock_timestamp()
        WHERE ${fenced(lease)} RETURNING id
      `),
      );
    },

    async checkpoint(lease: Lease, requested: unknown) {
      const value = JSON.stringify(z.json().parse(requested));
      requireUpdated(
        await db.execute<{ id: string }>(sql`
        UPDATE ap_tasks SET checkpoint = ${value}::jsonb, updated_at = clock_timestamp()
        WHERE ${fenced(lease)} RETURNING id
      `),
      );
    },

    async finish(lease: Lease, requested: z.input<typeof outcomeSchema>) {
      const outcome = outcomeSchema.parse(requested);
      const result = outcome.status === "succeeded" ? JSON.stringify(outcome.result) : null;
      const reason = outcome.status === "failed" ? outcome.reason : null;
      requireUpdated(
        await db.execute<{ id: string }>(sql`
        UPDATE ap_tasks SET status = ${outcome.status}, result = ${result}::jsonb,
          failure = ${reason}, lease_id = NULL, lease_until = NULL, updated_at = clock_timestamp()
        WHERE ${fenced(lease)} RETURNING id
      `),
      );
    },

    // Retry is an explicit decision by the owning handler after checking side effects.
    async retry(lease: Lease, delaySeconds: number, reason: string) {
      const delay = duration.parse(delaySeconds);
      const failure = z.string().min(1).max(2000).parse(reason);
      requireUpdated(
        await db.execute<{ id: string }>(sql`
        UPDATE ap_tasks SET status = CASE WHEN attempts < max_attempts THEN 'retrying' ELSE 'failed' END,
          failure = ${failure}, available_at = clock_timestamp() + ${delay} * interval '1 second',
          lease_id = NULL, lease_until = NULL, updated_at = clock_timestamp()
        WHERE ${fenced(lease)} RETURNING id
      `),
      );
    },

    // An expired lease does not automatically repeat a potentially accepted external effect.
    async fenceExpired(id: string) {
      requireUpdated(
        await db.execute<{ id: string }>(sql`
        UPDATE ap_tasks SET status = 'waiting-for-external-event',
          failure = 'Expired worker lease requires reconciliation',
          lease_id = NULL, lease_until = NULL, updated_at = clock_timestamp()
        WHERE ${owner} AND id = ${z.uuid().parse(id)} AND status = 'running'
          AND lease_until <= clock_timestamp() RETURNING id
      `),
      );
    },

    // Only an authorized handler can resume after human input or reconciliation.
    async resume(id: string) {
      requireUpdated(
        await db.execute<{ id: string }>(sql`
        UPDATE ap_tasks SET status = 'queued', available_at = clock_timestamp(),
          updated_at = clock_timestamp()
        WHERE ${owner} AND id = ${z.uuid().parse(id)}
          AND status IN ('waiting-for-human', 'waiting-for-external-event')
          AND attempts < max_attempts RETURNING id
      `),
      );
    },

    async cancel(id: string) {
      requireUpdated(
        await db.execute<{ id: string }>(sql`
        UPDATE ap_tasks SET status = 'cancelled', cancel_requested_at = clock_timestamp(),
          lease_id = NULL, lease_until = NULL, updated_at = clock_timestamp()
        WHERE ${owner} AND id = ${z.uuid().parse(id)}
          AND status NOT IN ('succeeded', 'failed', 'cancelled', 'expired') RETURNING id
      `),
      );
    },
  };
}
