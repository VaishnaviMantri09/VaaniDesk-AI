import { type AssistantSession, type AssistantSummary, summarizeSessions } from "@/lib/domain/assistant";
import {
  type CustomerId,
  type ISODateTime,
  isHighPriority,
  type Priority,
  PRIORITY_RANK,
  type RecordRef,
} from "@/lib/domain/common";
import { type Customer, customerLabel } from "@/lib/domain/customers";
import {
  type Dispatch,
  type DispatchStatus,
  type DispatchSummary,
  isDelayed,
  overdueMinutes,
  summarizeDispatches,
} from "@/lib/domain/dispatches";
import {
  getInventoryAlerts,
  getStockStatus,
  type InventoryAlert,
  type InventorySummary,
  type Product,
  summarizeInventory,
} from "@/lib/domain/inventory";
import {
  type Escalation,
  type EscalationStatus,
  type EscalationSummary,
  isUnresolvedEscalation,
  summarizeEscalations,
} from "@/lib/domain/supervisor";
import {
  isOpenTicket,
  summarizeTickets,
  type Ticket,
  type TicketStatus,
  type TicketSummary,
} from "@/lib/domain/tickets";
import { toEpochMs } from "@/lib/domain/time";

export type DashboardRecords = {
  products: readonly Product[];
  dispatches: readonly Dispatch[];
  tickets: readonly Ticket[];
  escalations: readonly Escalation[];
  sessions: readonly AssistantSession[];
  /** Used only to describe who an attention item concerns. */
  customers: readonly Customer[];
};

/** Defined with the other inventory rules; re-exported so dashboard consumers keep one import. */
export type { InventoryAlert };

export type AttentionReason = "escalation" | "out-of-stock" | "delayed-dispatch" | "priority-ticket";

export type AttentionItem = {
  reason: AttentionReason;
  ref: RecordRef;
  /** Short description of the problem. */
  label: string;
  /** Escalations and tickets: their own priority. Out-of-stock products and delayed dispatches: "high". */
  priority: Priority;
  /** The record's current status. */
  status: EscalationStatus | "out-of-stock" | DispatchStatus | TicketStatus;
  /** Who or what it concerns, e.g. "Bhosale Electrical Works, Pune"; null when that record is unavailable. */
  context: string | null;
  /** Delayed dispatches only: whole minutes past the promised delivery time. */
  overdueMinutes: number | null;
};

export type ActivityKind =
  | "dispatch-delivered"
  | "dispatch-on-the-way"
  | "ticket-opened"
  | "ticket-resolved"
  | "escalation-raised"
  | "escalation-resolved"
  | "escalation-dismissed";

/** Something that happened to a record, read from the record's own timestamps. */
export type ActivityItem = {
  kind: ActivityKind;
  ref: RecordRef;
  /** When it happened (never after the summary's `asOf`). */
  at: ISODateTime;
  /** Plain description: "SO-0422 delivered in Pune", a ticket's subject or an escalation's reason. */
  label: string;
  /** Who or what it concerns; null when that record is unavailable. */
  context: string | null;
};

/** The most recent events kept per source. The dashboard shows the newest few across all sources. */
export const ACTIVITY_PER_SOURCE = 5;

/**
 * Every figure is derived from the records, using the same summary functions the module pages
 * use, so the dashboard can never disagree with a module. Nothing here is stored or hardcoded.
 */
export type DashboardSummary = {
  asOf: ISODateTime;
  inventory: InventorySummary & { alerts: InventoryAlert[] };
  dispatches: DispatchSummary;
  tickets: TicketSummary;
  escalations: EscalationSummary;
  assistant: AssistantSummary;
  /**
   * Ranked groups: unresolved escalations, out-of-stock products, delayed dispatches, open
   * high-or-urgent tickets. Within a group: highest priority first, then oldest / most overdue.
   * The UI renders this order as-is.
   */
  attention: AttentionItem[];
  /**
   * Recent events, grouped by the records they come from so each with* recomposition replaces only
   * its own group. Each group: newest first, at most ACTIVITY_PER_SOURCE, none after `asOf`.
   * recentActivity merges them.
   */
  activity: { dispatches: ActivityItem[]; tickets: ActivityItem[]; escalations: ActivityItem[] };
};

const byTime = (a: ISODateTime, b: ISODateTime) => toEpochMs(a) - toEpochMs(b);

/** Attention groups, most pressing first. summarizeDashboard and every with* recomposition follow it. */
const ATTENTION_ORDER: readonly AttentionReason[] = ["escalation", "out-of-stock", "delayed-dispatch", "priority-ticket"];

