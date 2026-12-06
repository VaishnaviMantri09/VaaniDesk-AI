import "server-only";

import { getCustomer } from "@/lib/data/customers";
import { copy, findCopy } from "@/lib/data/sample";
import { listEscalations } from "@/lib/data/supervisor";
import { listTickets } from "@/lib/data/tickets";
import { getTeamMember } from "@/lib/data/workspace";
import type { DispatchId } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import type { Dispatch } from "@/lib/domain/dispatches";
import type { Product } from "@/lib/domain/inventory";
import type { Escalation } from "@/lib/domain/supervisor";
import type { Ticket } from "@/lib/domain/tickets";
import type { TeamMember } from "@/lib/domain/workspace";
import { dispatches } from "@/lib/mock/dispatches";
// Read directly (not through listProducts) because lib/data/inventory already imports this module.
import { products } from "@/lib/mock/products";

/*
 * Read-only, like every data-access function. Simulated status changes never reach this layer:
 * they live in the browser tab's session ledger and are applied on top of these records there.
 */

export async function listDispatches(): Promise<Dispatch[]> {
  return copy(dispatches);
}

export async function getDispatch(id: DispatchId): Promise<Dispatch | null> {
  return findCopy(dispatches, id);
}

export type DispatchDetail = {
  /** The sample record. The browser applies this tab's simulated status changes on top. */
  dispatch: Dispatch;
  /** Null when the customer record is unavailable. */
  customer: Customer | null;
  /** The products on the dispatch's lines, in line order, with sample stock. Unknown IDs are left out. */
  products: Product[];
  /** The delivery team member; null when unassigned or the record is unavailable. */
  assignee: TeamMember | null;
  /** Support tickets that reference the dispatch. */
  tickets: Ticket[];
  /** Escalations raised from the dispatch. */
  escalations: Escalation[];
};

/** A dispatch with the records it refers to and the records that refer to it; null for an unknown ID. */
export async function getDispatchDetail(id: DispatchId): Promise<DispatchDetail | null> {
  const dispatch = await getDispatch(id);
  if (!dispatch) return null;
  const [customer, assignee, tickets, escalations] = await Promise.all([
    getCustomer(dispatch.customerId),
    dispatch.assigneeId === null ? null : getTeamMember(dispatch.assigneeId),
    listTickets(),
    listEscalations(),
  ]);
  return {
    dispatch,
    customer,
    products: dispatch.items.flatMap((item) => findCopy(products, item.productId) ?? []),
    assignee,
    tickets: tickets.filter((t) => t.related.some((ref) => ref.kind === "dispatch" && ref.id === id)),
    escalations: escalations.filter((e) => e.source.kind === "dispatch" && e.source.id === id),
  };
}
