import type { AssistantSession } from "@/lib/domain/assistant";
import { type ISODateTime, isHighPriority, type MemberId, type Priority, PRIORITY_LABELS } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import type { Dispatch } from "@/lib/domain/dispatches";
import { searchTerms } from "@/lib/domain/inventory";
import {
  type Escalation,
  escalationAgeMinutes,
  type EscalationSource,
  ESCALATION_STATUS_LABELS,
  ESCALATION_STATUSES,
  type EscalationStatus,
  isFinalEscalation,
  isUnresolvedEscalation,
  supervisorName,
} from "@/lib/domain/supervisor";
import type { Ticket } from "@/lib/domain/tickets";
import type { TeamMember } from "@/lib/domain/workspace";

/*
 * The supervisor queue's view model: each escalation with its source record, customer, supervisor and
 * raiser resolved to names, plus search and filters. Kept apart from supervisor.ts because it reads
 * ticket, dispatch and conversation records, and tickets.ts already depends on supervisor.ts.
 */

export const ESCALATION_SOURCE_LABELS: Record<EscalationSource["kind"], string> = {
  ticket: "Support ticket",
  dispatch: "Dispatch",
  "assistant-session": "Assistant conversation",
};

export type EscalationRow = {
  escalation: Escalation;
  /** "Support ticket", "Dispatch" or "Assistant conversation". */
  sourceKind: string;
  /** The ticket's subject, "SO-0419 to Pune", or the conversation's title; null when the record is unavailable. */
  sourceTitle: string | null;
  /** The customer the source record concerns; null for conversations and unavailable records. */
  customer: string | null;
  city: string | null;
  /** The assigned supervisor's name, or "Unknown team member (TM-…)". */
  supervisor: string;
  /** "Voice assistant", a team member's name, or "Unknown team member (TM-…)". */
  raisedBy: string;
  ageMinutes: number;
};

export type EscalationListRecords = {
  tickets: readonly Pick<Ticket, "id" | "subject" | "customerId">[];
  dispatches: readonly Pick<Dispatch, "id" | "orderRef" | "customerId" | "destination">[];
  sessions: readonly Pick<AssistantSession, "id" | "title">[];
  customers: readonly Pick<Customer, "id" | "name" | "city">[];
  members: readonly Pick<TeamMember, "id" | "name">[];
};

/**
 * Every escalation as a list row, in the order given (pass orderEscalationQueue's result for the
 * queue). Missing related records degrade to labelled placeholders instead of failing.
 */
export function describeEscalations(escalations: readonly Escalation[], records: EscalationListRecords, now: ISODateTime): EscalationRow[] {
  const tickets = new Map(records.tickets.map((t) => [t.id, t]));
  const dispatches = new Map(records.dispatches.map((d) => [d.id, d]));
  const sessions = new Map(records.sessions.map((s) => [s.id, s]));
  const customers = new Map(records.customers.map((c) => [c.id, c]));
  return escalations.map((e) => {
    const { source } = e;
    let sourceTitle: string | null = null;
    let customerId: Customer["id"] | null = null;
    if (source.kind === "ticket") {
      const ticket = tickets.get(source.id);
      sourceTitle = ticket?.subject ?? null;
      customerId = ticket?.customerId ?? null;
    } else if (source.kind === "dispatch") {
      const dispatch = dispatches.get(source.id);
      sourceTitle = dispatch ? `${dispatch.orderRef} to ${dispatch.destination.city}` : null;
      customerId = dispatch?.customerId ?? null;
    } else {
      sourceTitle = sessions.get(source.id)?.title ?? null;
    }
    const customer = customerId ? customers.get(customerId) : undefined;
    return {
      escalation: e,
      sourceKind: ESCALATION_SOURCE_LABELS[source.kind],
      sourceTitle,
      customer: customerId === null ? null : (customer?.name ?? `Unknown customer (${customerId})`),
      city: customer?.city ?? null,
      supervisor: supervisorName(records.members, e.supervisorId),
      raisedBy: e.raisedBy.kind === "assistant" ? "Voice assistant" : supervisorName(records.members, e.raisedBy.id),
      ageMinutes: escalationAgeMinutes(e, now),
    };
  });
}

