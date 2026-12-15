import { createHash } from "node:crypto";
import { z } from "zod";
import {
  ConflictError,
  ForbiddenError,
  PlatformError,
  ValidationError,
} from "../platform/errors.ts";
import type { ExecutorContext, ExecutorRequest, ExecutorResult } from "../platform/executor.ts";
import type { SchedulerService } from "../platform/scheduler.ts";
import type { BotScope } from "../platform/types.ts";

/**
 * COSS Scheduling adapter built on the existing trusted request executor.
 *
 * It never receives, stores or emits a provider credential. The only credential
 * value it constructs is the vault reference `${COSS_API_KEY}` (or the bot's
 * configured secret name), which the trusted executor resolves for the verified
 * conversation immediately before the HTTPS request is sent.
 */

export const COSS_API_ORIGIN = "https://api.coss.com";
const SCHEDULING_PATH = "/v1/scheduling";

const secretNamePattern = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const uidPattern = /^[A-Za-z0-9_.:-]{1,255}$/;
const timePattern = /^([01][0-9]|2[0-4]):[0-5][0-9]$/;

const workingHourSchema = z
  .object({
    days: z.array(z.number().int().min(0).max(6)).min(1),
    start: z.string().regex(timePattern),
    end: z.string().regex(timePattern),
  })
  .strict();

export const cossConfigSchema = z
  .object({
    /** Approved provider origin. Supplied by deployment/tenant settings. */
    baseUrl: z.url(),
    /** Name of the bot-scoped vault entry holding the sandbox API key. */
    secretName: z.string().regex(secretNamePattern),
    host: z.string().regex(uidPattern),
    eventType: z.string().regex(uidPattern),
    hostName: z.string().min(1).max(100),
    eventTitle: z.string().min(1).max(200),
    durationMinutes: z.number().int().min(5).max(480),
    timeZone: z.string().min(1).max(64),
    workingHours: z.array(workingHourSchema).min(1),
    /** AgentPlatform owns reminders; COSS provider notices stay disabled. */
    notificationPolicy: z.enum(["agent_scheduler", "provider_native"]).default("agent_scheduler"),
    reminderMinutesBefore: z.number().int().min(0).max(525_600).default(1440),
  })
  .strict();

export type CossConfig = z.infer<typeof cossConfigSchema>;

export function parseCossConfig(raw: unknown): CossConfig {
  const config = cossConfigSchema.parse(raw);
  const url = new URL(config.baseUrl);
  if (
    url.origin !== COSS_API_ORIGIN ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new ValidationError("The approved COSS API origin is https://api.coss.com");
  }
  for (const rule of config.workingHours) {
    if (rule.start >= rule.end) {
      throw new ValidationError("Working-hour ranges must end after they start");
    }
  }
  if (config.notificationPolicy === "provider_native") {
    throw new ValidationError(
      "This integration uses the AgentPlatform scheduler; provider-native notices are disabled",
    );
  }
  return config;
}

export type CossFailure = Readonly<{
  status: number;
  code: string;
  message: string;
  requestId: string | null;
  transient: boolean;
}>;

export class CossError extends PlatformError {
  readonly requestId: string | null;
  readonly transient: boolean;

  constructor(failure: CossFailure) {
    super(failure.code, failure.message, failure.status);
    this.name = "CossError";
    this.requestId = failure.requestId;
    this.transient = failure.transient;
  }
}

export type CossExecutor = Readonly<{
  execute(context: ExecutorContext, request: ExecutorRequest): Promise<ExecutorResult>;
}>;

export type CossRequestOptions = Readonly<{
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  query?: Readonly<Record<string, string | number | undefined>>;
  body?: unknown;
  idempotencyKey?: string;
}>;

function pathSegment(value: string): string {
  return encodeURIComponent(value);
}

function fingerprint(...parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\u001f")).digest("hex").slice(0, 32);
}

