import type {
  CustomerId,
  DispatchId,
  ISODateTime,
  MemberId,
  ProductId,
} from "@/lib/domain/common";
import { isBefore, isSameBusinessDay, toEpochMs } from "@/lib/domain/time";
import { canDeliver, type TeamMember } from "@/lib/domain/workspace";

export const DISPATCH_STATUSES = [
  "scheduled",
  "packed",
  "in-transit",
  "delivered",
  "cancelled",
] as const;
export type DispatchStatus = (typeof DISPATCH_STATUSES)[number];

/** Dispatches still moving through the pipeline. */
export const ACTIVE_DISPATCH_STATUSES: readonly DispatchStatus[] = ["scheduled", "packed", "in-transit"];

export const DISPATCH_STATUS_LABELS: Record<DispatchStatus, string> = {
  scheduled: "Scheduled",
  packed: "Packed",
  "in-transit": "In transit",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

export type DispatchItem = { productId: ProductId; quantity: number };

export type Dispatch = {
  id: DispatchId;
  /** Sales-order reference the dispatch fulfils. */
  orderRef: `SO-${string}`;
  customerId: CustomerId;
  /** City-level delivery destination. */
  destination: { city: string; state: string };
  items: DispatchItem[];
  status: DispatchStatus;
  /** Delivery team member; null when not yet assigned (or cancelled before assignment). */
  assigneeId: MemberId | null;
  createdAt: ISODateTime;
  scheduledFor: ISODateTime;
  /** Promised delivery time; a still-active dispatch past this is delayed. */
  expectedBy: ISODateTime;
  dispatchedAt: ISODateTime | null;
  deliveredAt: ISODateTime | null;
  updatedAt: ISODateTime;
};

export function isActiveDispatch(dispatch: Pick<Dispatch, "status">): boolean {
  return ACTIVE_DISPATCH_STATUSES.includes(dispatch.status);
}

/** Still active and past its promised delivery time. Derived, never stored. */
export function isDelayed(dispatch: Pick<Dispatch, "status" | "expectedBy">, now: ISODateTime): boolean {
  return isActiveDispatch(dispatch) && isBefore(dispatch.expectedBy, now);
}

export type DispatchSummary = {
  total: number;
  active: number;
  delayed: number;
  /** Active and promised for today (includes ones already late today). */
  dueToday: number;
  deliveredToday: number;
  /** Active dispatches by pipeline stage; the counts sum to `active`. */
  activeByStatus: { scheduled: number; packed: number; "in-transit": number };
};

/** True when `value` is shaped like a dispatch ID ("DSP-…"). Says nothing about whether it exists. */
export function isDispatchId(value: string): value is DispatchId {
  return /^DSP-[A-Za-z0-9-]+$/.test(value);
}

/** Still active and promised for today's business date (including dispatches already late today). */
export function isDueToday(dispatch: Pick<Dispatch, "status" | "expectedBy">, now: ISODateTime): boolean {
  return isActiveDispatch(dispatch) && isSameBusinessDay(dispatch.expectedBy, now);
}

/** Delivered on today's business date. */
export function isDeliveredToday(dispatch: Pick<Dispatch, "status" | "deliveredAt">, now: ISODateTime): boolean {
  return dispatch.status === "delivered" && dispatch.deliveredAt !== null && isSameBusinessDay(dispatch.deliveredAt, now);
}

/** Whole minutes past the promised delivery time for a delayed dispatch; null when it is not delayed. */
export function overdueMinutes(dispatch: Pick<Dispatch, "status" | "expectedBy">, now: ISODateTime): number | null {
  return isDelayed(dispatch, now) ? Math.floor((toEpochMs(now) - toEpochMs(dispatch.expectedBy)) / 60_000) : null;
}

/** Every derived timing fact about one dispatch, for lists, filters and the review step. */
export type DispatchTiming = {
  active: boolean;
  delayed: boolean;
  dueToday: boolean;
  deliveredToday: boolean;
  overdueMinutes: number | null;
};

export function dispatchTiming(dispatch: Dispatch, now: ISODateTime): DispatchTiming {
  return {
    active: isActiveDispatch(dispatch),
    delayed: isDelayed(dispatch, now),
    dueToday: isDueToday(dispatch, now),
    deliveredToday: isDeliveredToday(dispatch, now),
    overdueMinutes: overdueMinutes(dispatch, now),
  };
}

export function summarizeDispatches(dispatches: readonly Dispatch[], now: ISODateTime): DispatchSummary {
  const active = dispatches.filter(isActiveDispatch);
  return {
    total: dispatches.length,
    active: active.length,
    delayed: active.filter((d) => isDelayed(d, now)).length,
    dueToday: active.filter((d) => isDueToday(d, now)).length,
    deliveredToday: dispatches.filter((d) => isDeliveredToday(d, now)).length,
    activeByStatus: {
      scheduled: active.filter((d) => d.status === "scheduled").length,
      packed: active.filter((d) => d.status === "packed").length,
      "in-transit": active.filter((d) => d.status === "in-transit").length,
    },
  };
}

/* ─── Lifecycle ──────────────────────────────────────────────────────────────────────────────── */

/** The forward lifecycle, in order. Cancelled sits outside it. */
export const DISPATCH_LIFECYCLE = ["scheduled", "packed", "in-transit", "delivered"] as const satisfies readonly DispatchStatus[];

/** Final statuses: once delivered or cancelled, a dispatch never changes status again. */
export const FINAL_DISPATCH_STATUSES: readonly DispatchStatus[] = ["delivered", "cancelled"];

export function isFinalDispatch(dispatch: Pick<Dispatch, "status">): boolean {
  return FINAL_DISPATCH_STATUSES.includes(dispatch.status);
}

/**
 * Every allowed status change: forward one stage at a time, and cancellation only before the
 * dispatch leaves (scheduled or packed). Nothing ever moves back, and final statuses have no exits.
 * Exactly five of the 25 status pairs are allowed.
 */
export const DISPATCH_TRANSITIONS: Readonly<Record<DispatchStatus, readonly DispatchStatus[]>> = {
  scheduled: ["packed", "cancelled"],
  packed: ["in-transit", "cancelled"],
  "in-transit": ["delivered"],
  delivered: [],
  cancelled: [],
};

export function isAllowedTransition(from: DispatchStatus, to: DispatchStatus): boolean {
  return DISPATCH_TRANSITIONS[from].includes(to);
}

/** The statuses a person can choose to move a dispatch to. Scheduled is never a target. */
export const DISPATCH_CHANGE_TARGETS = ["packed", "in-transit", "delivered", "cancelled"] as const satisfies readonly DispatchStatus[];
export type DispatchChangeTarget = (typeof DISPATCH_CHANGE_TARGETS)[number];

export const DISPATCH_ACTION_LABELS: Record<DispatchChangeTarget, string> = {
  packed: "Mark as packed",
  "in-transit": "Mark as in transit",
  delivered: "Mark as delivered",
  cancelled: "Cancel dispatch",
};

/** Why a status pair is not an allowed transition. */
export type TransitionBlock = "repeat" | "final" | "backward" | "skips-stage" | "already-dispatched";

/** Null when `from → to` is allowed; otherwise the rule it breaks. A repeat is reported before finality. */
export function transitionBlock(from: DispatchStatus, to: DispatchStatus): TransitionBlock | null {
  if (from === to) return "repeat";
  if (isFinalDispatch({ status: from })) return "final";
  if (isAllowedTransition(from, to)) return null;
  if (to === "cancelled") return "already-dispatched";
  const stage = (s: DispatchStatus) => (DISPATCH_LIFECYCLE as readonly DispatchStatus[]).indexOf(s);
  return stage(to) < stage(from) ? "backward" : "skips-stage";
}

const lower = (status: DispatchStatus) => DISPATCH_STATUS_LABELS[status].toLowerCase();

/** A reader-facing explanation of a blocked transition. */
export function describeTransitionBlock(from: DispatchStatus, to: DispatchStatus, block: TransitionBlock): string {
  switch (block) {
    case "repeat":
      return `It is already ${lower(from)}.`;
    case "final":
      return `${DISPATCH_STATUS_LABELS[from]} dispatches are final: no further status change is possible.`;
    case "backward":
      return to === "scheduled"
        ? "A dispatch never moves back to scheduled."
        : `It is already ${lower(from)}, and a dispatch never moves back to an earlier stage.`;
    case "skips-stage":
      if (from === "scheduled" && to === "delivered") return "Pack it and mark it in transit first.";
      return from === "scheduled" ? "Mark it as packed first." : "Mark it as in transit first.";
    case "already-dispatched":
      return "It has already left for delivery. Returns are not part of this sample workflow, so it cannot be cancelled.";
  }
}

/* ─── Simulated status changes ───────────────────────────────────────────────────────────────── */

export const MAX_DISPATCH_NOTE_LENGTH = 200;

/** Team members as the transition rules need them (the delivery-role check). */
export type DispatchMember = Pick<TeamMember, "id" | "name" | "role">;

/** What every status change is checked and stamped against. */
export type DispatchChangeContext = {
  /** The team, or at least the dispatch's assignee: moving to in transit needs a delivery-role assignee. */
  members: readonly DispatchMember[];
  /** When the change takes effect: always the sample snapshot time, never the real clock. */
  effectiveAt: ISODateTime;
};

/** A status change exactly as chosen in the form, before validation. */
export type DispatchChangeDraft = {
  /** Any string: an unknown or malformed ID is reported as a validation error. */
  dispatchId: string;
  target: DispatchStatus | null;
  /** Required reason when cancelling; an optional note for every other change. As typed. */
  reason: string;
};

/**
 * One confirmed status change. Nothing is written to the sample records, no courier, customer or
 * warehouse is contacted and no stock moves. `execution` is "simulated" for a change kept only in
 * this browser tab's session ledger, and "saved" for one saved in the backend's local demo store
 * (loaded back into the ledger on every page load).
 */
export type DispatchStatusChange = {
  /** Order of confirmation in this session: 1, 2, 3… Never reused until the ledger is reset. */
  sequence: number;
  dispatchId: DispatchId;
  previousStatus: DispatchStatus;
  newStatus: DispatchStatus;
  /** The cancellation reason, or the optional note; normalised. Null when no note was given. */
  reason: string | null;
  /** The sample snapshot time the change was recorded at. */
  effectiveAt: ISODateTime;
  execution: "simulated" | "saved";
};

/** Confirmed changes in confirmation order. Append-only: entries are never changed or removed. */
export type DispatchChangeLedger = readonly DispatchStatusChange[];

export type DispatchChangeField = "dispatch" | "target" | "reason";

export type DispatchChangeErrorCode =
  | "dispatch-not-found"
  | "time-before-record"
  | "target-missing"
  | `target-${TransitionBlock}`
  | "assignee-missing"
  | "assignee-not-delivery"
  | "reason-missing"
  | "reason-too-long";

export type DispatchChangeErrors = Partial<Record<DispatchChangeField, { code: DispatchChangeErrorCode; message: string }>>;

/** A valid change, ready to confirm: the dispatch now (after earlier session changes) and after. */
export type DispatchChangePreview = {
  dispatch: Dispatch;
  result: Dispatch;
  previousStatus: DispatchStatus;
  newStatus: DispatchStatus;
  reason: string | null;
  effectiveAt: ISODateTime;
};

export type DispatchChangeValidation = { ok: true; preview: DispatchChangePreview } | { ok: false; errors: DispatchChangeErrors };

/** Trimmed, with every run of whitespace (including line breaks) collapsed to one space. */
export function normalizeDispatchNote(note: string): string {
  return note.trim().replace(/\s+/g, " ");
}

/** The latest moment the record itself states. A change may not take effect before it. */
function latestRecordTime(dispatch: Dispatch): ISODateTime {
  return [dispatch.createdAt, dispatch.dispatchedAt, dispatch.deliveredAt, dispatch.updatedAt]
    .filter((t): t is ISODateTime => t !== null)
    .reduce((latest, t) => (isBefore(latest, t) ? t : latest));
}

/** The assignee rule for leaving the warehouse: null when satisfied, otherwise the problem. */
function assigneeProblem(
  dispatch: Dispatch,
  members: readonly DispatchMember[],
): { code: "assignee-missing" | "assignee-not-delivery"; message: string } | null {
  if (dispatch.assigneeId === null) {
    return { code: "assignee-missing", message: "Assign a delivery team member before marking it in transit." };
  }
  const member = members.find((m) => m.id === dispatch.assigneeId);
  if (!member) {
    return {
      code: "assignee-missing",
      message: `The assigned team member (${dispatch.assigneeId}) is not in the team, so it cannot be marked in transit.`,
    };
  }
  if (!canDeliver(member)) {
    return {
      code: "assignee-not-delivery",
      message: `${member.name} is not in the delivery team. Only a delivery team member can take a dispatch out.`,
    };
  }
  return null;
}

/** The record after a change: status and update time, plus the dispatch or delivery time it implies. */
function changedDispatch(dispatch: Dispatch, newStatus: DispatchStatus, at: ISODateTime): Dispatch {
  return {
    ...dispatch,
    status: newStatus,
    dispatchedAt: newStatus === "in-transit" ? at : dispatch.dispatchedAt,
    deliveredAt: newStatus === "delivered" ? at : dispatch.deliveredAt,
    updatedAt: at,
  };
}

/**
 * Checks a draft against the dispatches as they stand now (pass the session-adjusted list).
 * Returns a preview of the change, or every problem at once, each with a message for its field.
 */
export function validateDispatchChange(
  dispatches: readonly Dispatch[],
  draft: DispatchChangeDraft,
  context: DispatchChangeContext,
): DispatchChangeValidation {
  const errors: DispatchChangeErrors = {};
  const dispatch = dispatches.find((d) => d.id === draft.dispatchId) ?? null;
  const { target } = draft;

  if (!dispatch) {
    errors.dispatch = { code: "dispatch-not-found", message: "This dispatch is not in the sample data, so its status cannot be changed." };
  } else if (isBefore(context.effectiveAt, latestRecordTime(dispatch))) {
    errors.dispatch = {
      code: "time-before-record",
      message: "This dispatch was updated after the sample time, so a change cannot be recorded against it.",
    };
  }

  if (target === null) {
    errors.target = { code: "target-missing", message: "Choose the new status." };
  } else if (dispatch) {
    const block = transitionBlock(dispatch.status, target);
    if (block) {
      errors.target = { code: `target-${block}`, message: describeTransitionBlock(dispatch.status, target, block) };
    } else if (target === "in-transit") {
      const problem = assigneeProblem(dispatch, context.members);
      if (problem) errors.target = problem;
    }
  }

  const reason = normalizeDispatchNote(draft.reason);
  if (target === "cancelled" && reason === "") {
    errors.reason = { code: "reason-missing", message: "Enter a reason for cancelling this dispatch." };
  } else if (reason.length > MAX_DISPATCH_NOTE_LENGTH) {
    errors.reason = {
      code: "reason-too-long",
      message: `Shorten it to ${MAX_DISPATCH_NOTE_LENGTH} characters or fewer (it has ${reason.length}).`,
    };
  }

  if (!dispatch || target === null || Object.keys(errors).length > 0) return { ok: false, errors };

  return {
    ok: true,
    preview: {
      dispatch,
      result: changedDispatch(dispatch, target, context.effectiveAt),
      previousStatus: dispatch.status,
      newStatus: target,
      reason: reason === "" ? null : reason,
      effectiveAt: context.effectiveAt,
    },
  };
}

/**
 * The dispatches with the session's status changes applied, in ledger order. Pure: returns a new
 * array and never changes `dispatches` or the ledger; unchanged records keep their identity.
 * Entries for dispatches not in `dispatches` are skipped, so a page may pass just the dispatches
 * it shows. Throws on an entry that recordDispatchChange could never have appended (wrong starting
 * status, a disallowed transition, or a time before the record's own).
 */
export function applyDispatchChanges(dispatches: readonly Dispatch[], ledger: DispatchChangeLedger): Dispatch[] {
  const current = new Map(dispatches.map((d) => [d.id, d]));
  for (const entry of ledger) {
    const dispatch = current.get(entry.dispatchId);
    if (!dispatch) continue;
    if (
      dispatch.status !== entry.previousStatus ||
      !isAllowedTransition(entry.previousStatus, entry.newStatus) ||
      isBefore(entry.effectiveAt, latestRecordTime(dispatch))
    ) {
      throw new RangeError(
        `Change #${entry.sequence} (${entry.previousStatus} → ${entry.newStatus}) cannot apply to ${entry.dispatchId}, which is ${dispatch.status}.`,
      );
    }
    current.set(entry.dispatchId, changedDispatch(dispatch, entry.newStatus, entry.effectiveAt));
  }
  return dispatches.map((d) => current.get(d.id) ?? d);
}

export type RecordDispatchChangeResult =
  | { ok: true; ledger: DispatchChangeLedger; change: DispatchStatusChange }
  | { ok: false; errors: DispatchChangeErrors };

/**
 * Re-validates a draft against the dispatch as it stands after every change already in the ledger,
 * then returns a new ledger with it appended. Existing entries are never changed, reordered or
 * removed, so confirming the same change twice is rejected as a repeat. Rejected drafts leave the
 * ledger untouched.
 */
export function recordDispatchChange(
  dispatches: readonly Dispatch[],
  ledger: DispatchChangeLedger,
  draft: DispatchChangeDraft,
  context: DispatchChangeContext,
): RecordDispatchChangeResult {
  const validation = validateDispatchChange(applyDispatchChanges(dispatches, ledger), draft, context);
  if (!validation.ok) return validation;
  const { preview } = validation;
  const change: DispatchStatusChange = {
    sequence: ledger.length + 1,
    dispatchId: preview.dispatch.id,
    previousStatus: preview.previousStatus,
    newStatus: preview.newStatus,
    reason: preview.reason,
    effectiveAt: preview.effectiveAt,
    execution: "simulated",
  };
  return { ok: true, ledger: [...ledger, change], change };
}

/** One dispatch's session changes, newest first. */
export function dispatchHistory(ledger: DispatchChangeLedger, dispatchId: DispatchId): DispatchStatusChange[] {
  return ledger.filter((entry) => entry.dispatchId === dispatchId).reverse();
}

/** One change a person could ask for, and whether the rules allow it right now (with the reason if not). */
export type DispatchActionOption =
  | { target: DispatchChangeTarget; label: string; available: true }
  | { target: DispatchChangeTarget; label: string; available: false; reason: string };

/**
 * Every status change for a dispatch as it stands now, in lifecycle order, each marked available or
 * blocked with a reader-facing reason. Uses the same rules as validateDispatchChange.
 */
export function dispatchActionOptions(dispatch: Dispatch, members: readonly DispatchMember[]): DispatchActionOption[] {
  return DISPATCH_CHANGE_TARGETS.map((target): DispatchActionOption => {
    const label = DISPATCH_ACTION_LABELS[target];
    const block = transitionBlock(dispatch.status, target);
    if (block) return { target, label, available: false, reason: describeTransitionBlock(dispatch.status, target, block) };
    const problem = target === "in-transit" ? assigneeProblem(dispatch, members) : null;
    return problem ? { target, label, available: false, reason: problem.message } : { target, label, available: true };
  });
}
