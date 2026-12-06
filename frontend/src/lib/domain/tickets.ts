import {
  type CustomerId,
  type ISODateTime,
  isHighPriority,
  type LanguageCode,
  type MemberId,
  type Priority,
  PRIORITY_RANK,
  type RecordRef,
  type TicketId,
} from "@/lib/domain/common";
import {
  applyEscalationDecisions,
  type Escalation,
  type EscalationDecisionLedger,
  isUnresolvedEscalation,
} from "@/lib/domain/supervisor";
import { isBefore, toEpochMs } from "@/lib/domain/time";
import { canHandleTickets, type TeamMember } from "@/lib/domain/workspace";

export const TICKET_CATEGORIES = [
  "delivery",
  "product-quality",
  "billing",
  "returns",
  "order-change",
  "general",
] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export const TICKET_STATUSES = [
  "open",
  "in-progress",
  "waiting-on-customer",
  "resolved",
  "closed",
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/** Not yet resolved: still needs work from the team or the customer. */
export const OPEN_TICKET_STATUSES: readonly TicketStatus[] = ["open", "in-progress", "waiting-on-customer"];

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  open: "Open",
  "in-progress": "In progress",
  "waiting-on-customer": "Waiting on customer",
  resolved: "Resolved",
  closed: "Closed",
};

export const TICKET_CHANNELS = ["phone", "whatsapp", "email", "voice-assistant"] as const;
export type TicketChannel = (typeof TICKET_CHANNELS)[number];

export type Ticket = {
  id: TicketId;
  customerId: CustomerId;
  subject: string;
  summary: string;
  category: TicketCategory;
  priority: Priority;
  status: TicketStatus;
  channel: TicketChannel;
  /** Language the customer used. */
  language: LanguageCode;
  assigneeId: MemberId | null;
  /** Related dispatches or products. */
  related: RecordRef[];
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  /** Set once resolved (kept when later closed). */
  resolvedAt: ISODateTime | null;
};

export function isOpenTicket(ticket: Pick<Ticket, "status">): boolean {
  return OPEN_TICKET_STATUSES.includes(ticket.status);
}

/** An unresolved ticket open for more than 24 hours is overdue (Scope B). */
export const OVERDUE_TICKET_MS = 24 * 60 * 60 * 1000;
export const OVERDUE_TICKET_LABEL = "Open > 24h";

/** True when an unresolved ticket has been open for strictly more than 24 hours. */
export function isOverdueTicket(ticket: Pick<Ticket, "status" | "createdAt">, now: ISODateTime): boolean {
  return isOpenTicket(ticket) && toEpochMs(now) - toEpochMs(ticket.createdAt) > OVERDUE_TICKET_MS;
}

/** Unresolved and high or urgent priority: what the dashboard lists as priority tickets. */
export function isHighPriorityOpen(ticket: Pick<Ticket, "status" | "priority">): boolean {
  return isOpenTicket(ticket) && isHighPriority(ticket.priority);
}

export type TicketSummary = {
  total: number;
  open: number;
  /** Open and high or urgent priority. */
  highPriority: number;
  /** Open with nobody assigned. */
  unassigned: number;
};

export function summarizeTickets(tickets: readonly Ticket[]): TicketSummary {
  const open = tickets.filter(isOpenTicket);
  return {
    total: tickets.length,
    open: open.length,
    highPriority: open.filter((t) => isHighPriority(t.priority)).length,
    unassigned: open.filter((t) => t.assigneeId === null).length,
  };
}

/** True when `value` is shaped like a ticket ID ("TKT-…"). Says nothing about whether it exists. */
export function isTicketId(value: string): value is TicketId {
  return /^TKT-[A-Za-z0-9-]+$/.test(value);
}

export const TICKET_CATEGORY_LABELS: Record<TicketCategory, string> = {
  delivery: "Delivery",
  "product-quality": "Product quality",
  billing: "Billing",
  returns: "Returns",
  "order-change": "Order change",
  general: "General",
};

export const TICKET_CHANNEL_LABELS: Record<TicketChannel, string> = {
  phone: "Phone",
  whatsapp: "WhatsApp",
  email: "Email",
  "voice-assistant": "Voice assistant",
};

/* ─── Lifecycle ──────────────────────────────────────────────────────────────────────────────── */

/** Final statuses: a closed ticket never changes again. */
export const FINAL_TICKET_STATUSES: readonly TicketStatus[] = ["closed"];