/** Out-of-stock products as attention items, by SKU. The only attention group derived from products. */
function outOfStockAttention(products: readonly Product[]): AttentionItem[] {
  return products
    .filter((p) => getStockStatus(p) === "out-of-stock")
    .sort((a, b) => a.sku.localeCompare(b.sku))
    .map(
      (p): AttentionItem => ({
        reason: "out-of-stock",
        ref: { kind: "product", id: p.id },
        label: p.name,
        priority: "high",
        status: "out-of-stock",
        context: `SKU ${p.sku} · reorder level ${p.reorderLevel} ${p.unit}`,
        overdueMinutes: null,
      }),
    );
}

function inventorySection(products: readonly Product[]): DashboardSummary["inventory"] {
  return { ...summarizeInventory(products), alerts: getInventoryAlerts(products) };
}

/**
 * Delayed dispatches as attention items, most overdue first. The only attention group derived from
 * dispatch statuses (escalation context reads a dispatch's customer, which a status never changes).
 */
function delayedDispatchAttention(dispatches: readonly Dispatch[], customers: readonly Customer[], now: ISODateTime): AttentionItem[] {
  const byId = new Map(customers.map((c) => [c.id, c]));
  return dispatches
    .filter((d) => isDelayed(d, now))
    .sort((a, b) => byTime(a.expectedBy, b.expectedBy))
    .map((d): AttentionItem => {
      const customer = byId.get(d.customerId);
      return {
        reason: "delayed-dispatch",
        ref: { kind: "dispatch", id: d.id },
        label: `${d.orderRef} to ${d.destination.city}`,
        priority: "high",
        status: d.status,
        context: customer ? customerLabel(customer) : null,
        overdueMinutes: overdueMinutes(d, now),
      };
    });
}

const byPriorityThenAge = (a: { priority: Priority; createdAt: ISODateTime }, b: { priority: Priority; createdAt: ISODateTime }) =>
  PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] || byTime(a.createdAt, b.createdAt);

/**
 * Open high-or-urgent tickets as attention items: highest priority first, then oldest. The only
 * attention group derived from ticket status, priority or owner (escalation context reads a ticket's
 * customer, which no ticket update changes).
 */
function priorityTicketAttention(tickets: readonly Ticket[], customers: readonly Customer[]): AttentionItem[] {
  const byId = new Map(customers.map((c) => [c.id, c]));
  return tickets
    .filter((t) => isOpenTicket(t) && isHighPriority(t.priority))
    .sort(byPriorityThenAge)
    .map((t): AttentionItem => {
      const customer = byId.get(t.customerId);
      return {
        reason: "priority-ticket",
        ref: { kind: "ticket", id: t.id },
        label: t.subject,
        priority: t.priority,
        status: t.status,
        context: customer ? customerLabel(customer) : null,
        overdueMinutes: null,
      };
    });
}

/**
 * Unresolved escalations as attention items: highest priority first, then oldest. The only attention
 * group derived from escalations. Its context names the escalated record and that record's customer,
 * read from `tickets` and `dispatches`; no simulated change alters a ticket's or dispatch's customer.
 */
function escalationAttention(
  escalations: readonly Escalation[],
  tickets: readonly Pick<Ticket, "id" | "customerId">[],
  dispatches: readonly Pick<Dispatch, "id" | "customerId">[],
  customers: readonly Customer[],
): AttentionItem[] {
  const customersById = new Map(customers.map((c) => [c.id, c]));
  const customerContext = (id: CustomerId) => {
    const customer = customersById.get(id);
    return customer ? customerLabel(customer) : null;
  };
  const ticketsById = new Map(tickets.map((t) => [t.id, t]));
  const dispatchesById = new Map(dispatches.map((d) => [d.id, d]));

  /** "TKT-2041 · Bhosale Electrical Works, Pune": the escalated record and, when known, its customer. */
  const escalationContext = (e: Escalation) => {
    const source = e.source;
    const customerId =
      source.kind === "ticket"
        ? ticketsById.get(source.id)?.customerId
        : source.kind === "dispatch"
          ? dispatchesById.get(source.id)?.customerId
          : undefined;
    const who = customerId ? customerContext(customerId) : source.kind === "assistant-session" ? "assistant conversation" : null;
    return who ? `${source.id} · ${who}` : source.id;
  };

  return escalations
    .filter(isUnresolvedEscalation)
    .sort(byPriorityThenAge)
    .map(
      (e): AttentionItem => ({
        reason: "escalation",
        ref: { kind: "escalation", id: e.id },
        label: e.reason,
        priority: e.priority,
        status: e.status,
        context: escalationContext(e),
        overdueMinutes: null,
      }),
    );
}

