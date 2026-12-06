import { type ISODateTime, isHighPriority, type MemberId, type Priority, PRIORITY_LABELS, type RecordRef } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import { type Product, searchTerms } from "@/lib/domain/inventory";
import {
  awaitingEscalations,
  isOpenTicket,
  isOverdueTicket,
  type Ticket,
  ticketAgeMinutes,
  type TicketEscalation,
  type TicketMember,
  TICKET_STATUS_LABELS,
  TICKET_STATUSES,
  type TicketStatus,
} from "@/lib/domain/tickets";

/*
 * The ticket queue's view model: each ticket with its customer, owner and related records resolved
 * to names, plus search and filters. Kept apart from tickets.ts because it reads product records.
 */

export type TicketRelatedLabel = {
  ref: Extract<RecordRef, { kind: "product" | "dispatch" }>;
  /** Dispatches: the ID. Products: the name, or "Unknown product (PRD-…)" when unavailable. */
  label: string;
};

export type TicketRow = {
  ticket: Ticket;
  /** The customer's name, or "Unknown customer (CUS-…)" when the record is unavailable. */
  customer: string;
  /** The customer's city; null when the record is unavailable. */
  city: string | null;
  /** Owner name; "Unknown team member (TM-…)" when unavailable; null when unassigned. */
  assignee: string | null;
  related: TicketRelatedLabel[];
  /** Escalations from this ticket still awaiting a supervisor decision. */
  escalations: TicketEscalation[];
  ageMinutes: number;
  /** True when unresolved and open for more than 24 hours (Open > 24h). */
  overdue: boolean;
};

export type TicketListRecords = {
  customers: readonly Pick<Customer, "id" | "name" | "city">[];
  products: readonly Pick<Product, "id" | "name">[];
  members: readonly Pick<TicketMember, "id" | "name">[];
  escalations: readonly TicketEscalation[];
};

/**
 * Every ticket as a list row, in the order given (pass orderTicketQueue's result for the queue).
 * Missing related records degrade to labelled placeholders instead of failing.
 */
export function describeTickets(tickets: readonly Ticket[], records: TicketListRecords, now: ISODateTime): TicketRow[] {
  const customers = new Map(records.customers.map((c) => [c.id, c]));
  const products = new Map(records.products.map((p) => [p.id, p]));
  const members = new Map(records.members.map((m) => [m.id, m]));
  return tickets.map((t) => {
    const customer = customers.get(t.customerId);
    return {
      ticket: t,
      customer: customer?.name ?? `Unknown customer (${t.customerId})`,
      city: customer?.city ?? null,
      assignee: t.assigneeId === null ? null : (members.get(t.assigneeId)?.name ?? `Unknown team member (${t.assigneeId})`),
      related: t.related.flatMap((ref): TicketRelatedLabel[] => {
        if (ref.kind === "dispatch") return [{ ref, label: ref.id }];
        if (ref.kind === "product") return [{ ref, label: products.get(ref.id)?.name ?? `Unknown product (${ref.id})` }];
        return [];
      }),
      escalations: awaitingEscalations(t.id, records.escalations),
      ageMinutes: ticketAgeMinutes(t, now),
      overdue: isOverdueTicket(t, now),
    };
  });
}

/* ─── Search and filters ─────────────────────────────────────────────────────────────────────── */

export const TICKET_STATUS_FILTERS = ["all", "unresolved", ...TICKET_STATUSES] as const;
export type TicketStatusFilter = (typeof TICKET_STATUS_FILTERS)[number];

export const TICKET_STATUS_FILTER_LABELS: Record<TicketStatusFilter, string> = {
  all: "All statuses",
  unresolved: "Unresolved (open, in progress or waiting)",
  ...TICKET_STATUS_LABELS,
};

/** Most pressing first, like the queue. */
export const TICKET_PRIORITY_FILTERS = ["all", "high-or-urgent", "urgent", "high", "medium", "low"] as const satisfies readonly (
  | "all"
  | "high-or-urgent"
  | Priority
)[];
export type TicketPriorityFilter = (typeof TICKET_PRIORITY_FILTERS)[number];

export const TICKET_PRIORITY_FILTER_LABELS: Record<TicketPriorityFilter, string> = {
  all: "All priorities",
  "high-or-urgent": "High or urgent",
  ...PRIORITY_LABELS,
};

/** "anyone", "unassigned", or one team member's ID. */
export type TicketOwnerFilter = "anyone" | "unassigned" | MemberId;

export type TicketFilter = {
  /** Free text, matched against ticket ID, subject, summary, customer, city, related IDs and product names. */
  query: string;
  status: TicketStatusFilter;
  priority: TicketPriorityFilter;
  owner: TicketOwnerFilter;
  /** When true, only unresolved tickets open for more than 24 hours (Open > 24h). */
  overdueOnly?: boolean;
};

export const NO_TICKET_FILTER: TicketFilter = { query: "", status: "all", priority: "all", owner: "anyone", overdueOnly: false };

export function isTicketFiltering(filter: TicketFilter): boolean {
  return (
    searchTerms(filter.query).length > 0 ||
    filter.status !== "all" ||
    filter.priority !== "all" ||
    filter.owner !== "anyone" ||
    Boolean(filter.overdueOnly)
  );
}

function matchesStatus(status: TicketStatus, filter: TicketStatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "unresolved") return isOpenTicket({ status });
  return status === filter;
}

function matchesPriority(priority: Priority, filter: TicketPriorityFilter): boolean {
  if (filter === "all") return true;
  if (filter === "high-or-urgent") return isHighPriority(priority);
  return priority === filter;
}

function matchesOwner(assigneeId: MemberId | null, filter: TicketOwnerFilter): boolean {
  if (filter === "anyone") return true;
  if (filter === "unassigned") return assigneeId === null;
  return assigneeId === filter;
}

/**
 * Rows matching every part of the filter, in their original order. The query matches when every
 * term appears (case-insensitively) somewhere in the row's searchable text.
 */
export function filterTicketRows(rows: readonly TicketRow[], filter: TicketFilter): TicketRow[] {
  const terms = searchTerms(filter.query);
  return rows.filter((row) => {
    const { ticket: t } = row;
    if (
      !matchesStatus(t.status, filter.status) ||
      !matchesPriority(t.priority, filter.priority) ||
      !matchesOwner(t.assigneeId, filter.owner) ||
      (filter.overdueOnly && !row.overdue)
    ) {
      return false;
    }
    const haystack = [t.id, t.subject, t.summary, row.customer, row.city ?? "", ...row.related.flatMap((r) => [r.ref.id, r.label])]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}