export function isFinalTicket(ticket: Pick<Ticket, "status">): boolean {
  return FINAL_TICKET_STATUSES.includes(ticket.status);
}

/**
 * Every allowed status change. Work moves between in progress and waiting on the customer, any
 * unresolved ticket can be resolved, a resolved ticket is either reopened (back to in progress) or
 * closed, and closed is final. Nothing returns to open. Exactly nine of the 25 status pairs are allowed.
 */
export const TICKET_TRANSITIONS: Readonly<Record<TicketStatus, readonly TicketStatus[]>> = {
  open: ["in-progress", "waiting-on-customer", "resolved"],
  "in-progress": ["waiting-on-customer", "resolved"],
  "waiting-on-customer": ["in-progress", "resolved"],
  resolved: ["in-progress", "closed"],
  closed: [],
};

export function isAllowedTicketTransition(from: TicketStatus, to: TicketStatus): boolean {
  return TICKET_TRANSITIONS[from].includes(to);
}

/** True for resolved → in progress: the only way back from resolved, and it needs a reason. */
export function isReopening(from: TicketStatus, to: TicketStatus): boolean {
  return from === "resolved" && to === "in-progress";
}

/** The statuses a person can choose to move a ticket to. Open is never a target. */
export const TICKET_CHANGE_TARGETS = ["in-progress", "waiting-on-customer", "resolved", "closed"] as const satisfies readonly TicketStatus[];
export type TicketChangeTarget = (typeof TICKET_CHANGE_TARGETS)[number];

/** The action's name for a ticket that is currently `from`: moving a resolved ticket to in progress reopens it. */
export function ticketActionLabel(from: TicketStatus, target: TicketChangeTarget): string {
  switch (target) {
    case "in-progress":
      return isReopening(from, target) ? "Reopen ticket" : "Mark as in progress";
    case "waiting-on-customer":
      return "Mark as waiting on customer";
    case "resolved":
      return "Resolve ticket";
    case "closed":
      return "Close ticket";
  }
}

/** Why a status pair is not an allowed transition. */
export type TicketTransitionBlock = "repeat" | "final" | "back-to-open" | "close-unresolved" | "reopen-first";

/** Null when `from → to` is allowed; otherwise the rule it breaks. A repeat is reported before finality. */
export function ticketTransitionBlock(from: TicketStatus, to: TicketStatus): TicketTransitionBlock | null {
  if (from === to) return "repeat";
  if (isFinalTicket({ status: from })) return "final";
  if (isAllowedTicketTransition(from, to)) return null;
  if (to === "open") return "back-to-open";
  if (to === "closed") return "close-unresolved";
  return "reopen-first";
}

const lowerStatus = (status: TicketStatus) => TICKET_STATUS_LABELS[status].toLowerCase();

/** A reader-facing explanation of a blocked transition. */
export function describeTicketTransitionBlock(from: TicketStatus, to: TicketStatus, block: TicketTransitionBlock): string {
  switch (block) {
    case "repeat":
      return `It is already ${lowerStatus(from)}.`;
    case "final":
      return `${TICKET_STATUS_LABELS[from]} tickets are final: no further change is possible.`;
    case "back-to-open":
      return "A ticket never moves back to open. Mark it as in progress instead.";
    case "close-unresolved":
      return "Only a resolved ticket can be closed. Resolve it first.";
    case "reopen-first":
      return `It is ${lowerStatus(from)}. Reopen it first (back to in progress).`;
  }
}

/* ─── Owners and escalations ─────────────────────────────────────────────────────────────────── */

/** Team members as the ticket rules need them: the role check, and languages for choosing an owner. */
export type TicketMember = Pick<TeamMember, "id" | "name" | "role" | "languages">;

/** Escalations as the ticket rules read them. Never changed by any ticket function. */
export type TicketEscalation = Pick<Escalation, "id" | "source" | "status">;

/** Every escalation raised from this ticket, in the order given (any status). */
export function ticketEscalations<E extends TicketEscalation>(ticketId: TicketId, escalations: readonly E[]): E[] {
  return escalations.filter((e) => e.source.kind === "ticket" && e.source.id === ticketId);
}

/**
 * Escalations from this ticket still awaiting a supervisor's decision (pending or acknowledged).
 * While any exist, the ticket cannot be resolved.
 */
