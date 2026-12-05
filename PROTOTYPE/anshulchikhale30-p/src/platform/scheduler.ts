import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ConflictError, LimitError, NotFoundError, ValidationError } from "./errors.ts";
import {
  assertTimeZone,
  nextOccurrence,
  recurrenceFromSchedule,
  type Recurrence,
} from "./schedule-time.ts";
import type { PlatformStore, ScheduleCreate } from "./store.ts";
import type { BotScope, Schedule, ScheduleRun } from "./types.ts";

export type SchedulerConfig = Readonly<{
  /** Deployment default for each bot's active-schedule limit. */
  defaultMaxActiveSchedules: number;
  /** Hard deployment-wide cap across every tenant and bot. */
  deploymentMaxActiveSchedules: number;
  /** Deployment default minimum recurring interval in seconds. */
  defaultMinIntervalSeconds: number;
}>;

export const schedulerInput = z
  .object({
    prompt: z.string().trim().min(1).max(50000),
    timezone: z.string().min(1).max(100),
    kind: z.enum(["once", "daily", "weekly", "monthly", "yearly", "interval", "event"]),
    hour: z.number().int().min(0).max(23).nullable().optional(),
    minute: z.number().int().min(0).max(59).nullable().optional(),
    weekday: z.number().int().min(0).max(6).nullable().optional(),
    dayOfMonth: z.number().int().min(1).max(31).nullable().optional(),
    month: z.number().int().min(1).max(12).nullable().optional(),
    intervalSeconds: z
      .number()
      .int()
      .min(1)
      .max(366 * 24 * 60 * 60)
      .nullable()
      .optional(),
    runAt: z.coerce.date().nullable().optional(),
  })
  .strict();

export type SchedulerInput = z.infer<typeof schedulerInput>;

const recurringKinds = new Set(["daily", "weekly", "monthly", "yearly", "interval"]);

function validateShape(input: SchedulerInput, now: Date) {
  assertTimeZone(input.timezone);
  if (recurringKinds.has(input.kind)) {
    if (input.kind === "interval") {
      if (!input.intervalSeconds) {
        throw new ValidationError("Interval schedules require intervalSeconds");
      }
      return;
    }
    if (
      input.hour === undefined ||
      input.hour === null ||
      input.minute === undefined ||
      input.minute === null
    ) {
      throw new ValidationError(`${input.kind} schedules require hour and minute`);
    }
    if (input.kind === "weekly" && (input.weekday === undefined || input.weekday === null)) {
      throw new ValidationError("Weekly schedules require weekday (0 = Sunday)");
    }
    if (
      (input.kind === "monthly" || input.kind === "yearly") &&
      (input.dayOfMonth === undefined || input.dayOfMonth === null)
    ) {
      throw new ValidationError("Monthly and yearly schedules require dayOfMonth");
    }
    if (input.kind === "yearly" && (input.month === undefined || input.month === null)) {
      throw new ValidationError("Yearly schedules require month");
    }
    return;
  }
  if (input.kind === "once") {
    if (!input.runAt) throw new ValidationError("One-time schedules require runAt");
    if (input.runAt.getTime() <= now.getTime()) {
      throw new ValidationError("One-time schedules must be in the future");
    }
  }
}

function minIntervalFor(input: SchedulerInput): number | null {
  if (!recurringKinds.has(input.kind)) return null;
  if (input.kind === "interval") return input.intervalSeconds ?? null;
  const recurrence: Recurrence = {
    kind: input.kind,
    timezone: input.timezone,
    hour: input.hour ?? null,
    minute: input.minute ?? null,
    weekday: input.weekday ?? null,
    dayOfMonth: input.dayOfMonth ?? null,
    month: input.month ?? null,
    intervalSeconds: input.intervalSeconds ?? null,
    runAt: input.runAt ?? null,
  };
  const first = nextOccurrence(recurrence, new Date(0));
  if (!first) return null;
  const second = nextOccurrence(recurrence, first);
  if (!second) return null;
  return Math.floor((second.getTime() - first.getTime()) / 1000);
}

/**
 * Durable scheduler. Definitions and runs live in PostgreSQL; a due schedule
 * creates a durable run and advances its own next occurrence. No in-memory
 * timer is authoritative.
 */
