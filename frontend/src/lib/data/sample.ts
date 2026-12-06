import "server-only";

import type { ISODateTime } from "@/lib/domain/common";
import { SAMPLE_NOW } from "@/lib/mock/clock";

/**
 * Data-access layer: the ONLY module path UI code may read data from (ESLint enforces that
 * app and component code never imports `@/lib/mock`). Every function is async and returns
 * JSON-compatible domain records, so each can later call a real API with the same signature.
 *
 * Under Next.js Cache Components these functions resolve immediately from in-memory records,
 * so pages stay statically prerendered. When a function starts doing real I/O, give it
 * `'use cache'` + `cacheLife()` (or render its consumer inside <Suspense>).
 */

export type DataSnapshot = {
  /** "sample" until real integrations replace the mock records. */
  source: "sample";
  /** The moment the data describes; drives every "today" / "delayed" calculation. */
  asOf: ISODateTime;
};

export async function getDataSnapshot(): Promise<DataSnapshot> {
  return { source: "sample", asOf: SAMPLE_NOW };
}

/** An independent deep copy: callers can never mutate the shared sample records. */
export function copy<T>(value: T): T {
  return structuredClone(value);
}

/** Copy of the record with this ID, or null when it does not exist. */
export function findCopy<T extends { id: string }>(records: readonly T[], id: string): T | null {
  const record = records.find((r) => r.id === id);
  return record ? copy(record) : null;
}
