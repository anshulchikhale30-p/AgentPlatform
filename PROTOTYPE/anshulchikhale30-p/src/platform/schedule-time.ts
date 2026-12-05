import { ValidationError } from "./errors.ts";
import type { Schedule } from "./types.ts";

export type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

export function assertTimeZone(timezone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date(0));
  } catch {
    throw new ValidationError(`Unknown IANA timezone: ${timezone}`);
  }
  return timezone;
}

export function zonedParts(date: Date, timezone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const read = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const hour = read("hour") % 24;
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour,
    minute: read("minute"),
    second: read("second"),
  };
}

function offsetMs(date: Date, timezone: string): number {
  const p = zonedParts(date, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Convert a wall-clock time in an IANA zone to the corresponding UTC instant. */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): Date {
  let guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 3; i += 1) {
    const offset = offsetMs(new Date(guess), timezone);
    const next = Date.UTC(year, month - 1, day, hour, minute, 0) - offset;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addDays(year: number, month: number, day: number, delta: number) {
  const d = new Date(Date.UTC(year, month - 1, day + delta));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export type Recurrence = Readonly<{
  kind: Schedule["kind"];
  timezone: string;
  hour: number | null;
  minute: number | null;
  weekday: number | null;
  dayOfMonth: number | null;
  month: number | null;
  intervalSeconds: number | null;
  runAt: Date | null;
}>;

/**
 * Compute the next occurrence strictly after `from`. Calendar recurrences are
 * evaluated in the schedule's IANA timezone so DST transitions keep wall-clock
 * intent, while interval schedules are fixed-duration.
 */
export function nextOccurrence(recurrence: Recurrence, from: Date): Date | null {
  const timezone = assertTimeZone(recurrence.timezone);
  if (recurrence.kind === "event") return null;
  if (recurrence.kind === "once") {
    return recurrence.runAt && recurrence.runAt.getTime() > from.getTime()
      ? recurrence.runAt
      : null;
  }
  if (recurrence.kind === "interval") {
    if (!recurrence.intervalSeconds || recurrence.intervalSeconds < 1) return null;
    return new Date(from.getTime() + recurrence.intervalSeconds * 1000);
  }

  const hour = recurrence.hour ?? 0;
  const minute = recurrence.minute ?? 0;
  const local = zonedParts(from, timezone);
  const start = addDays(local.year, local.month, local.day, -1);
  const horizon = recurrence.kind === "yearly" ? 366 * 9 : 366 * 3;

  for (let i = 0; i <= horizon; i += 1) {
    const candidateDate = addDays(start.year, start.month, start.day, i);
    if (recurrence.kind === "monthly") {
      if (recurrence.dayOfMonth !== candidateDate.day) continue;
      if (recurrence.dayOfMonth > daysInMonth(candidateDate.year, candidateDate.month)) continue;
    }
    if (recurrence.kind === "yearly") {
      if (recurrence.month !== candidateDate.month) continue;
      if (recurrence.dayOfMonth !== candidateDate.day) continue;
      if (recurrence.dayOfMonth! > daysInMonth(candidateDate.year, candidateDate.month)) continue;
    }
    if (recurrence.kind === "weekly") {
      const weekday = new Date(
        Date.UTC(candidateDate.year, candidateDate.month - 1, candidateDate.day),
      ).getUTCDay();
      if (weekday !== recurrence.weekday) continue;
    }
    const candidate = zonedTimeToUtc(
      candidateDate.year,
      candidateDate.month,
      candidateDate.day,
      hour,
      minute,
      timezone,
    );
    if (candidate.getTime() > from.getTime()) return candidate;
  }
  return null;
}

export function recurrenceFromSchedule(schedule: Schedule): Recurrence {
  return {
    kind: schedule.kind,
    timezone: schedule.timezone,
    hour: schedule.hour,
    minute: schedule.minute,
    weekday: schedule.weekday,
    dayOfMonth: schedule.dayOfMonth,
    month: schedule.month,
    intervalSeconds: schedule.intervalSeconds,
    runAt: schedule.runAt,
  };
}
