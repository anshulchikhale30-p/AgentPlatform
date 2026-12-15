import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { test } from "vite-plus/test";
import type { PlatformStore } from "../src/platform/store.ts";
import type { Schedule, ScheduleRun } from "../src/platform/types.ts";
import { schedulerService } from "../src/platform/scheduler.ts";
import type { ExecutorRequest, ExecutorResult } from "../src/platform/executor.ts";
import {
  CossError,
  createCossBookingAdapter,
  createCossRequester,
  createInMemoryBookingOwnership,
  parseCossConfig,
  type CossConfig,
  type CossExecutor,
  type VerifiedBookingIdentity,
} from "../src/booking/coss.ts";

const tenantId = "11111111-1111-4111-8111-111111111111";
const botId = "22222222-2222-4222-8222-222222222222";
const conversationId = "33333333-3333-4333-8333-333333333333";

const config: CossConfig = parseCossConfig({
  baseUrl: "https://api.coss.com",
  secretName: "COSS_API_KEY",
  host: "sme-demo-host",
  eventType: "sme-validation-consultation",
  hostName: "SME Validation Host",
  eventTitle: "SME validation consultation",
  durationMinutes: 30,
  timeZone: "Asia/Kolkata",
  workingHours: [{ days: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" }],
});

const identity: VerifiedBookingIdentity = {
  tenantId,
  botId,
  subject: "verified-customer-a",
  conversationId,
};

const otherIdentity: VerifiedBookingIdentity = {
  ...identity,
  subject: "verified-customer-b",
  conversationId: "44444444-4444-4444-8444-444444444444",
};

const mondayNine = "2027-01-04T03:30:00.000Z";
const mondayTen = "2027-01-04T04:30:00.000Z";
const mondayEleven = "2027-01-04T05:30:00.000Z";
const tuesdayNine = "2027-01-05T03:30:00.000Z";
const sundayNine = "2027-01-10T03:30:00.000Z";

type MockProcess = Readonly<{
  port: number;
  stop(): Promise<void>;
}>;

async function startMock(): Promise<MockProcess> {
  const child = spawn(process.execPath, ["scripts/mock-coss.mjs"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const port = await new Promise<number>((accept, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Local COSS emulator did not start")), 10_000);
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const match = /"port":(\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        accept(Number(match[1]));
      }
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  return {
    port,
    stop() {
      return new Promise<void>((accept) => {
        child.once("exit", () => accept());
        child.kill();
      });
    },
  };
}

async function withMock<T>(run: (port: number) => Promise<T>): Promise<T> {
  const mock = await startMock();
  try {
    return await run(mock.port);
  } finally {
    await mock.stop();
  }
}

function httpExecutor(port: number, capture?: ExecutorRequest[]): CossExecutor {
  return {
    async execute(context, request) {
      assert.equal(context.internetEnabled, true);
      assert.equal(request.headers?.authorization, "Bearer ${COSS_API_KEY}");
      capture?.push(request);
      const parsed = new URL(request.url);
      const local = new URL(parsed.pathname + parsed.search, `http://127.0.0.1:${port}`);
      const response = await fetch(local, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: "manual",
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        headers[name] = value;
      });
      const result: ExecutorResult = {
        status: response.status,
        headers,
        body: await response.text(),
        truncated: false,
        usedSecrets: ["COSS_API_KEY"],
      };
      return result;
    },
  };
}

function adapterFor(port: number, capture?: ExecutorRequest[]) {
  const requester = createCossRequester({
    config,
    executor: httpExecutor(port, capture),
    context: { conversationId, internetEnabled: true },
  });
  const adapter = createCossBookingAdapter({
    config,
    requester,
    ownership: createInMemoryBookingOwnership(),
  });
  return { adapter, requester };
}

function fakeScheduleStore() {
  const schedules = new Map<string, Schedule>();
  const runs = new Map<string, ScheduleRun>();
  let sequence = 0;
  const nextId = (prefix: string) => `${prefix}_${++sequence}`;

  const store = {
    async createSchedule(input: {
      scope: BotScopeLike;
      id: string;
      kind: Schedule["kind"];
      prompt: string;
      timezone: string;
      hour?: number | null;
      minute?: number | null;
      weekday?: number | null;
      dayOfMonth?: number | null;
      month?: number | null;
      intervalSeconds?: number | null;
      runAt?: Date | null;
      nextRunAt?: Date | null;
      active?: boolean;
    }) {
      const at = new Date();
      const schedule: Schedule = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        id: input.id,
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
        nextRunAt: input.nextRunAt ?? null,
        active: input.active ?? true,
        createdAt: at,
        updatedAt: at,
      };
      schedules.set(schedule.id, schedule);
      return schedule;
    },
    async getSchedule(scope: BotScopeLike, id: string) {
      const schedule = schedules.get(id);
      return schedule && schedule.tenantId === scope.tenantId && schedule.botId === scope.botId
        ? schedule
        : null;
    },
    async listSchedules(scope: BotScopeLike) {
      return [...schedules.values()].filter(
        (schedule) => schedule.tenantId === scope.tenantId && schedule.botId === scope.botId,
      );
    },
    async listDueSchedules(at: Date) {
      return [...schedules.values()].filter(
        (schedule) =>
          schedule.active && schedule.nextRunAt !== null && schedule.nextRunAt.getTime() <= at.getTime(),
      );
    },
    async updateSchedule(
      scope: BotScopeLike,
      id: string,
      patch: Partial<Pick<Schedule, "prompt" | "timezone" | "nextRunAt" | "active" | "runAt">>,
    ) {
      const schedule = await store.getSchedule(scope, id);
      if (!schedule) throw new Error("Schedule not found");
      const updated = { ...schedule, ...patch, updatedAt: new Date() };
      schedules.set(id, updated);
      return updated;
    },
    async countActiveSchedules(scope: BotScopeLike) {
      return [...schedules.values()].filter(
        (schedule) =>
          schedule.active && schedule.tenantId === scope.tenantId && schedule.botId === scope.botId,
      ).length;
    },
    async countActiveSchedulesDeployment() {
      return [...schedules.values()].filter((schedule) => schedule.active).length;
    },
    async withScheduleQuotaLock<T>(_tenantId: string, fn: () => Promise<T>) {
      return fn();
    },
    async createScheduleRun(input: {
      scope: BotScopeLike;
      id: string;
      scheduleId: string;
      dueAt: Date;
    }) {
      const key = `${input.scheduleId}\u001f${input.dueAt.toISOString()}`;
      const existing = runs.get(key);
      if (existing) return existing;
      const run: ScheduleRun = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        id: input.id || nextId("run"),
        scheduleId: input.scheduleId,
        dueAt: input.dueAt,
        status: "queued",
        taskId: null,
        failure: null,
        createdAt: new Date(),
      };
      runs.set(key, run);
      return run;
    },
    async listScheduleRuns(scope: BotScopeLike, scheduleId: string) {
      return [...runs.values()].filter(
        (run) =>
          run.scheduleId === scheduleId &&
          run.tenantId === scope.tenantId &&
          run.botId === scope.botId,
      );
    },
    async getTenantScheduleLimits(_tenantId: string) {
      return { maxActiveSchedules: null, minScheduleIntervalSeconds: null };
    },
  };
  return { store: store as unknown as PlatformStore, runs, schedules };
}

type BotScopeLike = Readonly<{ tenantId: string; botId: string }>;

test("COSS requests use only the approved HTTPS origin and a vault reference", async () => {
  const captured: ExecutorRequest[] = [];
  const requester = createCossRequester({
    config,
    executor: {
      async execute(_context, request) {
        captured.push(request);
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ object: "list", data: [] }),
          truncated: false,
          usedSecrets: ["COSS_API_KEY"],
        };
      },
    },
    context: { conversationId, internetEnabled: true },
  });
  await requester.request({ method: "GET", path: "/bookings", query: { limit: 1 } });
  assert.equal(captured[0]?.url, "https://api.coss.com/v1/scheduling/bookings?limit=1");
  assert.equal(captured[0]?.headers?.authorization, "Bearer ${COSS_API_KEY}");
  assert.equal(captured[0]?.headers?.accept, "application/json");
  assert.equal(captured[0]?.headers?.["content-type"], undefined);
  assert.equal(JSON.stringify(captured).includes("coss_test_"), false);

  assert.equal(
    requester.secretReference,
    "${COSS_API_KEY}",
  );
  assert.throws(() =>
    parseCossConfig({
      ...config,
      baseUrl: "https://api.coss.example.invalid",
    }),
  );
  assert.throws(() =>
    parseCossConfig({
      ...config,
      notificationPolicy: "provider_native",
    }),
  );
});

