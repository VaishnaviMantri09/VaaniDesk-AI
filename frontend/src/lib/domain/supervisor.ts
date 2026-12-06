import {
  type EscalationId,
  type ISODateTime,
  isHighPriority,
  type MemberId,
  PRIORITIES,
  type Priority,
  PRIORITY_RANK,
  type RecordRef,
} from "@/lib/domain/common";
import { isBefore, toEpochMs } from "@/lib/domain/time";
import { canSupervise, TEAM_ROLE_LABELS, type TeamMember } from "@/lib/domain/workspace";

export const ESCALATION_STATUSES = ["pending", "acknowledged", "resolved", "dismissed"] as const;
export type EscalationStatus = (typeof ESCALATION_STATUSES)[number];

/** Awaiting a supervisor's decision. */
export const UNRESOLVED_ESCALATION_STATUSES: readonly EscalationStatus[] = ["pending", "acknowledged"];

export const ESCALATION_STATUS_LABELS: Record<EscalationStatus, string> = {
  pending: "Pending",
  acknowledged: "Acknowledged",
  resolved: "Resolved",
  dismissed: "Dismissed",
};

/** The operational record an escalation is about. */
export type EscalationSource = Extract<RecordRef, { kind: "ticket" | "dispatch" | "assistant-session" }>;

export type EscalationRaisedBy = { kind: "assistant" } | { kind: "member"; id: MemberId };

/** A case handed to a human supervisor for review or approval. */
export type Escalation = {
  id: EscalationId;
  source: EscalationSource;
  raisedBy: EscalationRaisedBy;
  reason: string;
  priority: Priority;
  /** Must be someone who can supervise (owner or operations manager). */
  supervisorId: MemberId;
  status: EscalationStatus;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  /** When it was resolved or dismissed. */
  closedAt: ISODateTime | null;
  resolutionNote: string | null;
};

export function isUnresolvedEscalation(escalation: Pick<Escalation, "status">): boolean {
  return UNRESOLVED_ESCALATION_STATUSES.includes(escalation.status);
}

export type EscalationSummary = {
  total: number;
  /** Pending or acknowledged: shown as "pending escalations". */
  unresolved: number;
  /** Unresolved and high or urgent priority. */
  highPriority: number;
};

export function summarizeEscalations(escalations: readonly Escalation[]): EscalationSummary {
  const unresolved = escalations.filter(isUnresolvedEscalation);
  return {
    total: escalations.length,
    unresolved: unresolved.length,
    highPriority: unresolved.filter((e) => isHighPriority(e.priority)).length,
  };
}

/** True when `value` is shaped like an escalation ID ("ESC-…"). Says nothing about whether it exists. */
export function isEscalationId(value: string): value is EscalationId {
  return /^ESC-[A-Za-z0-9-]+$/.test(value);
}

/* ─── Lifecycle ──────────────────────────────────────────────────────────────────────────────── */

/** Final statuses: a resolved or dismissed escalation is never decided again (no reopening). */
export const FINAL_ESCALATION_STATUSES: readonly EscalationStatus[] = ["resolved", "dismissed"];

export function isFinalEscalation(escalation: Pick<Escalation, "status">): boolean {
  return FINAL_ESCALATION_STATUSES.includes(escalation.status);
}

/**
 * Every allowed decision. A pending escalation can be acknowledged, resolved or dismissed; an
 * acknowledged one resolved or dismissed. Resolved and dismissed are final, and nothing returns to
 * pending. Exactly five of the 16 status pairs are allowed.
 */
export const ESCALATION_TRANSITIONS: Readonly<Record<EscalationStatus, readonly EscalationStatus[]>> = {
  pending: ["acknowledged", "resolved", "dismissed"],
  acknowledged: ["resolved", "dismissed"],
  resolved: [],
  dismissed: [],
};

export function isAllowedEscalationTransition(from: EscalationStatus, to: EscalationStatus): boolean {
  return ESCALATION_TRANSITIONS[from].includes(to);
}

/** The decisions a supervisor can make, named by the status each leads to. Pending is never a target. */
export const ESCALATION_DECISIONS = ["acknowledged", "resolved", "dismissed"] as const satisfies readonly EscalationStatus[];
export type EscalationDecision = (typeof ESCALATION_DECISIONS)[number];

