import type { ISODateTime } from "@/lib/domain/common";
import { BUSINESS_TIME_ZONE, businessDay, toEpochMs } from "@/lib/domain/time";

/*
 * Display formatting. Every formatter pins the time zone explicitly, so output never depends on
 * the server's or the browser's local zone (which would cause hydration mismatches).
 */

const dateTimeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: BUSINESS_TIME_ZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** e.g. "1 Dec 2026, 11:30 IST". */
export function formatDateTime(value: ISODateTime): string {
  return `${dateTimeFormat.format(toEpochMs(value))} IST`;
}

const timeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: BUSINESS_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** A duration in whole minutes: "45 min", "1 h 30 min", "2 d 3 h". */
export function formatDuration(totalMinutes: number): string {
  const minutes = Math.max(0, Math.floor(totalMinutes));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`;
}

/** e.g. "09:12:05" (IST). */
export function formatTime(value: ISODateTime): string {
  return timeFormat.format(toEpochMs(value));
}

const quantityFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** A stock quantity with Indian digit grouping: "1,450", "1,00,000". */
export function formatQuantity(value: number): string {
  return quantityFormat.format(value);
}

const clockFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: BUSINESS_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dayMonthFormat = new Intl.DateTimeFormat("en-IN", { timeZone: BUSINESS_TIME_ZONE, day: "numeric", month: "short" });

/**
 * When something happened, relative to `now` (IST): "Today, 11:05", "Yesterday, 17:40" or
 * "28 Nov, 17:30".
 */
export function formatWhen(value: ISODateTime, now: ISODateTime): string {
  const clock = clockFormat.format(toEpochMs(value));
  const day = businessDay(value);
  if (day === businessDay(now)) return `Today, ${clock}`;
  const yesterday = new Date(`${businessDay(now)}T12:00:00+05:30`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (day === yesterday.toISOString().slice(0, 10)) return `Yesterday, ${clock}`;
  return `${dayMonthFormat.format(toEpochMs(value))}, ${clock}`;
}
