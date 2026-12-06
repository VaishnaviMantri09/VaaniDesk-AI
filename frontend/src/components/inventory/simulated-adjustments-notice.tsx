"use client";

import { SimulatedChangesNotice } from "@/components/simulation/simulated-changes-notice";

/**
 * The Milestone 5 notice API, kept for its callers. Since Milestone 6 it is the shared simulated-
 * changes notice: it counts stock adjustments and dispatch status changes, and its one reset clears
 * both. `always` states the stock-adjustment rules up front (the inventory page) before any exist.
 */
export function SimulatedAdjustmentsNotice({ always = false }: { always?: boolean }) {
  return <SimulatedChangesNotice explain={always ? "stock" : undefined} />;
}