/** Newest first; ties broken by record ID so the order never depends on input order. */
const newestFirst = (a: ActivityItem, b: ActivityItem) => byTime(b.at, a.at) || a.ref.id.localeCompare(b.ref.id);

/** The newest ACTIVITY_PER_SOURCE events that happened at or before `now`. */
function latestActivity(items: ActivityItem[], now: ISODateTime): ActivityItem[] {
  const cutoff = toEpochMs(now);
  return items
    .filter((item) => toEpochMs(item.at) <= cutoff)
    .sort(newestFirst)
    .slice(0, ACTIVITY_PER_SOURCE);
}

/**
 * Each dispatch's latest movement: delivered (with its delivery time) or on the way (with the time
 * it left). Scheduled, packed and cancelled dispatches have no movement to report.
 */
function dispatchActivity(dispatches: readonly Dispatch[], customers: readonly Customer[], now: ISODateTime): ActivityItem[] {
  const byId = new Map(customers.map((c) => [c.id, c]));
  return latestActivity(
    dispatches.flatMap((d): ActivityItem[] => {
      const customer = byId.get(d.customerId);
      const base = { ref: { kind: "dispatch", id: d.id } as const, context: customer ? customerLabel(customer) : null };
      if (d.status === "delivered" && d.deliveredAt !== null) {
        return [{ ...base, kind: "dispatch-delivered", at: d.deliveredAt, label: `${d.orderRef} delivered in ${d.destination.city}` }];
      }
      if (d.status === "in-transit" && d.dispatchedAt !== null) {
        return [{ ...base, kind: "dispatch-on-the-way", at: d.dispatchedAt, label: `${d.orderRef} left for ${d.destination.city}` }];
      }
      return [];
    }),
    now,
  );
}

/** Each ticket's latest milestone: resolved (while resolved or closed) or opened. */
function ticketActivity(tickets: readonly Ticket[], customers: readonly Customer[], now: ISODateTime): ActivityItem[] {
  const byId = new Map(customers.map((c) => [c.id, c]));
  return latestActivity(
    tickets.map((t): ActivityItem => {
      const customer = byId.get(t.customerId);
      const base = { ref: { kind: "ticket", id: t.id } as const, context: customer ? customerLabel(customer) : null };
      return !isOpenTicket(t) && t.resolvedAt !== null
        ? { ...base, kind: "ticket-resolved", at: t.resolvedAt, label: t.subject }
        : { ...base, kind: "ticket-opened", at: t.createdAt, label: t.subject };
    }),
    now,
  );
}

/** Each escalation's latest milestone: resolved or dismissed (once closed) or raised. */
function escalationActivity(escalations: readonly Escalation[], now: ISODateTime): ActivityItem[] {
  return latestActivity(
    escalations.map((e): ActivityItem => {
      const base = { ref: { kind: "escalation", id: e.id } as const, context: e.source.id };
      if (!isUnresolvedEscalation(e) && e.closedAt !== null) {
        return { ...base, kind: e.status === "dismissed" ? "escalation-dismissed" : "escalation-resolved", at: e.closedAt, label: e.reason };
      }
      return { ...base, kind: "escalation-raised", at: e.createdAt, label: e.reason };
    }),
    now,
  );
}

/** The newest `limit` events across dispatches, tickets and escalations. */
export function recentActivity(summary: Pick<DashboardSummary, "activity">, limit = ACTIVITY_PER_SOURCE): ActivityItem[] {
  const { dispatches, tickets, escalations } = summary.activity;
  return [...dispatches, ...tickets, ...escalations].sort(newestFirst).slice(0, limit);
}

function attentionItems(records: DashboardRecords, now: ISODateTime): AttentionItem[] {
  const groups: Record<AttentionReason, AttentionItem[]> = {
    escalation: escalationAttention(records.escalations, records.tickets, records.dispatches, records.customers),
    "out-of-stock": outOfStockAttention(records.products),
    "delayed-dispatch": delayedDispatchAttention(records.dispatches, records.customers, now),
    "priority-ticket": priorityTicketAttention(records.tickets, records.customers),
  };
  return ATTENTION_ORDER.flatMap((reason) => groups[reason]);
}

export function summarizeDashboard(records: DashboardRecords, now: ISODateTime): DashboardSummary {
  return {
    asOf: now,
    inventory: inventorySection(records.products),
    dispatches: summarizeDispatches(records.dispatches, now),
    tickets: summarizeTickets(records.tickets),
    escalations: summarizeEscalations(records.escalations),
    assistant: summarizeSessions(records.sessions, now),
    attention: attentionItems(records, now),
    activity: {
      dispatches: dispatchActivity(records.dispatches, records.customers, now),
      tickets: ticketActivity(records.tickets, records.customers, now),
      escalations: escalationActivity(records.escalations, now),
    },
  };
}