export const ESCALATION_DECISION_LABELS: Record<EscalationDecision, string> = {
  acknowledged: "Acknowledge",
  resolved: "Resolve",
  dismissed: "Dismiss",
};

/** Why a status pair is not an allowed transition. */
export type EscalationTransitionBlock = "repeat" | "final" | "back-to-pending";

/** Null when `from → to` is allowed; otherwise the rule it breaks. A repeat is reported before finality. */
export function escalationTransitionBlock(from: EscalationStatus, to: EscalationStatus): EscalationTransitionBlock | null {
  if (from === to) return "repeat";
  if (isFinalEscalation({ status: from })) return "final";
  if (isAllowedEscalationTransition(from, to)) return null;
  return "back-to-pending";
}

const lowerStatus = (status: EscalationStatus) => ESCALATION_STATUS_LABELS[status].toLowerCase();

/** A reader-facing explanation of a blocked transition. */
export function describeEscalationTransitionBlock(from: EscalationStatus, to: EscalationStatus, block: EscalationTransitionBlock): string {
  switch (block) {
    case "repeat":
      return `It is already ${lowerStatus(from)}.`;
    case "final":
      return `${ESCALATION_STATUS_LABELS[from]} escalations are final: no further decision is possible.`;
    case "back-to-pending":
      return `It is ${lowerStatus(from)}. An escalation never returns to pending.`;
  }
}

/* ─── Who decides ────────────────────────────────────────────────────────────────────────────── */

/** Team members as the decision rules need them. */
export type SupervisorMember = Pick<TeamMember, "id" | "name" | "role">;

export type AuthorityProblem = { code: "actor-not-found" | "actor-cannot-supervise" | "actor-not-assigned"; message: string };

/**
 * Whether `actorId` may decide the escalation, and for whom. Only someone who can supervise (the
 * owner or the operations manager) decides. The assigned supervisor decides in their own name; the
 * owner may decide anyone's escalation, on behalf of the assigned supervisor; an operations manager
 * decides only escalations assigned to them.
 */
export type EscalationAuthority = { ok: true; decidedBy: MemberId; onBehalfOf: MemberId | null } | ({ ok: false } & AuthorityProblem);

/** "Rahul Deshmukh", or a labelled placeholder when the record is unavailable. */
export function supervisorName(members: readonly Pick<SupervisorMember, "id" | "name">[], id: MemberId): string {
  return members.find((m) => m.id === id)?.name ?? `Unknown team member (${id})`;
}

export function escalationAuthority(
  escalation: Pick<Escalation, "supervisorId">,
  actorId: string,
  members: readonly SupervisorMember[],
): EscalationAuthority {
  const actor = members.find((m) => m.id === actorId);
  if (!actor) return { ok: false, code: "actor-not-found", message: `${actorId} is not in the team, so they cannot decide escalations.` };
  if (!canSupervise(actor)) {
    return {
      ok: false,
      code: "actor-cannot-supervise",
      message: `${actor.name} (${TEAM_ROLE_LABELS[actor.role]}) cannot decide escalations. Only the owner and the operations manager supervise.`,
    };
  }
  if (actor.id === escalation.supervisorId) return { ok: true, decidedBy: actor.id, onBehalfOf: null };
  if (actor.role === "owner") return { ok: true, decidedBy: actor.id, onBehalfOf: escalation.supervisorId };
  return {
    ok: false,
    code: "actor-not-assigned",
    message: `${actor.name} can decide only escalations assigned to them. This one is assigned to ${supervisorName(members, escalation.supervisorId)}; they or the owner can decide it.`,
  };
}

/* ─── Simulated decisions ────────────────────────────────────────────────────────────────────── */

export const MAX_ESCALATION_NOTE_LENGTH = 200;

/** What every decision is checked and stamped against. */
export type EscalationDecisionContext = {
  /** The team: who may decide is checked against it. */
  members: readonly SupervisorMember[];
  /** Who is deciding: the signed-in sample member. Any string: an unknown ID is reported as an error. */
  actorId: string;
  /** When the decision takes effect: always the sample snapshot time, never the real clock. */
  effectiveAt: ISODateTime;
};

