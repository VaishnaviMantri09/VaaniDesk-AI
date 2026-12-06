import "server-only";

import { listSessions } from "@/lib/data/assistant";
import { listCustomers } from "@/lib/data/customers";
import { listDispatches } from "@/lib/data/dispatches";
import { listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { listEscalations } from "@/lib/data/supervisor";
import { listTickets } from "@/lib/data/tickets";
import { type DashboardSummary, summarizeDashboard } from "@/lib/domain/dashboard";

/**
 * Dashboard figures, derived from the same list functions the module pages use. When those
 * functions move to real APIs the dashboard follows automatically (or this can call a backend
 * summary endpoint instead, keeping the same return type).
 */
export async function getDashboardSummary(): Promise<DashboardSummary> {
  const [snapshot, products, dispatches, tickets, escalations, sessions, customers] = await Promise.all([
    getDataSnapshot(),
    listProducts(),
    listDispatches(),
    listTickets(),
    listEscalations(),
    listSessions(),
    listCustomers(),
  ]);
  return summarizeDashboard({ products, dispatches, tickets, escalations, sessions, customers }, snapshot.asOf);
}