export function awaitingEscalations<E extends TicketEscalation>(ticketId: TicketId, escalations: readonly E[]): E[] {
  return ticketEscalations(ticketId, escalations).filter(isUnresolvedEscalation);
}

export function isEscalatedTicket(ticket: Pick<Ticket, "id">, escalations: readonly TicketEscalation[]): boolean {
  return awaitingEscalations(ticket.id, escalations).length > 0;
}

function listIds(ids: readonly string[]): string {
  return ids.length <= 1 ? ids.join("") : `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}`;
}

/** Why resolving is blocked: names each escalation and its status. */
export function describeEscalationBlock(escalations: readonly TicketEscalation[]): string {
  const named = escalations.map((e) => `${e.id} (${e.status})`);
  const one = escalations.length === 1;
  return (
    `${one ? "Escalation" : "Escalations"} ${listIds(named)} ${one ? "is" : "are"} still awaiting a supervisor decision. ` +
    `This ticket can be resolved once ${one ? "it has" : "they have"} been decided. Escalations are not changed here.`
  );
}

/** The owner rule: every status except open and closed needs an owner who can handle tickets. */
const NEEDS_OWNER: readonly TicketStatus[] = ["in-progress", "waiting-on-customer", "resolved"];

export type OwnerProblem = { code: "owner-missing" | "owner-unknown" | "owner-ineligible"; message: string };

function ownerProblem(ticket: Ticket, target: TicketStatus, members: readonly TicketMember[]): OwnerProblem | null {
  const doing = isReopening(ticket.status, target) ? "reopening it" : `marking it ${lowerStatus(target)}`;
  if (ticket.assigneeId === null) {
    return { code: "owner-missing", message: `Assign an owner before ${doing}.` };
  }
  const member = members.find((m) => m.id === ticket.assigneeId);
  if (!member) {
    return { code: "owner-unknown", message: `The owner (${ticket.assigneeId}) is not in the team. Reassign it before ${doing}.` };
  }
  if (!canHandleTickets(member)) {
    return { code: "owner-ineligible", message: `${member.name} cannot own support tickets. Reassign it before ${doing}.` };
  }
  return null;
}

/* ─── Simulated ticket updates ───────────────────────────────────────────────────────────────── */

export const MAX_TICKET_NOTE_LENGTH = 200;

/** What every update is checked and stamped against. */
export type TicketUpdateContext = {
  /** The team: the owner rule and assignment check roles against it. */
  members: readonly TicketMember[];
  /** Escalations as they stand now (sample data plus this tab's decisions). Read only. */
  escalations: readonly TicketEscalation[];
  /** When the update takes effect: always the sample snapshot time, never the real clock. */
  effectiveAt: ISODateTime;
};

/**
 * The context a page passes when recording through the browser tab's session: the escalations are
 * the sample records (full records, so this tab's decisions can be applied to them).
 */
export type TicketSessionContext = Omit<TicketUpdateContext, "escalations"> & { escalations: readonly Escalation[] };

/**
 * The ticket rules' context with the escalations as they stand after this tab's supervisor
 * decisions. The session applies the latest decision ledger at every ticket confirmation, so
 * resolving a ticket is never validated against stale escalation state. Read only: no ticket
 * function changes an escalation, and no decision changes a ticket.
 */
export function withEscalationDecisions(context: TicketSessionContext, decisions: EscalationDecisionLedger): TicketUpdateContext {
  return { ...context, escalations: decisions.length === 0 ? context.escalations : applyEscalationDecisions(context.escalations, decisions) };
}

/** A status change exactly as chosen in the form, before validation. */
export type TicketStatusDraft = {
  /** Any string: an unknown or malformed ID is reported as a validation error. */
  ticketId: string;
  target: TicketStatus | null;
  /** Resolution note or reopening reason (both required); an optional note otherwise. As typed. */
  note: string;
};

/** An assignment exactly as chosen in the form, before validation. */
export type TicketAssignmentDraft = {
  ticketId: string;
  /** Any string or null: null (nobody) is rejected, because a ticket is never unassigned. */
  assigneeId: string | null;
  /** Optional note. As typed. */
  note: string;
};

/** An internal note exactly as typed in the detail panel, before validation. */
export type TicketNoteDraft = {
  ticketId: string;
  /** Required internal note text. As typed. */
  note: string;
};

