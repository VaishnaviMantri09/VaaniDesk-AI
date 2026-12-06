import type { ISODateTime } from "@/lib/domain/common";

/**
 * Business-time helpers. All are pure: they never read the current time. "Now" is always passed
 * in (the sample clock today, a request-time value later), which keeps rendering deterministic
 * and compatible with Next.js Cache Components prerendering.
 */

/** Business dates ("today", "due today") are calendar days in the workspace's time zone. */
export const BUSINESS_TIME_ZONE = "Asia/Kolkata";

export function toEpochMs(value: ISODateTime): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new RangeError(`Invalid ISO timestamp: ${value}`);
  return ms;
}

export function isBefore(a: ISODateTime, b: ISODateTime): boolean {
  return toEpochMs(a) < toEpochMs(b);
}

const businessDayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Calendar day of a timestamp in the business time zone, as "YYYY-MM-DD". */
export function businessDay(value: ISODateTime): string {
  const parts = businessDayFormat.formatToParts(toEpochMs(value));
  const part = (type: "year" | "month" | "day") => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function isSameBusinessDay(a: ISODateTime, b: ISODateTime): boolean {
  return businessDay(a) === businessDay(b);
}