/**
 * The same summary with every product-derived part recomputed from `products`: the inventory
 * figures, the reorder alerts and the out-of-stock attention items (kept in their ranked place).
 * Everything else is reused as-is, because no other figure depends on stock.
 *
 * Used to show session-adjusted stock on the dashboard without the other records. Tests prove it
 * equals summarizeDashboard run on the same records with these products.
 */
export function withInventory(summary: DashboardSummary, products: readonly Product[]): DashboardSummary {
  const outOfStock = outOfStockAttention(products);
  return {
    ...summary,
    inventory: inventorySection(products),
    attention: ATTENTION_ORDER.flatMap((reason) =>
      reason === "out-of-stock" ? outOfStock : summary.attention.filter((item) => item.reason === reason),
    ),
  };
}

/**
 * The same summary with every dispatch-status-derived part recomputed from `dispatches` at the
 * summary's own time: the dispatch figures and the delayed-dispatch attention items (kept in their
 * ranked place). Everything else is reused as-is. `dispatches` must be the same records the summary
 * was built from, differing only by status changes (a status change never alters the customer an
 * escalation's context names), and `customers` the same customer list.
 *
 * Used to show session-adjusted dispatches on the dashboard. Tests prove it equals summarizeDashboard
 * run on the same records with these dispatches, alone and composed with withInventory.
 */
export function withDispatches(
  summary: DashboardSummary,
  dispatches: readonly Dispatch[],
  customers: readonly Customer[],
): DashboardSummary {
  const delayed = delayedDispatchAttention(dispatches, customers, summary.asOf);
  return {
    ...summary,
    dispatches: summarizeDispatches(dispatches, summary.asOf),
    attention: ATTENTION_ORDER.flatMap((reason) =>
      reason === "delayed-dispatch" ? delayed : summary.attention.filter((item) => item.reason === reason),
    ),
    activity: { ...summary.activity, dispatches: dispatchActivity(dispatches, customers, summary.asOf) },
  };
}

/**
 * The same summary with every ticket-update-derived part recomputed from `tickets`: the ticket
 * figures and the priority-ticket attention items (kept in their ranked place). Everything else is
 * reused as-is: escalations are never changed by a ticket update, and an escalation's context names
 * the ticket's customer, which no update changes. `tickets` must be the same records the summary was
 * built from, differing only by status and owner, and `customers` the same customer list.
 *
 * Used to show session-adjusted tickets on the dashboard. Tests prove it equals summarizeDashboard
 * run on the same records with these tickets, alone and composed with withInventory and
 * withDispatches in every order.
 */
export function withTickets(summary: DashboardSummary, tickets: readonly Ticket[], customers: readonly Customer[]): DashboardSummary {
  const priority = priorityTicketAttention(tickets, customers);
  return {
    ...summary,
    tickets: summarizeTickets(tickets),
    attention: ATTENTION_ORDER.flatMap((reason) =>
      reason === "priority-ticket" ? priority : summary.attention.filter((item) => item.reason === reason),
    ),
    activity: { ...summary.activity, tickets: ticketActivity(tickets, customers, summary.asOf) },
  };
}

/**
 * The same summary with every escalation-derived part recomputed from `escalations`: the escalation
 * figures and the escalation attention items (kept in their ranked place). Everything else is reused
 * as-is: a supervisor decision never changes a ticket, dispatch, product or conversation.
 * `escalations` must be the same records the summary was built from, differing only by decisions
 * (status, update and closing times, resolution note); `tickets`, `dispatches` and `customers` are
 * read only for each escalation's context (the escalated record's customer, which no simulated
 * change alters), so the sample records may be passed.
 *
 * Used to show session-adjusted escalations on the dashboard. Tests prove it equals summarizeDashboard
 * run on the same records with these escalations, alone and composed with withInventory,
 * withDispatches and withTickets in all 24 orders.
 */
export function withEscalations(
  summary: DashboardSummary,
  escalations: readonly Escalation[],
  records: {
    tickets: readonly Pick<Ticket, "id" | "customerId">[];
    dispatches: readonly Pick<Dispatch, "id" | "customerId">[];
    customers: readonly Customer[];
  },
): DashboardSummary {
  const attention = escalationAttention(escalations, records.tickets, records.dispatches, records.customers);
  return {
    ...summary,
    escalations: summarizeEscalations(escalations),
    attention: ATTENTION_ORDER.flatMap((reason) =>
      reason === "escalation" ? attention : summary.attention.filter((item) => item.reason === reason),
    ),
    activity: { ...summary.activity, escalations: escalationActivity(escalations, summary.asOf) },
  };
}