test("local emulator: working hours, exception and live slot explanations", async () => {
  await withMock(async (port) => {
    const { adapter } = adapterFor(port);
    const setup = await adapter.configure();
    assert.equal(setup.host, config.host);
    assert.equal(setup.eventType, config.eventType);
    assert.ok(setup.scheduleId);

    await adapter.addScheduleOverride({
      scheduleId: setup.scheduleId,
      date: "2027-01-05",
      ranges: [],
    });

    const slots = await adapter.listSlots({
      start: "2027-01-04T00:00:00.000Z",
      end: "2027-01-06T00:00:00.000Z",
    });
    assert.equal(slots[0]?.start, mondayNine);
    assert.equal(slots.at(-1)?.end, "2027-01-04T11:30:00.000Z");
    assert.equal(slots.some((slot) => slot.start.startsWith("2027-01-05")), false);

    const monday = await adapter.explainSlot({ start: mondayNine });
    assert.equal(monday.available, true);
    const exception = await adapter.explainSlot({ start: tuesdayNine });
    assert.equal(exception.available, false);
    assert.equal(exception.reason, "out_of_office");
  });
});

test("guest booking returns a real reference; retries and conflicts cannot double-book", async () => {
  await withMock(async (port) => {
    const { adapter } = adapterFor(port);
    await adapter.configure();

    const booking = await adapter.createBooking({
      identity,
      start: mondayTen,
      attendee: { name: "SME Guest", email: "guest.sme-validation@example.com", timeZone: "Asia/Kolkata" },
    });
    assert.equal(booking.confirmed, true);
    assert.ok(booking.reference.startsWith("book_mock_"));
    assert.equal("attendeeUid" in booking, false);
    assert.equal("email" in booking, false);

    const reread = await adapter.getOwnedBooking({ bookingId: booking.reference, identity });
    assert.deepEqual(reread, booking);

    const retry = await adapter.createBooking({
      identity,
      start: mondayTen,
      attendee: { name: "SME Guest", email: "guest.sme-validation@example.com", timeZone: "Asia/Kolkata" },
    });
    assert.equal(retry.reference, booking.reference);

    await assert.rejects(
      () =>
        adapter.createBooking({
          identity: otherIdentity,
          start: mondayTen,
          attendee: { name: "Another Guest", email: "guest2@example.com", timeZone: "Asia/Kolkata" },
        }),
      (error: unknown) => error instanceof CossError && error.code === "already_claimed",
    );
    assert.deepEqual(await adapter.getOwnedBooking({ bookingId: booking.reference, identity }), booking);

    const events = await adapter.bookingEvents({ bookingId: booking.reference, identity });
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, "confirmed");
    const notices = await adapter.bookingNotifications({ bookingId: booking.reference, identity });
    assert.equal(notices.length, 0);
  });
});