/* ─── Search and filters ─────────────────────────────────────────────────────────────────────── */

export const ESCALATION_STATUS_FILTERS = ["all", "unresolved", "decided", ...ESCALATION_STATUSES] as const;
export type EscalationStatusFilter = (typeof ESCALATION_STATUS_FILTERS)[number];

export const ESCALATION_STATUS_FILTER_LABELS: Record<EscalationStatusFilter, string> = {
  all: "All statuses",
  unresolved: "Awaiting a decision (pending or acknowledged)",
  decided: "Decided (resolved or dismissed)",
  ...ESCALATION_STATUS_LABELS,
};

/** Most pressing first, like the queue. */
export const ESCALATION_PRIORITY_FILTERS = ["all", "high-or-urgent", "urgent", "high", "medium", "low"] as const satisfies readonly (
  | "all"
  | "high-or-urgent"
  | Priority
)[];
export type EscalationPriorityFilter = (typeof ESCALATION_PRIORITY_FILTERS)[number];

export const ESCALATION_PRIORITY_FILTER_LABELS: Record<EscalationPriorityFilter, string> = {
  all: "All priorities",
  "high-or-urgent": "High or urgent",
  ...PRIORITY_LABELS,
};

export const ESCALATION_SOURCE_FILTERS = ["all", "ticket", "dispatch", "assistant-session"] as const;
export type EscalationSourceFilter = (typeof ESCALATION_SOURCE_FILTERS)[number];

export const ESCALATION_SOURCE_FILTER_LABELS: Record<EscalationSourceFilter, string> = {
  all: "All sources",
  ticket: "Support tickets",
  dispatch: "Dispatches",
  "assistant-session": "Assistant conversations",
};

/** "anyone", or one supervisor's ID. */
export type EscalationSupervisorFilter = "anyone" | MemberId;

export type EscalationFilter = {
  /** Free text, matched against escalation ID, reason, source ID, customer and resolution note. */
  query: string;
  status: EscalationStatusFilter;
  priority: EscalationPriorityFilter;
  source: EscalationSourceFilter;
  supervisor: EscalationSupervisorFilter;
};

export const NO_ESCALATION_FILTER: EscalationFilter = { query: "", status: "all", priority: "all", source: "all", supervisor: "anyone" };

export function isEscalationFiltering(filter: EscalationFilter): boolean {
  return (
    searchTerms(filter.query).length > 0 ||
    filter.status !== "all" ||
    filter.priority !== "all" ||
    filter.source !== "all" ||
    filter.supervisor !== "anyone"
  );
}

function matchesStatus(status: EscalationStatus, filter: EscalationStatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "unresolved") return isUnresolvedEscalation({ status });
  if (filter === "decided") return isFinalEscalation({ status });
  return status === filter;
}

function matchesPriority(priority: Priority, filter: EscalationPriorityFilter): boolean {
  if (filter === "all") return true;
  if (filter === "high-or-urgent") return isHighPriority(priority);
  return priority === filter;
}

/**
 * Rows matching every part of the filter, in their original order. The query matches when every
 * term appears (case-insensitively) somewhere in the row's searchable text.
 */
export function filterEscalationRows(rows: readonly EscalationRow[], filter: EscalationFilter): EscalationRow[] {
  const terms = searchTerms(filter.query);
  return rows.filter((row) => {
    const { escalation: e } = row;
    if (!matchesStatus(e.status, filter.status) || !matchesPriority(e.priority, filter.priority)) return false;
    if (filter.source !== "all" && e.source.kind !== filter.source) return false;
    if (filter.supervisor !== "anyone" && e.supervisorId !== filter.supervisor) return false;
    const haystack = [e.id, e.reason, e.source.id, row.customer ?? "", e.resolutionNote ?? ""].join(" ").toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}