/** A decision exactly as chosen in the form, before validation. */
export type EscalationDecisionDraft = {
  /** Any string: an unknown or malformed ID is reported as a validation error. */
  escalationId: string;
  target: EscalationStatus | null;
  /** Resolution note or reason for dismissing (both required); an optional note when acknowledging. As typed. */
  note: string;
};

/**
 * One confirmed simulated escalation decision. It exists only in the browser tab's session ledger:
 * nothing is written to the sample records, nobody is notified, tickets, dispatches, stock and
 * conversations are untouched, and `execution` can only be "simulated".
 */
export type EscalationDecisionEntry = {
  kind?: "decision";
  /** Order of confirmation in this session: 1, 2, 3… Never reused until reset. */
  sequence: number;
  escalationId: EscalationId;
  previousStatus: EscalationStatus;
  newStatus: EscalationStatus;
  /** Who decided: the signed-in sample member. */
  decidedBy: MemberId;
  /** The assigned supervisor, when the owner decided someone else's escalation; null otherwise. */
  onBehalfOf: MemberId | null;
  /** Normalised note; null when none was given (only possible when acknowledging). */
  note: string | null;
  /** The sample snapshot time the decision was recorded at. */
  effectiveAt: ISODateTime;
  execution: "simulated";
};

/** In-tab supervisor reassignment (Scope C). Does not change status or unblock tickets. */
export type EscalationReassignEntry = {
  kind: "reassign";
  sequence: number;
  escalationId: EscalationId;
  previousSupervisorId: MemberId;
  newSupervisorId: MemberId;
  decidedBy: MemberId;
  onBehalfOf: MemberId | null;
  note: string | null;
  effectiveAt: ISODateTime;
  execution: "simulated";
};

/** In-tab priority update (Scope C). Does not change status or unblock tickets. */
export type EscalationPriorityEntry = {
  kind: "priority";
  sequence: number;
  escalationId: EscalationId;
  previousPriority: Priority;
  newPriority: Priority;
  decidedBy: MemberId;
  onBehalfOf: MemberId | null;
  note: string | null;
  effectiveAt: ISODateTime;
  execution: "simulated";
};

/** In-tab internal note (Scope C). Does not change status, priority, supervisor, or unblock tickets. */
export type EscalationNoteEntry = {
  kind: "note";
  sequence: number;
  escalationId: EscalationId;
  decidedBy: MemberId;
  onBehalfOf: MemberId | null;
  note: string;
  effectiveAt: ISODateTime;
  execution: "simulated";
};

export type EscalationLedgerEntry =
  | EscalationDecisionEntry
  | EscalationReassignEntry
  | EscalationPriorityEntry
  | EscalationNoteEntry;

/** True when a ledger entry is a status decision (acknowledge, resolve, or dismiss). */
export function isEscalationDecisionEntry(entry: EscalationLedgerEntry): entry is EscalationDecisionEntry {
  return entry.kind === undefined || entry.kind === "decision";
}

/** Confirmed decisions and Scope C session updates in confirmation order. Append-only. */
export type EscalationDecisionLedger = readonly EscalationLedgerEntry[];

export type EscalationReassignDraft = {
  escalationId: string;
  supervisorId: string | null;
  note: string;
};

export type EscalationPriorityDraft = {
  escalationId: string;
  priority: Priority | null;
  note: string;
};

export type EscalationNoteDraft = {
  escalationId: string;
  note: string;
};

export type EscalationReassignErrors = Partial<
  Record<"escalation" | "actor" | "supervisor" | "note", { code: string; message: string }>
>;

export type EscalationPriorityErrors = Partial<
  Record<"escalation" | "actor" | "priority" | "note", { code: string; message: string }>
>;

export type EscalationNoteErrors = Partial<
  Record<"escalation" | "actor" | "note", { code: string; message: string }>
>;

export type RecordEscalationReassignResult =
  | { ok: true; ledger: EscalationDecisionLedger; entry: EscalationReassignEntry }
  | { ok: false; errors: EscalationReassignErrors };