test("rescheduling checks ownership and availability in both directions", async () => {
  await withMock(async (port) => {
    const { adapter } = adapterFor(port);
    await adapter.configure();
    const booking = await adapter.createBooking({
      identity,
      start: mondayTen,
      attendee: { name: "SME Guest", email: "guest.sme-validation@example.com", timeZone: "Asia/Kolkata" },
    });

    const earlier = await adapter.rescheduleBooking({
      bookingId: booking.reference,
      identity,
      start: mondayNine,
    });
    assert.equal(earlier.start, mondayNine);
    const later = await adapter.rescheduleBooking({
      bookingId: earlier.reference,
      identity,
      start: mondayEleven,
    });
    assert.equal(later.start, mondayEleven);

    await assert.rejects(
      () =>
        adapter.rescheduleBooking({
          bookingId: booking.reference,
          identity: otherIdentity,
          start: mondayNine,
        }),
      /not owned by this customer/,
    );
    await assert.rejects(
      () =>
        adapter.rescheduleBooking({
          bookingId: booking.reference,
          identity,
          start: sundayNine,
        }),
      /unavailable/,
    );
    assert.equal(
      (await adapter.getOwnedBooking({ bookingId: booking.reference, identity })).start,
      mondayEleven,
    );
  });
});

test("cancellation and attendance use supported provider operations and release the slot", async () => {
  await withMock(async (port) => {
    const { adapter } = adapterFor(port);
    await adapter.configure();
    const booking = await adapter.createBooking({
      identity,
      start: mondayNine,
      attendee: { name: "SME Guest", email: "guest.sme-validation@example.com", timeZone: "Asia/Kolkata" },
    });
    await adapter.markNoShow({ bookingId: booking.reference, identity });
    const cancelled = await adapter.cancelBooking({
      bookingId: booking.reference,
      identity,
      reason: "customer request",
    });
    assert.equal(cancelled.confirmed, false);
    assert.equal(cancelled.status, "cancelled");

    const events = await adapter.bookingEvents({ bookingId: booking.reference, identity });
    assert.deepEqual(
      events.map((event) => event.type),
      ["confirmed", "no_show", "cancelled"],
    );
    const slots = await adapter.listSlots({
      start: "2027-01-04T00:00:00.000Z",
      end: "2027-01-05T00:00:00.000Z",
    });
    assert.equal(slots.some((slot) => slot.start === mondayNine), true);
  });
});

