import "server-only";

import type { ISODateTime } from "@/lib/domain/common";

/**
 * The fixed "now" of the sample dataset (Tuesday 1 Dec 2026, 11:30 IST).
 *
 * Every sample timestamp is at or before this moment, and every derived figure ("today",
 * "delayed", "due today") is computed against it, never against the real clock. This keeps
 * pages deterministic, tests stable and routes statically prerenderable. The UI states it
 * as "Sample data · as of …".
 */
export const SAMPLE_NOW: ISODateTime = "2026-12-01T11:30:00+05:30";
