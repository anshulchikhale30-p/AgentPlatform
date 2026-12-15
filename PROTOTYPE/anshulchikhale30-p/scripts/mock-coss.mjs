// Local COSS Scheduling emulator for deterministic tests and clearly labeled
// local evidence. It is not COSS: no emails, SMS, charges or real notifications
// are sent, and every record lives only in this process.
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PREFIX = "/v1/scheduling";

function emptyState() {
  return {
    hosts: new Map(),
    schedules: new Map(),
    eventTypes: new Map(),
    bookings: new Map(),
    events: new Map(),
    notifications: new Map(),
    simulatedBusy: new Map(),
    outOfOffice: new Map(),
    idempotency: new Map(),
    settings: { notifications: null, reminders: null },
    sequence: 0,
  };
}

function nextId(state, prefix) {
  state.sequence += 1;
  return `${prefix}_mock_${String(state.sequence).padStart(6, "0")}`;
}

function nowIso() {
  return new Date().toISOString();
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "x-request-id": `req_mock_${status}`,
    "coss-version": "2026-10-10",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function fail(res, status, code, message) {
  send(res, status, {
    error: {
      type:
        status === 401
          ? "authentication_error"
          : status === 429
            ? "rate_limit_error"
            : status >= 500
              ? "api_error"
              : "invalid_request_error",
      code,
      message,
      request_id: `req_mock_${status}`,
    },
  });
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("invalid_json");
  }
}

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function minuteOfTime(value) {
  const match = /^([01][0-9]|2[0-4]):([0-5][0-9])$/.exec(value ?? "");
  if (!match) return Number.NaN;
  return Number(match[1]) * 60 + Number(match[2]);
}

