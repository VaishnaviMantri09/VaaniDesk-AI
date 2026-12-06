"use client";

import type { ReactNode } from "react";

import { SimulationSessionProvider } from "@/components/simulation/simulation-session";
import type { StockAdjustmentLedger } from "@/lib/domain/inventory";

/*
 * The Milestone 5 stock-adjustment API, unchanged. Since Milestone 6 the stock ledger lives in the
 * shared simulation session (components/simulation/simulation-session.tsx), next to the
 * independent dispatch-change ledger; these exports keep every existing import working.
 */
export { useAdjustedProducts, useStockAdjustments } from "@/components/simulation/simulation-session";

/** A simulation session that starts with these stock adjustments. For tests and previews; the app mounts SimulationSessionProvider. */
export function StockAdjustmentsProvider({
  children,
  initialLedger = [],
}: {
  children: ReactNode;
  initialLedger?: StockAdjustmentLedger;
}) {
  return <SimulationSessionProvider initialStockLedger={initialLedger}>{children}</SimulationSessionProvider>;
}