export type RecordEscalationPriorityResult =
  | { ok: true; ledger: EscalationDecisionLedger; entry: EscalationPriorityEntry }
  | { ok: false; errors: EscalationPriorityErrors };

export type RecordEscalationNoteResult =
  | { ok: true; ledger: EscalationDecisionLedger; entry: EscalationNoteEntry }
  | { ok: false; errors: EscalationNoteErrors };

export type EscalationDecisionField = "escalation" | "actor" | "target" | "note";

export type EscalationDecisionErrorCode =
  | "escalation-not-found"
  | "time-before-record"
  | AuthorityProblem["code"]
  | "target-missing"
  | `target-${EscalationTransitionBlock}`
  | "note-missing"
  | "note-too-long";

export type EscalationFieldError = { code: EscalationDecisionErrorCode; message: string };
export type EscalationDecisionErrors = Partial<Record<EscalationDecisionField, EscalationFieldError>>;

export type EscalationDecisionPreview = {
  escalation: Escalation;
  result: Escalation;
  previousStatus: EscalationStatus;
  newStatus: EscalationStatus;
  decidedBy: MemberId;
  onBehalfOf: MemberId | null;
  note: string | null;
  effectiveAt: ISODateTime;
};

export type EscalationDecisionValidation = { ok: true; preview: EscalationDecisionPreview } | { ok: false; errors: EscalationDecisionErrors };

/** Trimmed, with every run of whitespace (including line breaks) collapsed to one space. */
export function normalizeEscalationNote(note: string): string {
  return note.trim().replace(/\s+/g, " ");
}

/** The required-note message for a decision, or null when the note is optional (acknowledging). */
export function requiredDecisionNotePrompt(target: EscalationStatus | null): string | null {
  if (target === "resolved") return "Enter a resolution note: what was decided.";
  if (target === "dismissed") return "Enter a reason for dismissing this escalation.";
  return null;
}

/** The latest moment the record itself states. A decision may not take effect before it. */
function latestEscalationTime(escalation: Escalation): ISODateTime {
  return [escalation.createdAt, escalation.updatedAt, escalation.closedAt]
    .filter((t): t is ISODateTime => t !== null)
    .reduce((latest, t) => (isBefore(latest, t) ? t : latest));
}

/**
 * The record after a decision. Acknowledging sets only the status and `updatedAt`; resolving or
 * dismissing also sets `closedAt` and the resolution note. The source, reason, priority, supervisor,
 * raiser and creation time never change.
 */
function decidedEscalation(escalation: Escalation, newStatus: EscalationStatus, note: string | null, at: ISODateTime): Escalation {
  const closing = isFinalEscalation({ status: newStatus });
  return {
    ...escalation,
    status: newStatus,
    updatedAt: at,
    closedAt: closing ? at : escalation.closedAt,
    resolutionNote: closing ? note : escalation.resolutionNote,
  };
}

function decisionNoteProblem(note: string, required: string | null): EscalationFieldError | null {
  if (required !== null && note === "") return { code: "note-missing", message: required };
  if (note.length > MAX_ESCALATION_NOTE_LENGTH) {
    return { code: "note-too-long", message: `Shorten it to ${MAX_ESCALATION_NOTE_LENGTH} characters or fewer (it has ${note.length}).` };
  }
  return null;
}

/**
 * Checks a decision against the escalations as they stand now (pass the session-adjusted list):
 * the escalation exists, the decision time is not before its own times, the acting member may decide
 * it, the transition is allowed, and the note is present when required and within the limit.
 * Returns a preview, or every problem at once, each with a message for its field.
 */