function localParts(instant, timeZone) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(new Date(instant)).map((part) => [part.type, part.value]),
  );
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}`;
  return { weekday: weekdays[parts.weekday] ?? 0, date, time, minute: minuteOfTime(time) };
}

function overlaps(aStart, aEnd, bStart, bEnd) {
  return Date.parse(aStart) < Date.parse(bEnd) && Date.parse(bEnd ?? bStart) > 0 && Date.parse(bStart) < Date.parse(aEnd);
}

function bookingBlocks(booking, start, end) {
  if (booking.status !== "confirmed") return false;
  return Date.parse(booking.start) < Date.parse(end) && Date.parse(start) < Date.parse(booking.end);
}

function availabilityReason(state, eventType, host, start, durationMinutes) {
  const schedule = [...state.schedules.values()].find(
    (candidate) => candidate.host === host && candidate.is_default,
  );
  if (!schedule) return "outside_availability";
  const end = new Date(Date.parse(start) + durationMinutes * 60_000).toISOString();
  const local = localParts(start, schedule.time_zone);
  const rule = schedule.rules.find(
    (candidate) =>
      candidate.days.includes(local.weekday) &&
      local.minute >= minuteOfTime(candidate.start) &&
      local.minute + durationMinutes <= minuteOfTime(candidate.end),
  );
  if (!rule) return "outside_availability";
  const override = schedule.overrides.find((candidate) => candidate.date === local.date);
  if (override) {
    const allowed = override.ranges.some(
      (range) =>
        local.minute >= minuteOfTime(range.start) &&
        local.minute + durationMinutes <= minuteOfTime(range.end),
    );
    if (!allowed) return "out_of_office";
  }
  const busy = state.simulatedBusy.get(host) ?? [];
  if (busy.some((interval) => overlaps(start, end, interval.start, interval.end))) {
    return "host_busy";
  }
  if ([...state.bookings.values()].some((booking) => booking.hosts.includes(host) && bookingBlocks(booking, start, end))) {
    return "already_claimed";
  }
  return null;
}

function listSlots(state, eventType, start, end, host) {
  const targetHost = host ?? eventType.hosts[0]?.host;
  const slots = [];
  const stepMs = (eventType.step_minutes ?? eventType.duration_minutes) * 60_000;
  const durationMs = eventType.duration_minutes * 60_000;
  const limit = Date.parse(end);
  for (let at = Date.parse(start); at + durationMs <= limit; at += stepMs) {
    const slotStart = new Date(at).toISOString();
    const slotEnd = new Date(at + durationMs).toISOString();
    const reason = availabilityReason(state, eventType, targetHost, slotStart, eventType.duration_minutes);
    if (reason === null) {
      slots.push({ start: slotStart, end: slotEnd, hosts: [targetHost], seats_left: null });
    }
  }
  return slots;
}

function pushEvent(state, bookingId, type, actorKind = "api_key") {
  const list = state.events.get(bookingId) ?? [];
  list.push({
    object: "scheduling.booking_event",
    id: nextId(state, "bev"),
    sequence: list.length + 1,
    type,
    actor: { kind: actorKind, id: "api_key_mock" },
    details: {},
    occurred_at: nowIso(),
  });
  state.events.set(bookingId, list);
}

function bookingFrom(state, eventType, body) {
  const start = body.start;
  const end = new Date(Date.parse(start) + eventType.duration_minutes * 60_000).toISOString();
  const id = nextId(state, "book");
  return {
    object: "scheduling.booking",
    id,
    event_type: eventType.uid ?? eventType.id,
    status: "confirmed",
    title: eventType.title,
    start,
    end,
    hosts: eventType.hosts.map((entry) => entry.host),
    attendees: [
      {
        id: nextId(state, "att"),
        role: "attendee",
        uid: body.attendee?.uid ?? null,
        name: body.attendee?.name ?? null,
        email: body.attendee?.email ?? null,
        time_zone: body.attendee?.time_zone ?? eventType.grid_time_zone ?? "UTC",
      },
    ],
    created_at: nowIso(),
    updated_at: nowIso(),
  };
}

async function handle(request, state) {
  const url = new URL(request.url, "http://mock.local");
  const path = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : url.pathname;
  const method = request.method ?? "GET";

  const authorization = request.headers.authorization ?? "";
  if (!/^Bearer\s+\S+/.test(authorization)) {
    failResponse(401, "invalid_api_key", "A bearer API key is required");
    return { status: 401, body: errorBody(401, "invalid_api_key", "A bearer API key is required") };
  }
  const injected = request.headers["x-mock-coss-failure"];
  if (injected === "invalid_api_key") {
    return { status: 401, body: errorBody(401, "invalid_api_key", "The sandbox key was revoked") };
  }
  if (injected === "rate_limit") {
    return { status: 429, body: errorBody(429, "rate_limit_exceeded", "Too many local requests") };
  }
  if (injected === "timeout") {
    return { status: 503, body: errorBody(503, "api_error", "Simulated upstream timeout") };
  }

  const idempotencyKey = request.headers["idempotency-key"];
  const body = ["GET", "DELETE"].includes(method) ? undefined : await readJson(request);
  if (idempotencyKey && body !== undefined) {
    const previous = state.idempotency.get(idempotencyKey);
    if (previous && previous.path !== `${method} ${path}`) {
      return { status: 409, body: errorBody(409, "idempotency_error", "Key reused for another operation") };
    }
    if (previous) return previous.result;
  }
  const remember = (result) => {
    if (idempotencyKey && body !== undefined) {
      state.idempotency.set(idempotencyKey, { path: `${method} ${path}`, result });
    }
    return result;
  };

  function errorBody(status, code, message) {
    return {
      error: { type: "invalid_request_error", code, message, request_id: `req_mock_${status}` },
    };
  }
  function failResponse(status, code, message) {
    return errorBody(status, code, message);
  }
  const ok = (status, payload) => ({ status, body: payload });

  if (path === "/hosts" && method === "POST") {
    const uid = body.uid;
    if (!uid || !body.name || !body.time_zone) {
      return ok(400, errorBody(400, "validation_error", "uid, name and time_zone are required"));
    }
    const existing = state.hosts.get(uid);
    if (existing) return remember(ok(201, existing));
    const host = {
      object: "scheduling.host",
      id: nextId(state, "host"),
      uid,
      name: body.name,
      time_zone: body.time_zone,
      status: "active",
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    state.hosts.set(uid, host);
    state.hosts.set(host.id, host);
    return remember(ok(201, host));
  }

  const scheduleMatch = /^\/hosts\/([^/]+)\/schedules(?:\/([^/]+))?$/.exec(path);
  if (scheduleMatch) {
    const host = decode(scheduleMatch[1]);
    const scheduleId = scheduleMatch[2] ? decode(scheduleMatch[2]) : null;
    if (method === "POST" && !scheduleId) {
      const id = nextId(state, "sched");
      const schedule = {
        object: "scheduling.schedule",
        id,
        host,
        name: body.name ?? "schedule",
        time_zone: state.hosts.get(host)?.time_zone ?? "UTC",
        is_default: body.is_default ?? true,
        rules: body.rules ?? [],
        overrides: body.overrides ?? [],
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      state.schedules.set(id, schedule);
      return remember(ok(201, schedule));
    }
    const schedule = scheduleId ? state.schedules.get(scheduleId) : null;
    if (!schedule) return ok(404, errorBody(404, "not_found", "Schedule not found"));
    if (method === "GET") return ok(200, schedule);
    if (method === "PUT") {
      schedule.rules = body.rules ?? schedule.rules;
      schedule.overrides = body.overrides ?? schedule.overrides;
      schedule.updated_at = nowIso();
      return remember(ok(200, schedule));
    }
  }

  const busyMatch = /^\/hosts\/([^/]+)\/simulated_busy$/.exec(path);
  if (busyMatch && method === "PUT") {
    state.simulatedBusy.set(decode(busyMatch[1]), body.intervals ?? []);
    return ok(200, { object: "scheduling.simulated_busy", intervals: body.intervals ?? [] });
  }

  if (path === "/event_types" && method === "POST") {
    const uid = body.uid;
    if (!uid || !body.title || !body.duration_minutes) {
      return ok(400, errorBody(400, "validation_error", "uid, title and duration_minutes are required"));
    }
    const existing = state.eventTypes.get(uid);
    if (existing) return remember(ok(201, existing));
    const eventType = {
      object: "scheduling.event_type",
      id: nextId(state, "evt"),
      uid,
      title: body.title,
      status: "active",
      duration_minutes: body.duration_minutes,
      step_minutes: body.step_minutes ?? body.duration_minutes,
      grid_time_zone: state.hosts.get(body.hosts?.[0]?.host)?.time_zone ?? "UTC",
      hosts: body.hosts ?? [],
      notifications: body.notifications ?? null,
      reminders: body.reminders ?? null,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    state.eventTypes.set(uid, eventType);
    state.eventTypes.set(eventType.id, eventType);
    return remember(ok(201, eventType));
  }

  const slotsMatch = /^\/event_types\/([^/]+)\/slots(?:\/(explain))?$/.exec(path);
  if (slotsMatch && method === "GET") {
    const eventType = state.eventTypes.get(decode(slotsMatch[1]));
    if (!eventType) return ok(404, errorBody(404, "not_found", "Event type not found"));
    const host = url.searchParams.get("host") ?? undefined;
    if (slotsMatch[2] === "explain") {
      const start = url.searchParams.get("start");
      if (!start) return ok(400, errorBody(400, "validation_error", "start is required"));
      const duration = Number(url.searchParams.get("duration_minutes") ?? eventType.duration_minutes);
      const reason = availabilityReason(state, eventType, host ?? eventType.hosts[0]?.host, start, duration);
      const end = new Date(Date.parse(start) + duration * 60_000).toISOString();
      return ok(200, {
        object: "scheduling.slot_explanation",
        start,
        end,
        available: reason === null,
        reason,
        hosts: [
          {
            host: host ?? eventType.hosts[0]?.host,
            role: "required",
            available: reason === null,
            reason,
          },
        ],
      });
    }
    const start = url.searchParams.get("start");
    const end = url.searchParams.get("end");
    if (!start || !end) return ok(400, errorBody(400, "validation_error", "start and end are required"));
    return ok(200, {
      object: "list",
      data: listSlots(state, eventType, start, end, host),
      has_more: false,
    });
  }

  if (path === "/bookings" && method === "POST") {
    if (!body.event_type || !body.start || !body.attendee?.time_zone) {
      return ok(400, errorBody(400, "validation_error", "event_type, start and attendee are required"));
    }
    const eventType = state.eventTypes.get(body.event_type);
    if (!eventType) return ok(404, errorBody(404, "not_found", "Event type not found"));
    const reason = availabilityReason(
      state,
      eventType,
      body.host ?? eventType.hosts[0]?.host,
      body.start,
      body.duration_minutes ?? eventType.duration_minutes,
    );
    if (reason) {
      return remember(ok(409, errorBody(409, reason, `The requested slot is ${reason}`)));
    }
    const booking = bookingFrom(state, eventType, body);
    state.bookings.set(booking.id, booking);
    state.notifications.set(booking.id, []);
    pushEvent(state, booking.id, "confirmed");
    return remember(ok(201, booking));
  }

  const bookingMatch = /^\/bookings\/([^/]+)(?:\/(reschedule|cancel|events|notifications|no_show))?$/.exec(path);
  if (bookingMatch) {
    const id = decode(bookingMatch[1]);
    const action = bookingMatch[2];
    const booking = state.bookings.get(id);
    if (!booking) return ok(404, errorBody(404, "not_found", "Booking not found"));
    if (!action && method === "GET") return ok(200, booking);
    if (action === "events" && method === "GET") {
      return ok(200, { object: "list", data: state.events.get(id) ?? [], has_more: false });
    }
    if (action === "notifications" && method === "GET") {
      return ok(200, { object: "list", data: state.notifications.get(id) ?? [], has_more: false });
    }
    if (action === "reschedule" && method === "POST") {
      const eventType = state.eventTypes.get(booking.event_type);
      const reason = availabilityReason(
        state,
        eventType,
        booking.hosts[0],
        body.start,
        eventType.duration_minutes,
      );
      if (reason) return remember(ok(409, errorBody(409, reason, `The requested slot is ${reason}`)));
      booking.start = body.start;
      booking.end = new Date(Date.parse(body.start) + eventType.duration_minutes * 60_000).toISOString();
      booking.updated_at = nowIso();
      pushEvent(state, id, "rescheduled");
      return remember(ok(200, booking));
    }
    if (action === "cancel" && method === "POST") {
      if (booking.status !== "confirmed") {
        return ok(409, errorBody(409, "booking_not_confirmed", "Only a confirmed booking can be cancelled"));
      }
      booking.status = "cancelled";
      booking.cancelled_at = nowIso();
      booking.cancellation_reason = body.reason ?? null;
      booking.updated_at = nowIso();
      pushEvent(state, id, "cancelled");
      return remember(ok(200, booking));
    }
    if (action === "no_show" && method === "POST") {
      booking.no_show_at = nowIso();
      booking.updated_at = nowIso();
      pushEvent(state, id, "no_show");
      return remember(ok(200, booking));
    }
  }

  if (path === "/out_of_office" && method === "POST") {
    const entry = {
      object: "scheduling.out_of_office",
      id: nextId(state, "ooo"),
      host: body.host,
      start: body.start,
      end: body.end,
      reason: body.reason ?? "other",
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    state.outOfOffice.set(entry.id, entry);
    return remember(ok(201, entry));
  }

  const externalMatch = /^\/out_of_office\/by_external_id\/([^/]+)$/.exec(path);
  if (externalMatch && method === "PUT") {
    const existing = [...state.outOfOffice.values()].find(
      (entry) => entry.external_id === decode(externalMatch[1]),
    );
    const entry = existing ?? {
      object: "scheduling.out_of_office",
      id: nextId(state, "ooo"),
      external_id: decode(externalMatch[1]),
      created_at: nowIso(),
    };
    Object.assign(entry, {
      host: body.host,
      start: body.start,
      end: body.end,
      reason: body.reason ?? "other",
      updated_at: nowIso(),
    });
    state.outOfOffice.set(entry.id, entry);
    return remember(ok(200, entry));
  }

  const conflictMatch = /^\/out_of_office\/([^/]+)\/conflicts$/.exec(path);
  if (conflictMatch && method === "GET") {
    const entry = state.outOfOffice.get(decode(conflictMatch[1]));
    if (!entry) return ok(404, errorBody(404, "not_found", "Out-of-office entry not found"));
    const data = [...state.bookings.values()]
      .filter((booking) => booking.status === "confirmed" && booking.hosts.includes(entry.host))
      .filter((booking) => overlaps(booking.start, booking.end, entry.start, entry.end))
      .map((booking) => ({
        object: "scheduling.out_of_office_conflict",
        booking: booking.id,
        event_type: booking.event_type,
        title: booking.title,
        status: booking.status,
        start: booking.start,
        end: booking.end,
      }));
    return ok(200, { object: "list", data, has_more: false });
  }

  if (path === "/settings" && method === "PATCH") {
    state.settings.notifications = body.notifications ?? state.settings.notifications;
    state.settings.reminders = body.reminders ?? state.settings.reminders;
    return remember(ok(200, { object: "scheduling.settings", ...state.settings }));
  }
  if (path === "/settings" && method === "GET") {
    return ok(200, { object: "scheduling.settings", ...state.settings });
  }

  return ok(404, errorBody(404, "not_found", `Unknown local COSS route: ${method} ${path}`));
}

export function createMockCossServer() {
  const state = emptyState();
  const server = createServer((req, res) => {
    handle(req, state)
      .then((result) => send(res, result.status, result.body))
      .catch(() => fail(res, 400, "invalid_json", "The request body was not valid JSON"));
  });
  return {
    server,
    state,
    reset() {
      Object.assign(state, emptyState());
    },
    listen(port = 0) {
      return new Promise((accept) => server.listen(port, "127.0.0.1", () => accept(server.address().port)));
    },
    close() {
      return new Promise((accept) => server.close(() => accept()));
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const requestedPort = Number(process.env.PORT ?? 18090);
  const mock = createMockCossServer();
  const port = await mock.listen(requestedPort);
  console.log(`LOCAL COSS EMULATOR ONLY — ${JSON.stringify({ port, note: "No real emails, bookings, charges or notifications" })}`);
}