test("provider unavailability produces a customer choice without moving the booking", async () => {
  await withMock(async (port) => {
    const { adapter } = adapterFor(port);
    const setup = await adapter.configure();
    const booking = await adapter.createBooking({
      identity,
      start: "2027-01-04T04:00:00.000Z",
      attendee: { name: "SME Guest", email: "guest.sme-validation@example.com", timeZone: "Asia/Kolkata" },
    });

    await adapter.setSimulatedBusy({
      intervals: [{ start: "2027-01-04T04:00:00.000Z", end: "2027-01-04T05:00:00.000Z" }],
    });
    const explanation = await adapter.explainSlot({ start: "2027-01-04T04:00:00.000Z" });
    assert.equal(explanation.available, false);
    assert.equal(explanation.reason, "host_busy");

    const entry = await adapter.createOutOfOffice({
      start: "2027-01-04T04:00:00.000Z",
      end: "2027-01-04T05:00:00.000Z",
      externalId: "smoke-unavailability-1",
    });
    const conflicts = await adapter.outOfOfficeConflicts({ outOfOfficeId: entry.id });
    assert.equal(conflicts.length, 1);

    const plan = await adapter.planUnavailabilityResponse({
      outOfOfficeId: entry.id,
      identity,
      windowStart: "2027-01-04T06:00:00.000Z",
      windowEnd: "2027-01-04T08:00:00.000Z",
    });
    assert.equal(plan.affected.length, 1);
    assert.equal(plan.affected[0]?.booking.reference, booking.reference);
    assert.ok(plan.alternatives.length > 0);
    assert.equal(plan.notices[0]?.conversationId, conversationId);
    assert.match(plan.notices[0]?.body ?? "", /choose one of these alternative times/);
    assert.equal(
      (await adapter.getOwnedBooking({ bookingId: booking.reference, identity })).start,
      booking.start,
    );
    const events = await adapter.bookingEvents({ bookingId: booking.reference, identity });
    assert.deepEqual(
      events.map((event) => event.type),
      ["confirmed"],
    );
    assert.ok(setup.scheduleId);
  });
});