export function validateEscalationDecision(
  escalations: readonly Escalation[],
  draft: EscalationDecisionDraft,
  context: EscalationDecisionContext,
): EscalationDecisionValidation {
  const errors: EscalationDecisionErrors = {};
  const escalation = escalations.find((e) => e.id === draft.escalationId) ?? null;
  const { target } = draft;

  if (!escalation) {
    errors.escalation = { code: "escalation-not-found", message: "This escalation is not in the sample data, so it cannot be decided." };
  } else if (isBefore(context.effectiveAt, latestEscalationTime(escalation))) {
    errors.escalation = {
      code: "time-before-record",
      message: "This escalation was updated after the sample time, so a decision cannot be recorded against it.",
    };
  }

  const authority = escalation ? escalationAuthority(escalation, context.actorId, context.members) : null;
  if (authority && !authority.ok) errors.actor = { code: authority.code, message: authority.message };

  if (target === null) {
    errors.target = { code: "target-missing", message: "Choose a decision." };
  } else if (escalation) {
    const block = escalationTransitionBlock(escalation.status, target);
    if (block) errors.target = { code: `target-${block}`, message: describeEscalationTransitionBlock(escalation.status, target, block) };
  }

  const note = normalizeEscalationNote(draft.note);
  const noteError = decisionNoteProblem(note, requiredDecisionNotePrompt(target));
  if (noteError) errors.note = noteError;

  if (!escalation || !authority?.ok || target === null || Object.keys(errors).length > 0) return { ok: false, errors };
  const kept = note === "" ? null : note;
  return {
    ok: true,
    preview: {
      escalation,
      result: decidedEscalation(escalation, target, kept, context.effectiveAt),
      previousStatus: escalation.status,
      newStatus: target,
      decidedBy: authority.decidedBy,
      onBehalfOf: authority.onBehalfOf,
      note: kept,
      effectiveAt: context.effectiveAt,
    },
  };
}

/**
 * The escalations with the session's decisions applied, in ledger order. Pure: returns a new array,
 * never changes `escalations` or the ledger, and unchanged records keep their identity. Entries for
 * escalations not in `escalations` are skipped, so a page may pass just the escalations it shows.
 * Throws on an entry the record function could never have appended: a wrong starting status, a
 * disallowed transition, a time before the record's own, a missing required note, or a decider who
 * is neither the assigned supervisor nor acting on their behalf.
 */
export function applyEscalationDecisions(escalations: readonly Escalation[], ledger: EscalationDecisionLedger): Escalation[] {
  const current = new Map(escalations.map((e) => [e.id, e]));
  for (const entry of ledger) {
    const escalation = current.get(entry.escalationId);
    if (!escalation) continue;
    const consistentAuthority =
      entry.onBehalfOf === null
        ? entry.decidedBy === escalation.supervisorId
        : entry.onBehalfOf === escalation.supervisorId && entry.decidedBy !== escalation.supervisorId;
    if (isBefore(entry.effectiveAt, latestEscalationTime(escalation)) || !consistentAuthority) {
      throw new RangeError(`Entry #${entry.sequence} cannot apply to ${entry.escalationId}.`);
    }
    if (isEscalationDecisionEntry(entry)) {
      const required = requiredDecisionNotePrompt(entry.newStatus) !== null;
      if (
        escalation.status !== entry.previousStatus ||
        !isAllowedEscalationTransition(entry.previousStatus, entry.newStatus) ||
        (required && !entry.note) ||
        (entry.note !== null && entry.note.length > MAX_ESCALATION_NOTE_LENGTH)
      ) {
        throw new RangeError(
          `Decision #${entry.sequence} (${entry.previousStatus} → ${entry.newStatus}) cannot apply to ${entry.escalationId}, which is ${escalation.status}.`,
        );
      }
      current.set(entry.escalationId, decidedEscalation(escalation, entry.newStatus, entry.note, entry.effectiveAt));
    } else if (entry.kind === "reassign") {
      if (
        isFinalEscalation(escalation) ||
        escalation.supervisorId !== entry.previousSupervisorId ||
        entry.newSupervisorId === entry.previousSupervisorId ||
        (entry.note !== null && entry.note.length > MAX_ESCALATION_NOTE_LENGTH)
      ) {
        throw new RangeError(`Reassignment #${entry.sequence} cannot apply to ${entry.escalationId}.`);
      }
      current.set(entry.escalationId, { ...escalation, supervisorId: entry.newSupervisorId, updatedAt: entry.effectiveAt });
    } else if (entry.kind === "priority") {
      if (
        isFinalEscalation(escalation) ||
        escalation.priority !== entry.previousPriority ||
        entry.newPriority === entry.previousPriority ||
        (entry.note !== null && entry.note.length > MAX_ESCALATION_NOTE_LENGTH)
      ) {
        throw new RangeError(`Priority change #${entry.sequence} cannot apply to ${entry.escalationId}.`);
      }
      current.set(entry.escalationId, { ...escalation, priority: entry.newPriority, updatedAt: entry.effectiveAt });
    } else {
      if (isFinalEscalation(escalation) || entry.note.length === 0 || entry.note.length > MAX_ESCALATION_NOTE_LENGTH) {
        throw new RangeError(`Note #${entry.sequence} cannot apply to ${entry.escalationId}.`);
      }
      current.set(entry.escalationId, { ...escalation, updatedAt: entry.effectiveAt });
    }
  }
  return escalations.map((e) => current.get(e.id) ?? e);
}