type TicketUpdateBase = {
  /** Order of confirmation in this session: 1, 2, 3… shared by all kinds. Never reused until reset. */
  sequence: number;
  ticketId: TicketId;
  /** Normalised note; null when none was given. */
  note: string | null;
  /** The sample snapshot time the update was recorded at. */
  effectiveAt: ISODateTime;
  execution: "simulated";
};

/**
 * One confirmed simulated ticket update. It exists only in the browser tab's session ledger:
 * nothing is written to the sample records, no customer or team member is contacted, escalations,
 * stock and dispatches are untouched, and `execution` can only be "simulated".
 */
export type TicketStatusChange = TicketUpdateBase & { kind: "status"; previousStatus: TicketStatus; newStatus: TicketStatus };
export type TicketAssignment = TicketUpdateBase & { kind: "assignment"; previousAssigneeId: MemberId | null; newAssigneeId: MemberId };
export type TicketInternalNote = Omit<TicketUpdateBase, "note"> & { kind: "note"; note: string };
export type TicketUpdate = TicketStatusChange | TicketAssignment | TicketInternalNote;

/** Confirmed updates of all kinds in confirmation order. Append-only. */
export type TicketUpdateLedger = readonly TicketUpdate[];

export type TicketStatusField = "ticket" | "target" | "note";
export type TicketAssignmentField = "ticket" | "assignee" | "note";
export type TicketNoteField = "ticket" | "note";

export type TicketUpdateErrorCode =
  | "ticket-not-found"
  | "time-before-record"
  | "ticket-resolved"
  | "ticket-closed"
  | "target-missing"
  | `target-${TicketTransitionBlock}`
  | `target-${OwnerProblem["code"]}`
  | "target-escalation-pending"
  | "assignee-missing"
  | "assignee-not-found"
  | "assignee-ineligible"
  | "assignee-unchanged"
  | "note-missing"
  | "note-too-long";

export type TicketFieldError = { code: TicketUpdateErrorCode; message: string };
export type TicketStatusErrors = Partial<Record<TicketStatusField, TicketFieldError>>;
export type TicketAssignmentErrors = Partial<Record<TicketAssignmentField, TicketFieldError>>;
export type TicketNoteErrors = Partial<Record<TicketNoteField, TicketFieldError>>;

export type TicketNotePreview = {
  ticket: Ticket;
  result: Ticket;
  note: string;
  effectiveAt: ISODateTime;
};

export type TicketNoteValidation = { ok: true; preview: TicketNotePreview } | { ok: false; errors: TicketNoteErrors };

export type TicketStatusPreview = {
  ticket: Ticket;
  result: Ticket;
  previousStatus: TicketStatus;
  newStatus: TicketStatus;
  note: string | null;
  effectiveAt: ISODateTime;
};

export type TicketAssignmentPreview = {
  ticket: Ticket;
  result: Ticket;
  previousAssigneeId: MemberId | null;
  newAssigneeId: MemberId;
  note: string | null;
  effectiveAt: ISODateTime;
};

export type TicketStatusValidation = { ok: true; preview: TicketStatusPreview } | { ok: false; errors: TicketStatusErrors };
export type TicketAssignmentValidation = { ok: true; preview: TicketAssignmentPreview } | { ok: false; errors: TicketAssignmentErrors };

/** Trimmed, with every run of whitespace (including line breaks) collapsed to one space. */
export function normalizeTicketNote(note: string): string {
  return note.trim().replace(/\s+/g, " ");
}

/** The latest moment the record itself states. An update may not take effect before it. */
function latestTicketTime(ticket: Ticket): ISODateTime {
  return [ticket.createdAt, ticket.updatedAt, ticket.resolvedAt]
    .filter((t): t is ISODateTime => t !== null)
    .reduce((latest, t) => (isBefore(latest, t) ? t : latest));
}

/** The record after a status change: resolving stamps resolvedAt, reopening clears it, closing keeps it. */
function changedTicketStatus(ticket: Ticket, newStatus: TicketStatus, at: ISODateTime): Ticket {
  return {
    ...ticket,
    status: newStatus,
    resolvedAt: newStatus === "resolved" ? at : isOpenTicket({ status: newStatus }) ? null : ticket.resolvedAt,
    updatedAt: at,
  };
}

/** The record after an assignment: only the owner and the update time change. */
function reassignedTicket(ticket: Ticket, assigneeId: MemberId, at: ISODateTime): Ticket {
  return { ...ticket, assigneeId, updatedAt: at };
}

