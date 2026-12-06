import { describe, expect, it } from "vitest";

import { formatDateTime, formatDuration, formatQuantity, formatTime, formatWhen } from "@/lib/format";

describe("formatDateTime", () => {
  it("formats in IST regardless of the offset the timestamp is written in", () => {
    expect(formatDateTime("2026-12-01T11:30:00+05:30")).toBe("1 Dec 2026, 11:30 IST");
    expect(formatDateTime("2026-11-30T18:29:00Z")).toBe("30 Nov 2026, 23:59 IST");
    expect(formatDateTime("2026-12-01T00:05:00+05:30")).toBe("1 Dec 2026, 00:05 IST");
  });
});

describe("formatTime", () => {
  it("formats a 24-hour IST time with seconds", () => {
    expect(formatTime("2026-12-01T09:12:05+05:30")).toBe("09:12:05");
    expect(formatTime("2026-11-30T18:29:59Z")).toBe("23:59:59");
  });
});

describe("formatDuration", () => {
  it("uses the largest sensible units", () => {
    expect(formatDuration(0)).toBe("0 min");
    expect(formatDuration(45)).toBe("45 min");
    expect(formatDuration(60)).toBe("1 h");
    expect(formatDuration(90)).toBe("1 h 30 min");
    expect(formatDuration(17 * 60 + 30)).toBe("17 h 30 min");
    expect(formatDuration(25 * 60)).toBe("1 d 1 h");
    expect(formatDuration(48 * 60 + 59)).toBe("2 d");
    expect(formatDuration(-5)).toBe("0 min");
  });
});

describe("formatQuantity", () => {
  it("groups digits the Indian way", () => {
    expect(formatQuantity(0)).toBe("0");
    expect(formatQuantity(640)).toBe("640");
    expect(formatQuantity(1450)).toBe("1,450");
    expect(formatQuantity(100000)).toBe("1,00,000");
    expect(formatQuantity(1234567)).toBe("12,34,567");
  });
});

describe("formatWhen", () => {
  const now = "2026-12-01T11:30:00+05:30";
  it("names today and yesterday by IST calendar day, and other days by date", () => {
    expect(formatWhen("2026-12-01T11:05:00+05:30", now)).toBe("Today, 11:05");
    expect(formatWhen("2026-12-01T00:00:00+05:30", now)).toBe("Today, 00:00");
    expect(formatWhen("2026-11-30T23:59:00+05:30", now)).toBe("Yesterday, 23:59");
    expect(formatWhen("2026-11-30T18:29:00Z", now)).toBe("Yesterday, 23:59");
    expect(formatWhen("2026-11-30T18:30:00Z", now)).toBe("Today, 00:00");
    expect(formatWhen("2026-11-29T17:30:00+05:30", now)).toBe("29 Nov, 17:30");
  });
  it("crosses month and year boundaries", () => {
    expect(formatWhen("2026-11-30T10:00:00+05:30", "2026-12-01T09:00:00+05:30")).toBe("Yesterday, 10:00");
    expect(formatWhen("2026-12-31T22:00:00+05:30", "2027-01-01T08:00:00+05:30")).toBe("Yesterday, 22:00");
  });
});