export type RecordEscalationDecisionResult =
  | { ok: true; ledger: EscalationDecisionLedger; decision: EscalationDecisionEntry }
  | { ok: false; errors: EscalationDecisionErrors };

/**
 * Re-validates a decision against the escalation as it stands after every decision already in the
 * ledger, then returns a new ledger with it appended. A rejected decision returns the errors only:
 * the ledger and every record are untouched.
 */
export function recordEscalationDecision(
  escalations: readonly Escalation[],
  ledger: EscalationDecisionLedger,
  draft: EscalationDecisionDraft,
  context: EscalationDecisionContext,
): RecordEscalationDecisionResult {
  const validation = validateEscalationDecision(applyEscalationDecisions(escalations, ledger), draft, context);
  if (!validation.ok) return validation;
  const { preview } = validation;
  const decision: EscalationDecisionEntry = {
    sequence: ledger.length + 1,
    escalationId: preview.escalation.id,
    previousStatus: preview.previousStatus,
    newStatus: preview.newStatus,
    decidedBy: preview.decidedBy,
    onBehalfOf: preview.onBehalfOf,
    note: preview.note,
    effectiveAt: preview.effectiveAt,
    execution: "simulated",
  };
  return { ok: true, ledger: [...ledger, decision], decision };
}

/** Validates and appends an in-tab supervisor reassignment (Scope C), enforcing authority & finality. */
export function recordEscalationReassign(
  escalations: readonly Escalation[],
  ledger: EscalationDecisionLedger,
  draft: EscalationReassignDraft,
  context: EscalationDecisionContext,
): RecordEscalationReassignResult {
  const live = applyEscalationDecisions(escalations, ledger);
  const errors: EscalationReassignErrors = {};
  const escalation = live.find((e) => e.id === draft.escalationId) ?? null;

  if (!escalation) {
    errors.escalation = { code: "escalation-not-found", message: "This escalation is not in the sample data." };
  } else if (isBefore(context.effectiveAt, latestEscalationTime(escalation))) {
    errors.escalation = {
      code: "time-before-record",
      message: "This escalation was updated after the sample time, so an update cannot be recorded against it.",
    };
  } else if (isFinalEscalation(escalation)) {
    errors.escalation = {
      code: "escalation-final",
      message: `${ESCALATION_STATUS_LABELS[escalation.status]} escalations are final and cannot be reassigned.`,
    };
  }

  const authority = escalation ? escalationAuthority(escalation, context.actorId, context.members) : null;
  if (authority && !authority.ok) errors.actor = { code: authority.code, message: authority.message };

  const targetMember = draft.supervisorId ? (context.members.find((m) => m.id === draft.supervisorId) ?? null) : null;
  if (!draft.supervisorId) {
    errors.supervisor = { code: "supervisor-missing", message: "Choose a supervisor." };
  } else if (!targetMember) {
    errors.supervisor = { code: "supervisor-not-found", message: `${draft.supervisorId} is not in the team.` };
  } else if (!canSupervise(targetMember)) {
    errors.supervisor = {
      code: "supervisor-ineligible",
      message: `${targetMember.name} cannot supervise escalations. Choose the owner or operations manager.`,
    };
  } else if (escalation && targetMember.id === escalation.supervisorId) {
    errors.supervisor = { code: "supervisor-unchanged", message: `${targetMember.name} is already assigned to this escalation.` };
  }

  const note = normalizeEscalationNote(draft.note);
  const noteErr = decisionNoteProblem(note, null);
  if (noteErr) errors.note = noteErr;

  if (!escalation || !authority?.ok || !targetMember || Object.keys(errors).length > 0) return { ok: false, errors };
  const entry: EscalationReassignEntry = {
    kind: "reassign",
    sequence: ledger.length + 1,
    escalationId: escalation.id,
    previousSupervisorId: escalation.supervisorId,
    newSupervisorId: targetMember.id,
    decidedBy: authority.decidedBy,
    onBehalfOf: authority.onBehalfOf,
    note: note === "" ? null : note,
    effectiveAt: context.effectiveAt,
    execution: "simulated",
  };
  return { ok: true, ledger: [...ledger, entry], entry };
}