export function schedulerService(
  store: PlatformStore,
  config: SchedulerConfig,
  newId: () => string = randomUUID,
) {
  const limitsFor = async (tenantId: string) => {
    const overrides = await store.getTenantScheduleLimits(tenantId);
    return {
      maxActive: overrides.maxActiveSchedules ?? config.defaultMaxActiveSchedules,
      minInterval: overrides.minScheduleIntervalSeconds ?? config.defaultMinIntervalSeconds,
    };
  };

  const enforceQuota = async (scope: BotScope, activation: boolean) => {
    if (!activation) return;
    const limits = await limitsFor(scope.tenantId);
    const [perBot, deployment] = await Promise.all([
      store.countActiveSchedules(scope),
      store.countActiveSchedulesDeployment(),
    ]);
    if (perBot >= limits.maxActive) {
      throw new LimitError(
        `This bot already has the maximum of ${limits.maxActive} active schedules`,
      );
    }
    if (deployment >= config.deploymentMaxActiveSchedules) {
      throw new LimitError(
        `The deployment-wide active-schedule limit of ${config.deploymentMaxActiveSchedules} has been reached`,
      );
    }
  };

  const enforceInterval = async (scope: BotScope, input: SchedulerInput) => {
    const limits = await limitsFor(scope.tenantId);
    const interval = minIntervalFor(input);
    if (input.kind === "interval" && interval !== null && interval < limits.minInterval) {
      throw new ValidationError(
        `The minimum recurring interval for this bot is ${limits.minInterval} seconds`,
      );
    }
    if (
      recurringKinds.has(input.kind) &&
      input.kind !== "interval" &&
      interval !== null &&
      interval < limits.minInterval
    ) {
      throw new ValidationError(
        `The minimum recurring interval for this bot is ${limits.minInterval} seconds`,
      );
    }
  };

  /** Runs inside the quota lock so concurrent creates cannot exceed either cap. */
  const createLocked = async (scope: BotScope, input: SchedulerInput, now: Date) => {
    validateShape(input, now);
    await enforceQuota(scope, true);
    await enforceInterval(scope, input);
    const recurrence: Recurrence = {
      kind: input.kind,
      timezone: input.timezone,
      hour: input.hour ?? null,
      minute: input.minute ?? null,
      weekday: input.weekday ?? null,
      dayOfMonth: input.dayOfMonth ?? null,
      month: input.month ?? null,
      intervalSeconds: input.intervalSeconds ?? null,
      runAt: input.runAt ?? null,
    };
    const nextRunAt = nextOccurrence(recurrence, now);
    if (input.kind !== "event" && !nextRunAt) {
      throw new ValidationError("The schedule does not have a future occurrence");
    }
    const create: ScheduleCreate = {
      scope,
      id: newId(),
      kind: input.kind,
      prompt: input.prompt,
      timezone: input.timezone,
      hour: input.hour ?? null,
      minute: input.minute ?? null,
      weekday: input.weekday ?? null,
      dayOfMonth: input.dayOfMonth ?? null,
      month: input.month ?? null,
      intervalSeconds: input.intervalSeconds ?? null,
      runAt: input.runAt ?? null,
      nextRunAt,
      active: true,
    };
    return store.createSchedule(create);
  };

  const requireSchedule = async (scope: BotScope, id: string) => {
    const schedule = await store.getSchedule(scope, id);
    if (!schedule) throw new NotFoundError("Schedule not found for this bot");
    return schedule;
  };

  return {
    async create(scope: BotScope, raw: unknown, now = new Date()) {
      const input = schedulerInput.parse(raw);
      return store.withScheduleQuotaLock(scope.tenantId, () => createLocked(scope, input, now));
    },

    async list(scope: BotScope) {
      return store.listSchedules(scope);
    },

    async get(scope: BotScope, id: string) {
      return requireSchedule(scope, id);
    },

    async pause(scope: BotScope, id: string) {
      await requireSchedule(scope, id);
      return store.updateSchedule(scope, id, { active: false });
    },

    async resume(scope: BotScope, id: string, now = new Date()) {
      const schedule = await requireSchedule(scope, id);
      if (schedule.active) return schedule;
      if (schedule.kind === "event") {
        return store.updateSchedule(scope, id, { active: true });
      }
      const input: SchedulerInput = {
        prompt: schedule.prompt,
        timezone: schedule.timezone,
        kind: schedule.kind,
        hour: schedule.hour,
        minute: schedule.minute,
        weekday: schedule.weekday,
        dayOfMonth: schedule.dayOfMonth,
        month: schedule.month,
        intervalSeconds: schedule.intervalSeconds,
        runAt: schedule.runAt,
      };
      validateShape(input, now);
      return store.withScheduleQuotaLock(scope.tenantId, async () => {
        await enforceQuota(scope, true);
        await enforceInterval(scope, input);
        if (schedule.kind === "once" && schedule.runAt && schedule.runAt <= now) {
          throw new ConflictError("The one-time schedule has already passed; create a new one");
        }
        const nextRunAt = nextOccurrence(recurrenceFromSchedule(schedule), now);
        if (schedule.kind !== "event" && !nextRunAt) {
          throw new ConflictError("The schedule has no future occurrence");
        }
        return store.updateSchedule(scope, id, { active: true, nextRunAt });
      });
    },

    async deactivate(scope: BotScope, id: string) {
      await requireSchedule(scope, id);
      return store.updateSchedule(scope, id, { active: false, nextRunAt: null });
    },

    async update(scope: BotScope, id: string, raw: unknown, now = new Date()) {
      const existing = await requireSchedule(scope, id);
      const input = schedulerInput.parse(raw);
      validateShape(input, now);
      return store.withScheduleQuotaLock(scope.tenantId, async () => {
        if (!existing.active) await enforceQuota(scope, true);
        await enforceInterval(scope, input);
        const recurrence = recurrenceFromSchedule({
          ...existing,
          ...input,
          hour: input.hour ?? null,
          minute: input.minute ?? null,
          weekday: input.weekday ?? null,
          dayOfMonth: input.dayOfMonth ?? null,
          month: input.month ?? null,
          intervalSeconds: input.intervalSeconds ?? null,
          runAt: input.runAt ?? null,
        });
        const nextRunAt = nextOccurrence(recurrence, now);
        if (input.kind !== "event" && !nextRunAt) {
          throw new ValidationError("The updated schedule has no future occurrence");
        }
        return store.updateSchedule(scope, id, {
          prompt: input.prompt,
          timezone: input.timezone,
          nextRunAt,
          active: true,
        });
      });
    },

    async triggerEvent(scope: BotScope, id: string, eventAt: Date, eventId: string) {
      const schedule = await requireSchedule(scope, id);
      if (schedule.kind !== "event") throw new ConflictError("Schedule is not event-triggered");
      if (!schedule.active) throw new ConflictError("Schedule is paused");
      const run = await store.createScheduleRun({
        scope,
        id: newId(),
        scheduleId: id,
        dueAt: eventAt,
      });
      return { run, eventId };
    },

    /**
     * Advance due schedules. A missed backlog is coalesced into one run per
     * schedule per poll; duplicate polling cannot create a second run for the
     * same due instant because run creation is unique on (schedule, dueAt).
     */
    async processDue(
      now = new Date(),
      dispatch?: (run: ScheduleRun, schedule: Schedule) => Promise<void>,
    ) {
      const due = await store.listDueSchedules(now);
      const created: ScheduleRun[] = [];
      for (const schedule of due) {
        if (!schedule.nextRunAt) continue;
        const run = await store.createScheduleRun({
          scope: schedule,
          id: newId(),
          scheduleId: schedule.id,
          dueAt: schedule.nextRunAt,
        });
        const nextRunAt =
          schedule.kind === "once" ? null : nextOccurrence(recurrenceFromSchedule(schedule), now);
        await store.updateSchedule(schedule, schedule.id, {
          nextRunAt,
          active: nextRunAt !== null || schedule.kind === "event",
        });
        created.push(run);
        if (dispatch) await dispatch(run, schedule);
      }
      return created;
    },
  };
}

export type SchedulerService = ReturnType<typeof schedulerService>;