/** The ticket and time checks both kinds share. */
function ticketProblem(ticket: Ticket | null, context: TicketUpdateContext): TicketFieldError | null {
  if (!ticket) return { code: "ticket-not-found", message: "This ticket is not in the sample data, so it cannot be updated." };
  if (isBefore(context.effectiveAt, latestTicketTime(ticket))) {
    return { code: "time-before-record", message: "This ticket was updated after the sample time, so an update cannot be recorded against it." };
  }
  return null;
}

function noteProblem(note: string, required: string | null): TicketFieldError | null {
  if (required !== null && note === "") return { code: "note-missing", message: required };
  if (note.length > MAX_TICKET_NOTE_LENGTH) {
    return { code: "note-too-long", message: `Shorten it to ${MAX_TICKET_NOTE_LENGTH} characters or fewer (it has ${note.length}).` };
  }
  return null;
}

/** The required-note message for a status change, or null when the note is optional. */
export function requiredNotePrompt(from: TicketStatus, to: TicketStatus | null): string | null {
  if (to === "resolved") return "Enter a resolution note: what was done for the customer.";
  if (to !== null && isReopening(from, to)) return "Enter a reason for reopening this ticket.";
  return null;
}

/** The rule check for one target on a ticket as it stands: transition, then owner, then escalations. */
function targetProblem(
  ticket: Ticket,
  target: TicketStatus,
  context: Pick<TicketUpdateContext, "members" | "escalations">,
): TicketFieldError | null {
  const block = ticketTransitionBlock(ticket.status, target);
  if (block) return { code: `target-${block}`, message: describeTicketTransitionBlock(ticket.status, target, block) };
  if (NEEDS_OWNER.includes(target)) {
    const problem = ownerProblem(ticket, target, context.members);
    if (problem) return { code: `target-${problem.code}`, message: problem.message };
  }
  if (target === "resolved") {
    const waiting = awaitingEscalations(ticket.id, context.escalations);
    if (waiting.length > 0) return { code: "target-escalation-pending", message: describeEscalationBlock(waiting) };
  }
  return null;
}

/**
 * Checks a status change against the tickets as they stand now (pass the session-adjusted list).
 * Returns a preview, or every problem at once, each with a message for its field.
 */
export function validateTicketStatusChange(
  tickets: readonly Ticket[],
  draft: TicketStatusDraft,
  context: TicketUpdateContext,
): TicketStatusValidation {
  const errors: TicketStatusErrors = {};
  const ticket = tickets.find((t) => t.id === draft.ticketId) ?? null;
  const { target } = draft;

  const problem = ticketProblem(ticket, context);
  if (problem) errors.ticket = problem;

  if (target === null) {
    errors.target = { code: "target-missing", message: "Choose the new status." };
  } else if (ticket) {
    const blocked = targetProblem(ticket, target, context);
    if (blocked) errors.target = blocked;
  }

  const note = normalizeTicketNote(draft.note);
  const noteError = noteProblem(note, ticket ? requiredNotePrompt(ticket.status, target) : null);
  if (noteError) errors.note = noteError;

  if (!ticket || target === null || Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    preview: {
      ticket,
      result: changedTicketStatus(ticket, target, context.effectiveAt),
      previousStatus: ticket.status,
      newStatus: target,
      note: note === "" ? null : note,
      effectiveAt: context.effectiveAt,
    },
  };
}

/**
 * Checks an assignment against the tickets as they stand now. Only unresolved tickets can be
 * (re)assigned, only to a different team member who can handle tickets, and never to nobody.
 */