test("durable scheduler owns reminders and rechecks state before delivery", async () => {
  await withMock(async (port) => {
    const { adapter } = adapterFor(port);
    await adapter.configure();
    const booking = await adapter.createBooking({
      identity,
      start: mondayTen,
      attendee: { name: "SME Guest", email: "guest.sme-validation@example.com", timeZone: "Asia/Kolkata" },
    });
    const { store, runs } = fakeScheduleStore();
    const scheduler = schedulerService(store, {
      defaultMaxActiveSchedules: 20,
      deploymentMaxActiveSchedules: 100,
      defaultMinIntervalSeconds: 60,
    });
    const bookedAt = new Date("2027-01-03T00:00:00.000Z");
    const reminder = await adapter.scheduleReminder({
      scope: { tenantId, botId },
      scheduler,
      booking,
      at: bookedAt,
    });
    const reminderDue = new Date(Date.parse(mondayTen) - config.reminderMinutesBefore * 60_000);
    assert.equal(reminder.kind, "once");
    assert.equal(reminder.timezone, config.timeZone);
    assert.equal(reminder.runAt?.toISOString(), reminderDue.toISOString());

    const dueAt = reminderDue;
    const deliveries: { scheduleId: string; delivered: boolean; reason: string }[] = [];
    const dispatch = async (run: ScheduleRun, schedule: Schedule) => {
      const check = await adapter.verifyReminderEligibility({
        bookingId: booking.reference,
        identity,
        at: dueAt,
      });
      deliveries.push({ scheduleId: schedule.id, delivered: check.eligible, reason: check.reason });
      assert.equal(run.scheduleId, schedule.id);
    };
    const firstRuns = await scheduler.processDue(dueAt, dispatch);
    assert.equal(firstRuns.length, 1);
    assert.deepEqual(deliveries, [{ scheduleId: reminder.id, delivered: true, reason: "due" }]);

    const secondRuns = await scheduler.processDue(dueAt, dispatch);
    assert.equal(secondRuns.length, 0);
    assert.equal(deliveries.length, 1);
    assert.equal(runs.size, 1);

    await adapter.cancelBooking({ bookingId: booking.reference, identity, reason: "rescheduled by customer" });
    const afterCancellation = await adapter.verifyReminderEligibility({
      bookingId: booking.reference,
      identity,
      at: dueAt,
    });
    assert.equal(afterCancellation.eligible, false);
    assert.equal(afterCancellation.reason, "booking_not_confirmed");
  });
});

test("failure paths keep real errors and leave authoritative state intact", async () => {
  await withMock(async (port) => {
    const { adapter, requester } = adapterFor(port);
    await adapter.configure();
    const booking = await adapter.createBooking({
      identity,
      start: mondayNine,
      attendee: { name: "SME Guest", email: "guest.sme-validation@example.com", timeZone: "Asia/Kolkata" },
    });

    await assert.rejects(
      () => adapter.createBooking({ identity, start: "not-a-date", attendee: { name: "X", email: "x@example.com", timeZone: "UTC" } }),
      /ISO 8601 instant/,
    );

    const rejected = createCossRequester({
      config,
      executor: {
        async execute() {
          return {
            status: 401,
            headers: {},
            body: JSON.stringify({
              error: { code: "invalid_api_key", message: "The sandbox key was revoked", request_id: "req_1" },
            }),
            truncated: false,
            usedSecrets: ["COSS_API_KEY"],
          };
        },
      },
      context: { conversationId, internetEnabled: true },
    });
    await assert.rejects(
      () => rejected.request({ method: "GET", path: "/bookings" }),
      (error: unknown) =>
        error instanceof CossError &&
        error.code === "invalid_api_key" &&
        error.transient === false &&
        error.requestId === "req_1",
    );

    const limited = createCossRequester({
      config,
      executor: {
        async execute() {
          return {
            status: 429,
            headers: {},
            body: JSON.stringify({
              error: { code: "rate_limit_exceeded", message: "Slow down", request_id: "req_2" },
            }),
            truncated: false,
            usedSecrets: ["COSS_API_KEY"],
          };
        },
      },
      context: { conversationId, internetEnabled: true },
    });
    await assert.rejects(
      () => limited.request({ method: "GET", path: "/bookings" }),
      (error: unknown) => error instanceof CossError && error.transient === true,
    );

    const { store } = fakeScheduleStore();
    const scheduler = schedulerService(store, {
      defaultMaxActiveSchedules: 20,
      deploymentMaxActiveSchedules: 100,
      defaultMinIntervalSeconds: 60,
    });
    await adapter.scheduleReminder({
      scope: { tenantId, botId },
      scheduler,
      booking,
      at: new Date("2027-01-03T00:00:00.000Z"),
    });
    const deliveryAttempts: string[] = [];
    await assert.rejects(
      () =>
        scheduler.processDue(new Date(mondayTen), async () => {
          deliveryAttempts.push("failed");
          throw new Error("Simulated messaging delivery failure");
        }),
      /Simulated messaging delivery failure/,
    );
    assert.deepEqual(deliveryAttempts, ["failed"]);
    assert.equal(
      (await adapter.getOwnedBooking({ bookingId: booking.reference, identity })).confirmed,
      true,
    );
  });
});