/** Validates and appends an in-tab priority change (Scope C), enforcing authority & finality. */
export function recordEscalationPriority(
  escalations: readonly Escalation[],
  ledger: EscalationDecisionLedger,
  draft: EscalationPriorityDraft,
  context: EscalationDecisionContext,
): RecordEscalationPriorityResult {
  const live = applyEscalationDecisions(escalations, ledger);
  const errors: EscalationPriorityErrors = {};
  const escalation = live.find((e) => e.id === draft.escalationId) ?? null;

  if (!escalation) {
    errors.escalation = { code: "escalation-not-found", message: "This escalation is not in the sample data." };
  } else if (isBefore(context.effectiveAt, latestEscalationTime(escalation))) {
    errors.escalation = {
      code: "time-before-record",
      message: "This escalation was updated after the sample time, so an update cannot be recorded against it.",
    };
  } else if (isFinalEscalation(escalation)) {
    errors.escalation = {
      code: "escalation-final",
      message: `${ESCALATION_STATUS_LABELS[escalation.status]} escalations are final and their priority cannot change.`,
    };
  }

  const authority = escalation ? escalationAuthority(escalation, context.actorId, context.members) : null;
  if (authority && !authority.ok) errors.actor = { code: authority.code, message: authority.message };

  if (!draft.priority || !PRIORITIES.includes(draft.priority)) {
    errors.priority = { code: "priority-missing", message: "Choose a priority level." };
  } else if (escalation && draft.priority === escalation.priority) {
    errors.priority = { code: "priority-unchanged", message: `It is already ${draft.priority} priority.` };
  }

  const note = normalizeEscalationNote(draft.note);
  const noteErr = decisionNoteProblem(note, null);
  if (noteErr) errors.note = noteErr;

  if (!escalation || !authority?.ok || !draft.priority || Object.keys(errors).length > 0) return { ok: false, errors };
  const entry: EscalationPriorityEntry = {
    kind: "priority",
    sequence: ledger.length + 1,
    escalationId: escalation.id,
    previousPriority: escalation.priority,
    newPriority: draft.priority,
    decidedBy: authority.decidedBy,
    onBehalfOf: authority.onBehalfOf,
    note: note === "" ? null : note,
    effectiveAt: context.effectiveAt,
    execution: "simulated",
  };
  return { ok: true, ledger: [...ledger, entry], entry };
}

/** Validates and appends an in-tab internal note (Scope C), enforcing authority & finality. */
export function recordEscalationNote(
  escalations: readonly Escalation[],
  ledger: EscalationDecisionLedger,
  draft: EscalationNoteDraft,
  context: EscalationDecisionContext,
): RecordEscalationNoteResult {
  const live = applyEscalationDecisions(escalations, ledger);
  const errors: EscalationNoteErrors = {};
  const escalation = live.find((e) => e.id === draft.escalationId) ?? null;

  if (!escalation) {
    errors.escalation = { code: "escalation-not-found", message: "This escalation is not in the sample data." };
  } else if (isBefore(context.effectiveAt, latestEscalationTime(escalation))) {
    errors.escalation = {
      code: "time-before-record",
      message: "This escalation was updated after the sample time, so an update cannot be recorded against it.",
    };
  } else if (isFinalEscalation(escalation)) {
    errors.escalation = {
      code: "escalation-final",
      message: `${ESCALATION_STATUS_LABELS[escalation.status]} escalations are final and cannot take new notes.`,
    };
  }

  const authority = escalation ? escalationAuthority(escalation, context.actorId, context.members) : null;
  if (authority && !authority.ok) errors.actor = { code: authority.code, message: authority.message };

  const note = normalizeEscalationNote(draft.note);
  const noteErr = decisionNoteProblem(note, "Enter an internal note.");
  if (noteErr) errors.note = noteErr;

  if (!escalation || !authority?.ok || Object.keys(errors).length > 0) return { ok: false, errors };
  const entry: EscalationNoteEntry = {
    kind: "note",
    sequence: ledger.length + 1,
    escalationId: escalation.id,
    decidedBy: authority.decidedBy,
    onBehalfOf: authority.onBehalfOf,
    note,
    effectiveAt: context.effectiveAt,
    execution: "simulated",
  };
  return { ok: true, ledger: [...ledger, entry], entry };
}