export function validateTicketAssignment(
  tickets: readonly Ticket[],
  draft: TicketAssignmentDraft,
  context: TicketUpdateContext,
): TicketAssignmentValidation {
  const errors: TicketAssignmentErrors = {};
  const ticket = tickets.find((t) => t.id === draft.ticketId) ?? null;

  const problem = ticketProblem(ticket, context);
  if (problem) {
    errors.ticket = problem;
  } else if (ticket && ticket.status === "resolved") {
    errors.ticket = { code: "ticket-resolved", message: "Resolved tickets cannot be reassigned. Reopen it first." };
  } else if (ticket && isFinalTicket(ticket)) {
    errors.ticket = { code: "ticket-closed", message: "Closed tickets are final and cannot be reassigned." };
  }

  const member = draft.assigneeId === null ? null : (context.members.find((m) => m.id === draft.assigneeId) ?? null);
  if (draft.assigneeId === null) {
    errors.assignee = { code: "assignee-missing", message: "Choose a team member. A ticket cannot be left without an owner." };
  } else if (!member) {
    errors.assignee = { code: "assignee-not-found", message: `${draft.assigneeId} is not in the team.` };
  } else if (!canHandleTickets(member)) {
    errors.assignee = { code: "assignee-ineligible", message: `${member.name} cannot own support tickets.` };
  } else if (ticket && ticket.assigneeId === member.id) {
    errors.assignee = { code: "assignee-unchanged", message: `${member.name} already owns this ticket.` };
  }

  const note = normalizeTicketNote(draft.note);
  const noteError = noteProblem(note, null);
  if (noteError) errors.note = noteError;

  if (!ticket || !member || Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    preview: {
      ticket,
      result: reassignedTicket(ticket, member.id, context.effectiveAt),
      previousAssigneeId: ticket.assigneeId,
      newAssigneeId: member.id,
      note: note === "" ? null : note,
      effectiveAt: context.effectiveAt,
    },
  };
}

/**
 * Checks an internal note against the tickets as they stand now (Scope B).
 * Internal notes stay in the session ledger and never message customers or change status/owner.
 */
export function validateTicketNote(
  tickets: readonly Ticket[],
  draft: TicketNoteDraft,
  context: Pick<TicketUpdateContext, "effectiveAt">,
): TicketNoteValidation {
  const errors: TicketNoteErrors = {};
  const ticket = tickets.find((t) => t.id === draft.ticketId) ?? null;

  if (!ticket) {
    errors.ticket = { code: "ticket-not-found", message: "This ticket is not in the sample data, so a note cannot be added." };
  } else if (isBefore(context.effectiveAt, latestTicketTime(ticket))) {
    errors.ticket = {
      code: "time-before-record",
      message: "This ticket was updated after the sample time, so an update cannot be recorded against it.",
    };
  } else if (isFinalTicket(ticket)) {
    errors.ticket = { code: "ticket-closed", message: "Closed tickets are final and cannot take new notes." };
  }

  const note = normalizeTicketNote(draft.note);
  const noteErr = noteProblem(note, "Enter an internal note.");
  if (noteErr) errors.note = noteErr;

  if (!ticket || Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    preview: {
      ticket,
      result: { ...ticket, updatedAt: context.effectiveAt },
      note,
      effectiveAt: context.effectiveAt,
    },
  };
}

/**
 * The tickets with the session's updates applied, in ledger order. Pure: returns a new array, never
 * changes `tickets` or the ledger, and unchanged records keep their identity. Entries for tickets
 * not in `tickets` are skipped, so a page may pass just the tickets it shows. Throws on an entry
 * the record functions could never have appended (wrong starting state, a disallowed transition,
 * an assignment of a resolved or closed ticket, or a time before the record's own).
 */
export function applyTicketUpdates(tickets: readonly Ticket[], ledger: TicketUpdateLedger): Ticket[] {
  const current = new Map(tickets.map((t) => [t.id, t]));
  for (const entry of ledger) {
    const ticket = current.get(entry.ticketId);
    if (!ticket) continue;
    const early = isBefore(entry.effectiveAt, latestTicketTime(ticket));
    if (entry.kind === "status") {
      if (early || ticket.status !== entry.previousStatus || !isAllowedTicketTransition(entry.previousStatus, entry.newStatus)) {
        throw new RangeError(
          `Update #${entry.sequence} (${entry.previousStatus} → ${entry.newStatus}) cannot apply to ${entry.ticketId}, which is ${ticket.status}.`,
        );
      }
      current.set(entry.ticketId, changedTicketStatus(ticket, entry.newStatus, entry.effectiveAt));
    } else if (entry.kind === "assignment") {
      if (early || !isOpenTicket(ticket) || ticket.assigneeId !== entry.previousAssigneeId || entry.newAssigneeId === entry.previousAssigneeId) {
        throw new RangeError(
          `Update #${entry.sequence} (assign ${entry.previousAssigneeId ?? "nobody"} → ${entry.newAssigneeId}) cannot apply to ${entry.ticketId}.`,
        );
      }
      current.set(entry.ticketId, reassignedTicket(ticket, entry.newAssigneeId, entry.effectiveAt));
    } else {
      if (early || isFinalTicket(ticket) || entry.note.length === 0 || entry.note.length > MAX_TICKET_NOTE_LENGTH) {
        throw new RangeError(`Update #${entry.sequence} (internal note) cannot apply to ${entry.ticketId}.`);
      }
      current.set(entry.ticketId, { ...ticket, updatedAt: entry.effectiveAt });
    }
  }
  return tickets.map((t) => current.get(t.id) ?? t);
}