export function cossIdempotencyKey(prefix: string, ...parts: readonly string[]): string {
  return `${prefix}_${fingerprint(prefix, ...parts)}`;
}

function errorFromResponse(status: number, body: string): CossError {
  const provider = z
    .object({
      error: z
        .object({
          code: z.string().min(1),
          message: z.string().min(1),
          request_id: z.string().optional(),
        })
        .passthrough(),
    })
    .passthrough()
    .safeParse(parseJson(body));
  const code = provider.success ? provider.data.error.code : "invalid_json";
  const message = provider.success
    ? provider.data.error.message
    : "COSS returned an unreadable error response";
  const transient =
    status === 429 ||
    status >= 500 ||
    code === "rate_limit" ||
    code === "rate_limit_exceeded" ||
    code === "api_error" ||
    code === "internal_error" ||
    code === "service_unavailable";
  const mappedStatus = status === 401 || status === 403 ? status : status >= 500 ? 503 : status;
  return new CossError({
    status: mappedStatus,
    code,
    message,
    requestId: provider.success ? (provider.data.error.request_id ?? null) : null,
    transient,
  });
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

export function createCossRequester(input: {
  config: CossConfig;
  executor: CossExecutor;
  context: ExecutorContext;
  timeoutMs?: number;
}) {
  const config = parseCossConfig(input.config);
  const origin = new URL(config.baseUrl).origin;
  const secretReference = `\${${config.secretName}}`;

  const request = async <T>(options: CossRequestOptions): Promise<T> => {
    const url = new URL(`${SCHEDULING_PATH}${options.path}`, `${origin}/`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${secretReference}`,
      accept: "application/json",
    };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    if (options.idempotencyKey) headers["idempotency-key"] = options.idempotencyKey;

    const executorRequest: ExecutorRequest = {
      url: url.toString(),
      method: options.method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      timeoutMs: input.timeoutMs,
    };
    const result = await input.executor.execute(input.context, executorRequest);
    if (result.status >= 400) throw errorFromResponse(result.status, result.body);
    if (result.truncated) {
      throw new CossError({
        status: 503,
        code: "response_truncated",
        message: "The COSS response exceeded the trusted executor's response limit",
        requestId: null,
        transient: true,
      });
    }
    if (!result.body.trim()) return undefined as T;
    const parsed = parseJson(result.body);
    if (parsed === null && result.body.trim() !== "null") {
      throw new CossError({
        status: 503,
        code: "invalid_json",
        message: "COSS returned an unreadable response body",
        requestId: null,
        transient: true,
      });
    }
    return parsed as T;
  };

  return { request, origin, secretReference };
}

export type CossRequester = ReturnType<typeof createCossRequester>;

const slotSchema = z
  .object({
    start: z.string(),
    end: z.string(),
    hosts: z.array(z.string()),
    seats_left: z.number().nullable().optional(),
  })
  .passthrough();

const slotListSchema = z
  .object({
    object: z.string(),
    data: z.array(slotSchema),
    has_more: z.boolean().optional(),
  })
  .passthrough();

const slotExplanationSchema = z
  .object({
    object: z.string(),
    start: z.string(),
    end: z.string(),
    available: z.boolean(),
    reason: z.string().nullable().optional(),
    hosts: z
      .array(
        z
          .object({
            host: z.string(),
            role: z.string(),
            available: z.boolean(),
            reason: z.string().nullable().optional(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

const attendeeSchema = z
  .object({
    id: z.string(),
    role: z.string(),
    uid: z.string().nullable().optional(),
    name: z.string().nullable().optional(),
    email: z.string().nullable().optional(),
    time_zone: z.string(),
  })
  .passthrough();

const bookingSchema = z
  .object({
    object: z.string(),
    id: z.string(),
    event_type: z.string(),
    status: z.string(),
    title: z.string(),
    start: z.string(),
    end: z.string(),
    hosts: z.array(z.string()),
    attendees: z.array(attendeeSchema),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .passthrough();

const eventListSchema = z
  .object({
    object: z.string(),
    data: z.array(
      z
        .object({
          object: z.string(),
          id: z.string(),
          sequence: z.number(),
          type: z.string(),
          occurred_at: z.string(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

const notificationListSchema = z
  .object({
    object: z.string(),
    data: z.array(
      z
        .object({
          object: z.string(),
          id: z.string(),
          kind: z.string(),
          channel: z.string(),
          outcome: z.string().nullable().optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

const outOfOfficeSchema = z
  .object({
    object: z.string(),
    id: z.string(),
    host: z.string(),
    start: z.string(),
    end: z.string(),
  })
  .passthrough();

const conflictListSchema = z
  .object({
    object: z.string(),
    data: z.array(
      z
        .object({
          object: z.string(),
          booking: z.string(),
          event_type: z.string(),
          status: z.string(),
          start: z.string(),
          end: z.string(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export type CossSlot = z.infer<typeof slotSchema>;
export type CossBooking = z.infer<typeof bookingSchema>;

export type CossBookingView = Readonly<{
  reference: string;
  status: string;
  confirmed: boolean;
  title: string;
  start: string;
  end: string;
}>;

/** Only provider-generated references and state reach the model. */
export function publicBooking(booking: CossBooking): CossBookingView {
  return {
    reference: booking.id,
    status: booking.status,
    confirmed: booking.status === "confirmed",
    title: booking.title,
    start: booking.start,
    end: booking.end,
  };
}

function readSchema<T>(schema: z.ZodType<T>, value: unknown, code: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new CossError({
      status: 503,
      code,
      message: "COSS returned an unexpected response shape",
      requestId: null,
      transient: true,
    });
  }
  return parsed.data;
}

function assertInstant(value: string, field: string): void {
  if (!Number.isFinite(Date.parse(value))) {
    throw new ValidationError(`${field} must be an ISO 8601 instant`);
  }
}

function primaryAttendee(booking: CossBooking) {
  return booking.attendees.find((attendee) => attendee.role === "attendee") ?? booking.attendees[0];
}

/**
 * Minimal server-side ownership binding. It is a verified identity check, not a
 * booking record: COSS remains authoritative for times, state and availability.
 */
export type VerifiedBookingIdentity = Readonly<{
  tenantId: string;
  botId: string;
  /** Opaque, server-derived key for the authenticated customer or channel. */
  subject: string;
  conversationId: string;
}>;

export type BookingOwnerBinding = Readonly<{
  tenantId: string;
  botId: string;
  bookingId: string;
  attendeeUid: string;
  subject: string;
}>;

export interface BookingOwnership {
  bind(input: BookingOwnerBinding): Promise<void>;
  find(input: Pick<BookingOwnerBinding, "tenantId" | "botId" | "bookingId">): Promise<BookingOwnerBinding | null>;
}

export function createInMemoryBookingOwnership(): BookingOwnership {
  const bindings = new Map<string, BookingOwnerBinding>();
  const key = (input: Pick<BookingOwnerBinding, "tenantId" | "botId" | "bookingId">) =>
    `${input.tenantId}\u001f${input.botId}\u001f${input.bookingId}`;
  return {
    async bind(input) {
      const previous = bindings.get(key(input));
      if (previous && previous.subject !== input.subject) {
        throw new ForbiddenError("Booking reference is not owned by this customer");
      }
      bindings.set(key(input), { ...input });
    },
    async find(input) {
      const found = bindings.get(key(input));
      return found ? { ...found } : null;
    },
  };
}

const disabledNotifications = {
  confirmed: { email_attendee: false, email_host: false, sms_attendee: false },
  pending_approval: { email_attendee: false, email_host: false, sms_attendee: false },
  rescheduled: { email_attendee: false, email_host: false, sms_attendee: false },
  cancelled: { email_attendee: false, email_host: false, sms_attendee: false },
  declined: { email_attendee: false, email_host: false, sms_attendee: false },
  reminder: { email_attendee: false, email_host: false, sms_attendee: false },
} as const;

export function bookingReminderPrompt(reference: string): string {
  return (
    `Send the booking reminder for COSS reference ${reference}. ` +
    "Before sending, re-read the booking and confirm it is still confirmed and owned by the " +
    "eligible customer. If it was cancelled or rescheduled, do not send this reminder."
  );
}

export function createCossBookingAdapter(input: {
  config: CossConfig;
  requester: CossRequester;
  ownership: BookingOwnership;
  clock?: { now(): Date };
}) {
  const config = parseCossConfig(input.config);
  const { request } = input.requester;
  const ownership = input.ownership;
  const now = () => input.clock?.now() ?? new Date();

  const scopeOf = (identity: VerifiedBookingIdentity): BotScope => ({
    tenantId: identity.tenantId,
    botId: identity.botId,
  });

  const requireOwnedBooking = async (
    bookingId: string,
    identity: VerifiedBookingIdentity,
  ): Promise<CossBooking> => {
    const binding = await ownership.find({ ...scopeOf(identity), bookingId });
    if (!binding || binding.subject !== identity.subject) {
      throw new ForbiddenError("Booking reference is not owned by this customer");
    }
    const raw = await request<unknown>({
      method: "GET",
      path: `/bookings/${pathSegment(bookingId)}`,
    });
    const booking = readSchema(bookingSchema, raw, "invalid_booking");
    if (primaryAttendee(booking)?.uid !== binding.attendeeUid) {
      throw new ForbiddenError("Booking reference is not owned by this customer");
    }
    return booking;
  };

  const isAlreadyExists = (error: unknown) =>
    error instanceof CossError &&
    (error.status === 409 ||
      error.code === "already_exists" ||
      error.code === "conflict" ||
      /already exists/i.test(error.message));

  return {
    /** Create the host, working-hours schedule and event type for this bot. */
    async configure() {
      try {
        await request<unknown>({
          method: "POST",
          path: "/hosts",
          body: { uid: config.host, name: config.hostName, time_zone: config.timeZone },
          idempotencyKey: cossIdempotencyKey("host", config.host),
        });
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
      }

      let schedule: unknown;
      try {
        schedule = await request<unknown>({
          method: "POST",
          path: `/hosts/${pathSegment(config.host)}/schedules`,
          body: {
            name: "agent-platform-working-hours",
            is_default: true,
            rules: config.workingHours,
            overrides: [],
          },
          idempotencyKey: cossIdempotencyKey("schedule", config.host),
        });
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
        const list = readSchema(
          z.object({ data: z.array(z.object({ id: z.string(), is_default: z.boolean().optional() }).passthrough()) }).passthrough(),
          await request<unknown>({ method: "GET", path: `/hosts/${pathSegment(config.host)}/schedules` }),
          "invalid_schedule_list",
        );
        schedule = list.data.find((item) => item.is_default) ?? list.data[0] ?? null;
      }
      const scheduleId = z
        .object({ id: z.string() })
        .passthrough()
        .safeParse(schedule);
      if (!scheduleId.success) {
        throw new CossError({
          status: 503,
          code: "invalid_schedule",
          message: "COSS did not return a schedule id",
          requestId: null,
          transient: true,
        });
      }
      await request<unknown>({
        method: "PATCH",
        path: "/settings",
        body: { notifications: disabledNotifications, reminders: [] },
        idempotencyKey: cossIdempotencyKey("settings", config.host),
      });
      try {
        await request<unknown>({
          method: "POST",
          path: "/event_types",
          body: {
            uid: config.eventType,
            title: config.eventTitle,
            duration_minutes: config.durationMinutes,
            hosts: [{ host: config.host }],
            notifications: disabledNotifications,
            reminders: [],
          },
          idempotencyKey: cossIdempotencyKey("event_type", config.host, config.eventType),
        });
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
      }
      return { host: config.host, eventType: config.eventType, scheduleId: scheduleId.data.id };
    },

    async listSlots(input: { start: string; end: string; host?: string }): Promise<CossSlot[]> {
      assertInstant(input.start, "start");
      assertInstant(input.end, "end");
      if (Date.parse(input.start) >= Date.parse(input.end)) {
        throw new ValidationError("start must be before end");
      }
      const raw = await request<unknown>({
        method: "GET",
        path: `/event_types/${pathSegment(config.eventType)}/slots`,
        query: { start: input.start, end: input.end, host: input.host },
      });
      return readSchema(slotListSchema, raw, "invalid_slots").data;
    },

    async explainSlot(input: { start: string }) {
      assertInstant(input.start, "start");
      const raw = await request<unknown>({
        method: "GET",
        path: `/event_types/${pathSegment(config.eventType)}/slots/explain`,
        query: { start: input.start },
      });
      return readSchema(slotExplanationSchema, raw, "invalid_slot_explanation");
    },

    async setSimulatedBusy(input: {
      intervals: ReadonlyArray<Readonly<{ start: string; end: string }>>;
    }) {
      for (const interval of input.intervals) {
        assertInstant(interval.start, "interval.start");
        assertInstant(interval.end, "interval.end");
        if (Date.parse(interval.start) >= Date.parse(interval.end)) {
          throw new ValidationError("Busy intervals must end after they start");
        }
      }
      await request<unknown>({
        method: "PUT",
        path: `/hosts/${pathSegment(config.host)}/simulated_busy`,
        body: { intervals: input.intervals },
      });
    },

    async addScheduleOverride(input: {
      scheduleId: string;
      date: string;
      ranges: ReadonlyArray<Readonly<{ start: string; end: string }>>;
    }) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
        throw new ValidationError("Override date must be YYYY-MM-DD in the host's time zone");
      }
      const path = `/hosts/${pathSegment(config.host)}/schedules/${pathSegment(input.scheduleId)}`;
      const current = readSchema(
        z
          .object({
            rules: z.array(z.unknown()),
            overrides: z.array(z.unknown()),
          })
          .passthrough(),
        await request<unknown>({ method: "GET", path }),
        "invalid_schedule",
      );
      const overrides = [
        ...current.overrides.filter(
          (override) =>
            !(
              typeof override === "object" &&
              override !== null &&
              "date" in override &&
              override.date === input.date
            ),
        ),
        { date: input.date, ranges: input.ranges },
      ];
      await request<unknown>({
        method: "PUT",
        path,
        body: { rules: current.rules, overrides },
        idempotencyKey: cossIdempotencyKey("override", config.host, input.scheduleId, input.date),
      });
    },

    async createOutOfOffice(input: {
      start: string;
      end: string;
      reason?: string;
      externalId?: string;
    }) {
      assertInstant(input.start, "start");
      assertInstant(input.end, "end");
      if (Date.parse(input.start) >= Date.parse(input.end)) {
        throw new ValidationError("Out-of-office intervals must end after they start");
      }
      const raw = await request<unknown>({
        method: input.externalId ? "PUT" : "POST",
        path: input.externalId
          ? `/out_of_office/by_external_id/${pathSegment(input.externalId)}`
          : "/out_of_office",
        body: {
          host: config.host,
          start: input.start,
          end: input.end,
          reason: input.reason ?? "other",
          existing_bookings: "keep",
          external_id: input.externalId,
        },
        idempotencyKey: cossIdempotencyKey(
          "out_of_office",
          config.host,
          input.externalId ?? `${input.start}:${input.end}`,
        ),
      });
      return readSchema(outOfOfficeSchema, raw, "invalid_out_of_office");
    },

    async outOfOfficeConflicts(input: { outOfOfficeId: string }) {
      const raw = await request<unknown>({
        method: "GET",
        path: `/out_of_office/${pathSegment(input.outOfOfficeId)}/conflicts`,
      });
      return readSchema(conflictListSchema, raw, "invalid_conflicts").data;
    },

    async createBooking(input: {
      identity: VerifiedBookingIdentity;
      start: string;
      attendee: { name: string; email: string; timeZone: string };
    }): Promise<CossBookingView> {
      assertInstant(input.start, "start");
      const attendeeUid = `platform_${fingerprint(
        input.identity.tenantId,
        input.identity.botId,
        input.identity.subject,
      )}`;
      const raw = await request<unknown>({
        method: "POST",
        path: "/bookings",
        body: {
          event_type: config.eventType,
          start: input.start,
          attendee: {
            uid: attendeeUid,
            name: input.attendee.name,
            email: input.attendee.email,
            time_zone: input.attendee.timeZone,
          },
        },
        idempotencyKey: cossIdempotencyKey(
          "booking",
          config.eventType,
          input.start,
          attendeeUid,
          input.identity.conversationId,
        ),
      });
      const booking = readSchema(bookingSchema, raw, "invalid_booking");
      if (primaryAttendee(booking)?.uid !== attendeeUid) {
        throw new CossError({
          status: 503,
          code: "booking_identity_mismatch",
          message: "COSS did not return the authenticated attendee identity",
          requestId: null,
          transient: false,
        });
      }
      await ownership.bind({
        ...scopeOf(input.identity),
        bookingId: booking.id,
        attendeeUid,
        subject: input.identity.subject,
      });
      return publicBooking(booking);
    },

    async getOwnedBooking(input: {
      bookingId: string;
      identity: VerifiedBookingIdentity;
    }): Promise<CossBookingView> {
      return publicBooking(await requireOwnedBooking(input.bookingId, input.identity));
    },

    /** Check availability again before a change; a stale target never moves the booking. */
    async rescheduleBooking(input: {
      bookingId: string;
      identity: VerifiedBookingIdentity;
      start: string;
    }): Promise<CossBookingView> {
      const booking = await requireOwnedBooking(input.bookingId, input.identity);
      if (booking.status !== "confirmed") {
        throw new ConflictError("Only a confirmed booking can be rescheduled");
      }
      const explanation = await this.explainSlot({ start: input.start });
      if (!explanation.available) {
        throw new ConflictError(`The requested time is unavailable: ${explanation.reason ?? "busy"}`);
      }
      const raw = await request<unknown>({
        method: "POST",
        path: `/bookings/${pathSegment(input.bookingId)}/reschedule`,
        body: { start: input.start },
        idempotencyKey: cossIdempotencyKey(
          "reschedule",
          input.bookingId,
          input.start,
          input.identity.subject,
        ),
      });
      return publicBooking(readSchema(bookingSchema, raw, "invalid_booking"));
    },

    async cancelBooking(input: {
      bookingId: string;
      identity: VerifiedBookingIdentity;
      reason?: string;
    }): Promise<CossBookingView> {
      await requireOwnedBooking(input.bookingId, input.identity);
      const raw = await request<unknown>({
        method: "POST",
        path: `/bookings/${pathSegment(input.bookingId)}/cancel`,
        body: { reason: input.reason },
        idempotencyKey: cossIdempotencyKey("cancel", input.bookingId, input.identity.subject),
      });
      return publicBooking(readSchema(bookingSchema, raw, "invalid_booking"));
    },

    async markNoShow(input: {
      bookingId: string;
      identity: VerifiedBookingIdentity;
    }): Promise<CossBookingView> {
      await requireOwnedBooking(input.bookingId, input.identity);
      const raw = await request<unknown>({
        method: "POST",
        path: `/bookings/${pathSegment(input.bookingId)}/no_show`,
        idempotencyKey: cossIdempotencyKey("no_show", input.bookingId, input.identity.subject),
      });
      return publicBooking(readSchema(bookingSchema, raw, "invalid_booking"));
    },

    async bookingEvents(input: { bookingId: string; identity: VerifiedBookingIdentity }) {
      await requireOwnedBooking(input.bookingId, input.identity);
      const raw = await request<unknown>({
        method: "GET",
        path: `/bookings/${pathSegment(input.bookingId)}/events`,
      });
      return readSchema(eventListSchema, raw, "invalid_events").data;
    },

    async bookingNotifications(input: { bookingId: string; identity: VerifiedBookingIdentity }) {
      await requireOwnedBooking(input.bookingId, input.identity);
      const raw = await request<unknown>({
        method: "GET",
        path: `/bookings/${pathSegment(input.bookingId)}/notifications`,
      });
      return readSchema(notificationListSchema, raw, "invalid_notifications").data;
    },

    /**
     * When the provider removes availability, return affected bookings and
     * alternatives for the existing notification workflow. It never moves or
     * cancels a booking by itself.
     */
    async planUnavailabilityResponse(input: {
      outOfOfficeId: string;
      identity: VerifiedBookingIdentity;
      windowStart: string;
      windowEnd: string;
    }) {
      const conflicts = await this.outOfOfficeConflicts({
        outOfOfficeId: input.outOfOfficeId,
      });
      const affected: { booking: CossBookingView; start: string; end: string }[] = [];
      for (const conflict of conflicts) {
        if (conflict.status !== "confirmed") continue;
        const binding = await ownership.find({ ...scopeOf(input.identity), bookingId: conflict.booking });
        if (!binding || binding.subject !== input.identity.subject) continue;
        const booking = await this.getOwnedBooking({
          bookingId: conflict.booking,
          identity: input.identity,
        });
        affected.push({ booking, start: conflict.start, end: conflict.end });
      }
      const alternatives = await this.listSlots({
        start: input.windowStart,
        end: input.windowEnd,
      });
      const notices = affected.map(({ booking, start }) => ({
        conversationId: input.identity.conversationId,
        bookingReference: booking.reference,
        body:
          `Your booking ${booking.reference} at ${start} is affected by a change in availability. ` +
          `Please choose one of these alternative times: ${
            alternatives.map((slot) => slot.start).join(", ") || "no times are currently available"
          }.`,
      }));
      return { affected, alternatives, notices };
    },

    /** AgentPlatform-owned reminder; COSS notifications are disabled in configure(). */
    async scheduleReminder(input: {
      scope: BotScope;
      scheduler: Pick<SchedulerService, "create">;
      booking: CossBookingView;
      minutesBefore?: number;
      prompt?: string;
      at?: Date;
    }) {
      const minutes = input.minutesBefore ?? config.reminderMinutesBefore;
      const at = input.at ?? now();
      const runAt = new Date(Date.parse(input.booking.start) - minutes * 60_000);
      if (!Number.isFinite(runAt.getTime()) || runAt.getTime() <= at.getTime()) {
        throw new ValidationError("The reminder time must be in the future");
      }
      return input.scheduler.create(
        input.scope,
        {
          kind: "once",
          timezone: config.timeZone,
          runAt,
          prompt: input.prompt ?? bookingReminderPrompt(input.booking.reference),
        },
        at,
      );
    },

    /** Re-read authoritative state before a durable reminder is delivered. */
    async verifyReminderEligibility(input: {
      bookingId: string;
      identity: VerifiedBookingIdentity;
      at?: Date;
    }) {
      const booking = await this.getOwnedBooking({
        bookingId: input.bookingId,
        identity: input.identity,
      });
      const at = (input.at ?? now()).getTime();
      const eligible =
        booking.confirmed && Date.parse(booking.start) > at && at >= Date.parse(booking.start) - config.reminderMinutesBefore * 60_000;
      return {
        eligible,
        booking,
        reason: booking.confirmed
          ? eligible
            ? "due"
            : "outside_reminder_window"
          : "booking_not_confirmed",
      };
    },
  };
}

export type CossBookingAdapter = ReturnType<typeof createCossBookingAdapter>;