/** One escalation's session decisions and Scope C updates, newest first. */
export function escalationHistory(ledger: EscalationDecisionLedger, escalationId: EscalationId): EscalationLedgerEntry[] {
  return ledger.filter((entry) => entry.escalationId === escalationId).reverse();
}

/** One decision a supervisor could make, and whether the lifecycle allows it right now. */
export type EscalationDecisionOption = {
  target: EscalationDecision;
  label: string;
  /** The required-note prompt (resolution note or reason for dismissing); null when a note is optional. */
  notePrompt: string | null;
} & ({ available: true } | { available: false; reason: string });

/** Every decision for an escalation as it stands now, in lifecycle order, each available or blocked with a reason. */
export function escalationDecisionOptions(escalation: Pick<Escalation, "status">): EscalationDecisionOption[] {
  return ESCALATION_DECISIONS.map((target): EscalationDecisionOption => {
    const base = { target, label: ESCALATION_DECISION_LABELS[target], notePrompt: requiredDecisionNotePrompt(target) };
    const block = escalationTransitionBlock(escalation.status, target);
    return block ? { ...base, available: false, reason: describeEscalationTransitionBlock(escalation.status, target, block) } : { ...base, available: true };
  });
}

/** Whole minutes since the escalation was raised. */
export function escalationAgeMinutes(escalation: Pick<Escalation, "createdAt">, now: ISODateTime): number {
  return Math.max(0, Math.floor((toEpochMs(now) - toEpochMs(escalation.createdAt)) / 60_000));
}

/* ─── The queue ──────────────────────────────────────────────────────────────────────────────── */

/**
 * The supervisor queue order: escalations awaiting a decision first, urgent → high → medium → low,
 * oldest first within a priority (the dashboard's order); then decided ones, most recently closed
 * first. The escalation ID breaks every remaining tie, so the order is fully deterministic.
 */
export function compareEscalationQueue(a: Escalation, b: Escalation): number {
  const aOpen = isUnresolvedEscalation(a);
  if (aOpen !== isUnresolvedEscalation(b)) return aOpen ? -1 : 1;
  const byId = a.id.localeCompare(b.id);
  if (aOpen) {
    return PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] || toEpochMs(a.createdAt) - toEpochMs(b.createdAt) || byId;
  }
  return toEpochMs(b.closedAt ?? b.updatedAt) - toEpochMs(a.closedAt ?? a.updatedAt) || byId;
}

/** A new array in queue order. Never changes `escalations`. */
export function orderEscalationQueue(escalations: readonly Escalation[]): Escalation[] {
  return [...escalations].sort(compareEscalationQueue);
}

export type EscalationQueueSummary = EscalationSummary & {
  byStatus: Record<EscalationStatus, number>;
  /** Awaiting a decision and urgent. */
  urgent: number;
};

export function summarizeEscalationQueue(escalations: readonly Escalation[]): EscalationQueueSummary {
  const byStatus = Object.fromEntries(ESCALATION_STATUSES.map((s) => [s, escalations.filter((e) => e.status === s).length])) as Record<
    EscalationStatus,
    number
  >;
  return {
    ...summarizeEscalations(escalations),
    byStatus,
    urgent: escalations.filter((e) => isUnresolvedEscalation(e) && e.priority === "urgent").length,
  };
}