export type RecordTicketStatusResult =
  | { ok: true; ledger: TicketUpdateLedger; update: TicketStatusChange }
  | { ok: false; errors: TicketStatusErrors };

export type RecordTicketAssignmentResult =
  | { ok: true; ledger: TicketUpdateLedger; update: TicketAssignment }
  | { ok: false; errors: TicketAssignmentErrors };

export type RecordTicketNoteResult =
  | { ok: true; ledger: TicketUpdateLedger; update: TicketInternalNote }
  | { ok: false; errors: TicketNoteErrors };

/**
 * Re-validates a status change against the ticket as it stands after every update already in the
 * ledger, then returns a new ledger with it appended. A rejected change returns the errors only:
 * the ledger, the owner and every other record are untouched.
 */
export function recordTicketStatusChange(
  tickets: readonly Ticket[],
  ledger: TicketUpdateLedger,
  draft: TicketStatusDraft,
  context: TicketUpdateContext,
): RecordTicketStatusResult {
  const validation = validateTicketStatusChange(applyTicketUpdates(tickets, ledger), draft, context);
  if (!validation.ok) return validation;
  const { preview } = validation;
  const update: TicketStatusChange = {
    kind: "status",
    sequence: ledger.length + 1,
    ticketId: preview.ticket.id,
    previousStatus: preview.previousStatus,
    newStatus: preview.newStatus,
    note: preview.note,
    effectiveAt: preview.effectiveAt,
    execution: "simulated",
  };
  return { ok: true, ledger: [...ledger, update], update };
}

/**
 * Re-validates an assignment the same way, then returns a new ledger with it appended. A rejected
 * assignment returns the errors only: the ledger, the status and every other record are untouched.
 */
export function recordTicketAssignment(
  tickets: readonly Ticket[],
  ledger: TicketUpdateLedger,
  draft: TicketAssignmentDraft,
  context: TicketUpdateContext,
): RecordTicketAssignmentResult {
  const validation = validateTicketAssignment(applyTicketUpdates(tickets, ledger), draft, context);
  if (!validation.ok) return validation;
  const { preview } = validation;
  const update: TicketAssignment = {
    kind: "assignment",
    sequence: ledger.length + 1,
    ticketId: preview.ticket.id,
    previousAssigneeId: preview.previousAssigneeId,
    newAssigneeId: preview.newAssigneeId,
    note: preview.note,
    effectiveAt: preview.effectiveAt,
    execution: "simulated",
  };
  return { ok: true, ledger: [...ledger, update], update };
}

/**
 * Validates and appends an internal note to the ticket session ledger (Scope B).
 * Never messages a customer or changes status, owner, escalations, dispatches or stock.
 */
export function recordTicketNote(
  tickets: readonly Ticket[],
  ledger: TicketUpdateLedger,
  draft: TicketNoteDraft,
  context: Pick<TicketUpdateContext, "effectiveAt">,
): RecordTicketNoteResult {
  const validation = validateTicketNote(applyTicketUpdates(tickets, ledger), draft, context);
  if (!validation.ok) return validation;
  const { preview } = validation;
  const update: TicketInternalNote = {
    kind: "note",
    sequence: ledger.length + 1,
    ticketId: preview.ticket.id,
    note: preview.note,
    effectiveAt: preview.effectiveAt,
    execution: "simulated",
  };
  return { ok: true, ledger: [...ledger, update], update };
}

/** One ticket's session updates of all kinds, newest first. */
export function ticketHistory(ledger: TicketUpdateLedger, ticketId: TicketId): TicketUpdate[] {
  return ledger.filter((entry) => entry.ticketId === ticketId).reverse();
}

/** One status change a person could ask for, and whether the rules allow it right now. */
export type TicketStatusOption = {
  target: TicketChangeTarget;
  label: string;
  /** The required-note prompt (resolution note or reopening reason); null when a note is optional. */
  notePrompt: string | null;
} & ({ available: true } | { available: false; reason: string });

/**
 * Every status change for a ticket as it stands now, in lifecycle order, each marked available or
 * blocked with a reader-facing reason. Uses the same rules as validateTicketStatusChange.
 */
export function ticketStatusOptions(
  ticket: Ticket,
  context: Pick<TicketUpdateContext, "members" | "escalations">,
): TicketStatusOption[] {
  return TICKET_CHANGE_TARGETS.map((target): TicketStatusOption => {
    const base = { target, label: ticketActionLabel(ticket.status, target), notePrompt: requiredNotePrompt(ticket.status, target) };
    const problem = targetProblem(ticket, target, context);
    return problem ? { ...base, available: false, reason: problem.message } : { ...base, available: true };
  });
}

/** True when the ticket can be (re)assigned at all: it is not resolved or closed. */
export function canReassign(ticket: Pick<Ticket, "status">): boolean {
  return isOpenTicket(ticket);
}

/** One team member who could own a ticket, with the facts a person needs to choose. */
export type TicketOwnerCandidate = {
  member: TicketMember;
  /** Unresolved tickets they own now (session updates included when the list passed has them). */
  unresolvedOwned: number;
  /** They speak the language the customer used. */
  speaksCustomerLanguage: boolean;
  /** They already own this ticket (not selectable). */
  current: boolean;
};

/** Everyone who can own support tickets, in team order. Makes no recommendation. */
export function ticketOwnerCandidates(
  ticket: Pick<Ticket, "language" | "assigneeId">,
  members: readonly TicketMember[],
  tickets: readonly Ticket[],
): TicketOwnerCandidate[] {
  return members.filter(canHandleTickets).map((member) => ({
    member,
    unresolvedOwned: tickets.filter((t) => isOpenTicket(t) && t.assigneeId === member.id).length,
    speaksCustomerLanguage: member.languages.includes(ticket.language),
    current: ticket.assigneeId === member.id,
  }));
}

/** Whole minutes since the ticket was created. */
export function ticketAgeMinutes(ticket: Pick<Ticket, "createdAt">, now: ISODateTime): number {
  return Math.max(0, Math.floor((toEpochMs(now) - toEpochMs(ticket.createdAt)) / 60_000));
}

/* ─── The queue ──────────────────────────────────────────────────────────────────────────────── */

/**
 * The operational queue order: unresolved tickets first, urgent → high → medium → low, oldest first
 * within a priority; then resolved and closed tickets, most recently updated first. The ticket ID
 * breaks every remaining tie, so the order is fully deterministic.
 */
export function compareTicketQueue(a: Ticket, b: Ticket): number {
  const aOpen = isOpenTicket(a);
  if (aOpen !== isOpenTicket(b)) return aOpen ? -1 : 1;
  const byId = a.id.localeCompare(b.id);
  if (aOpen) {
    return PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] || toEpochMs(a.createdAt) - toEpochMs(b.createdAt) || byId;
  }
  return toEpochMs(b.updatedAt) - toEpochMs(a.updatedAt) || byId;
}

/** A new array in queue order. Never changes `tickets`. */
export function orderTicketQueue(tickets: readonly Ticket[]): Ticket[] {
  return [...tickets].sort(compareTicketQueue);
}

export type TicketQueueSummary = TicketSummary & {
  byStatus: Record<TicketStatus, number>;
  /** Unresolved and urgent. */
  urgent: number;
  /** Tickets with an escalation still awaiting a supervisor decision. */
  escalated: number;
  /** Unresolved tickets open for more than 24 hours (Open > 24h). */
  overdue: number;
};

export function summarizeTicketQueue(
  tickets: readonly Ticket[],
  escalations: readonly TicketEscalation[],
  now?: ISODateTime,
): TicketQueueSummary {
  const byStatus = Object.fromEntries(TICKET_STATUSES.map((s) => [s, tickets.filter((t) => t.status === s).length])) as Record<
    TicketStatus,
    number
  >;
  return {
    ...summarizeTickets(tickets),
    byStatus,
    urgent: tickets.filter((t) => isOpenTicket(t) && t.priority === "urgent").length,
    escalated: tickets.filter((t) => isEscalatedTicket(t, escalations)).length,
    overdue: now ? tickets.filter((t) => isOverdueTicket(t, now)).length : 0,
  };
}
