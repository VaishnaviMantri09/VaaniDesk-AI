"use client";

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import {
  describeOperationError,
  type DispatchChangeRequest,
  fetchDispatchChanges,
  OperationError,
  type SavedDispatchChange,
  saveDispatchChange,
} from "@/lib/api/operations";

import {
  applyDispatchChanges,
  type Dispatch,
  type DispatchChangeContext,
  type DispatchChangeDraft,
  type DispatchChangeErrors,
  type DispatchChangeLedger,
  type DispatchStatusChange,
  recordDispatchChange,
  type RecordDispatchChangeResult,
} from "@/lib/domain/dispatches";
import {
  applyStockAdjustments,
  type Product,
  type RecordAdjustmentResult,
  recordStockAdjustment,
  type StockAdjustmentDraft,
  type StockAdjustmentLedger,
} from "@/lib/domain/inventory";
import {
  applyEscalationDecisions,
  type Escalation,
  type EscalationDecisionContext,
  type EscalationDecisionDraft,
  type EscalationDecisionLedger,
  type EscalationNoteDraft,
  type EscalationPriorityDraft,
  type EscalationReassignDraft,
  recordEscalationDecision,
  type RecordEscalationDecisionResult,
  recordEscalationNote,
  type RecordEscalationNoteResult,
  recordEscalationPriority,
  type RecordEscalationPriorityResult,
  recordEscalationReassign,
  type RecordEscalationReassignResult,
} from "@/lib/domain/supervisor";
import {
  applyTicketUpdates,
  recordTicketAssignment,
  type RecordTicketAssignmentResult,
  recordTicketNote,
  type RecordTicketNoteResult,
  recordTicketStatusChange,
  type RecordTicketStatusResult,
  type Ticket,
  type TicketAssignmentDraft,
  type TicketNoteDraft,
  type TicketSessionContext,
  type TicketStatusDraft,
  type TicketUpdateContext,
  type TicketUpdateLedger,
  withEscalationDecisions,
} from "@/lib/domain/tickets";

/**
 * The tab's four simulated-change ledgers. They are independent for writes: a stock adjustment, a
 * dispatch status change, a ticket update and an escalation decision never create or change an entry
 * in another ledger. The one read dependency: resolving a ticket is validated against the escalations
 * as decided in this tab (an escalation awaiting a decision blocks it). Decisions are final and one
 * reset clears all four together, so a recorded ticket update can never be invalidated later.
 */
type Ledgers = { stock: StockAdjustmentLedger; dispatch: DispatchChangeLedger; ticket: TicketUpdateLedger; escalation: EscalationDecisionLedger };

/** Where dispatch status changes are kept: the backend's local demo store ("saved") or this tab only. */
export type DispatchLogClient = {
  load: () => Promise<SavedDispatchChange[]>;
  save: (request: DispatchChangeRequest) => Promise<SavedDispatchChange>;
};

const BACKEND_DISPATCH_LOG: DispatchLogClient = { load: fetchDispatchChanges, save: saveDispatchChange };

export type DispatchLogState = {
  mode: "simulated" | "saved";
  status: "idle" | "loading" | "ready" | "unavailable";
  /** Saved changes, oldest first (saved mode only). */
  records: SavedDispatchChange[];
  problem: string | null;
};

export type SaveDispatchResult =
  | { ok: true; change: DispatchStatusChange; saved: SavedDispatchChange | null }
  | { ok: false; errors: DispatchChangeErrors }
  | { ok: false; failure: string };

type SessionValue = {
  ledgers: Ledgers;
  dispatchLog: DispatchLogState;
  saveDispatch: (dispatches: readonly Dispatch[], draft: DispatchChangeDraft, context: DispatchChangeContext) => Promise<SaveDispatchResult>;
  reloadDispatchLog: () => Promise<void>;
  recordStock: (products: readonly Product[], draft: StockAdjustmentDraft) => RecordAdjustmentResult;
  recordDispatch: (dispatches: readonly Dispatch[], draft: DispatchChangeDraft, context: DispatchChangeContext) => RecordDispatchChangeResult;
  recordTicketStatus: (tickets: readonly Ticket[], draft: TicketStatusDraft, context: TicketSessionContext) => RecordTicketStatusResult;
  recordTicketAssignment: (tickets: readonly Ticket[], draft: TicketAssignmentDraft, context: TicketSessionContext) => RecordTicketAssignmentResult;
  recordTicketNote: (tickets: readonly Ticket[], draft: TicketNoteDraft, context: Pick<TicketUpdateContext, "effectiveAt">) => RecordTicketNoteResult;
  recordEscalation: (
    escalations: readonly Escalation[],
    draft: EscalationDecisionDraft,
    context: EscalationDecisionContext,
  ) => RecordEscalationDecisionResult;
  reassignEscalation: (
    escalations: readonly Escalation[],
    draft: EscalationReassignDraft,
    context: EscalationDecisionContext,
  ) => RecordEscalationReassignResult;
  changeEscalationPriority: (
    escalations: readonly Escalation[],
    draft: EscalationPriorityDraft,
    context: EscalationDecisionContext,
  ) => RecordEscalationPriorityResult;
  addEscalationNote: (
    escalations: readonly Escalation[],
    draft: EscalationNoteDraft,
    context: EscalationDecisionContext,
  ) => RecordEscalationNoteResult;
  resetStock: () => void;
  resetAll: () => void;
};

const SimulationSessionContext = createContext<SessionValue | null>(null);

const EMPTY: Ledgers = { stock: [], dispatch: [], ticket: [], escalation: [] };

/**
 * Holds the tab's simulated changes for every app page: stock adjustments (Milestone 5), dispatch
 * status changes (Milestone 6), ticket updates (Milestone 7) and escalation decisions (Milestone 8),
 * as four append-only ledgers. Mounted in the (app) layout, so the ledgers survive client-side
 * navigation. They live in memory only: reloading, opening a new tab or leaving the app clears them,
 * and nothing is ever written to the data layer, a server or browser storage. Pages apply them on top
 * of the sample records with the pure domain functions, so there is exactly one copy of each record.
 */
export function SimulationSessionProvider({
  children,
  initialStockLedger = [],
  initialDispatchLedger = [],
  initialTicketLedger = [],
  initialEscalationLedger = [],
  persistDispatches = false,
  dispatchLogClient = BACKEND_DISPATCH_LOG,
}: {
  children: ReactNode;
  /**
   * Save dispatch status changes in the backend's local demo store and load them back on every page
   * load, instead of keeping them in this tab only. The app turns this on; tests and previews leave
   * it off unless they pass a `dispatchLogClient`.
   */
  persistDispatches?: boolean;
  dispatchLogClient?: DispatchLogClient;
  /** Starting entries. For tests and previews; the app always starts empty. */
  initialStockLedger?: StockAdjustmentLedger;
  initialDispatchLedger?: DispatchChangeLedger;
  initialTicketLedger?: TicketUpdateLedger;
  initialEscalationLedger?: EscalationDecisionLedger;
}) {
  const [ledgers, setLedgers] = useState<Ledgers>(() => ({
    stock: initialStockLedger,
    dispatch: initialDispatchLedger,
    ticket: initialTicketLedger,
    escalation: initialEscalationLedger,
  }));
  // The latest ledgers, readable synchronously: two confirmations in one tick both validate against
  // everything recorded before them, never against a stale render.
  const latest = useRef(ledgers);

  const commit = useCallback((next: Ledgers) => {
    latest.current = next;
    setLedgers(next);
  }, []);

  const [dispatchLog, setDispatchLog] = useState<DispatchLogState>(() => ({
    mode: persistDispatches ? "saved" : "simulated",
    status: persistDispatches ? "loading" : "idle",
    records: [],
    problem: null,
  }));

  // Saved mode: the dispatch ledger is exactly the backend's saved changes, in saved order.
  const reloadDispatchLog = useCallback(async () => {
    if (!persistDispatches) return;
    try {
      const records = await dispatchLogClient.load();
      commit({ ...latest.current, dispatch: records.map((r) => r.entry) });
      setDispatchLog({ mode: "saved", status: "ready", records, problem: null });
    } catch (error) {
      setDispatchLog((log) => ({ ...log, status: "unavailable", problem: describeOperationError(error) }));
    }
  }, [persistDispatches, dispatchLogClient, commit]);

  useEffect(() => {
    void reloadDispatchLog();
  }, [reloadDispatchLog]);

  // Validated here with the same rules first, then (saved mode) re-checked and saved by the backend.
  // The ledger changes only once the backend has saved it, so a failure records nothing.
  const saveDispatch = useCallback(
    async (dispatches: readonly Dispatch[], draft: DispatchChangeDraft, context: DispatchChangeContext): Promise<SaveDispatchResult> => {
      const local = recordDispatchChange(dispatches, latest.current.dispatch, draft, context);
      if (!local.ok) return local;
      if (!persistDispatches) {
        commit({ ...latest.current, dispatch: local.ledger });
        return { ok: true, change: local.change, saved: null };
      }
      const { change } = local;
      try {
        const saved = await dispatchLogClient.save({
          dispatchId: change.dispatchId,
          previousStatus: change.previousStatus,
          newStatus: change.newStatus,
          reason: change.reason ?? "",
        });
        commit({ ...latest.current, dispatch: [...latest.current.dispatch, saved.entry] });
        setDispatchLog((log) => ({ ...log, records: [...log.records, saved] }));
        return { ok: true, change: saved.entry, saved };
      } catch (error) {
        // Changed elsewhere (another tab): reload so the page shows the saved status.
        if (error instanceof OperationError && error.status === 409) void reloadDispatchLog();
        return { ok: false, failure: describeOperationError(error) };
      }
    },
    [persistDispatches, dispatchLogClient, commit, reloadDispatchLog],
  );

  const recordStock = useCallback(
    (products: readonly Product[], draft: StockAdjustmentDraft) => {
      const result = recordStockAdjustment(products, latest.current.stock, draft);
      if (result.ok) commit({ ...latest.current, stock: result.ledger });
      return result;
    },
    [commit],
  );

  const recordDispatch = useCallback(
    (dispatches: readonly Dispatch[], draft: DispatchChangeDraft, context: DispatchChangeContext) => {
      const result = recordDispatchChange(dispatches, latest.current.dispatch, draft, context);
      if (result.ok) commit({ ...latest.current, dispatch: result.ledger });
      return result;
    },
    [commit],
  );

  // Status changes and assignments share the ticket ledger but are validated independently: each
  // re-validates against every earlier update of both kinds, and a rejected one appends nothing.
  // `context.escalations` are the sample records: the latest escalation decisions are applied here,
  // at the moment of confirmation, so a ticket is never resolved against stale escalation state.
  const recordTicketStatus = useCallback(
    (tickets: readonly Ticket[], draft: TicketStatusDraft, context: TicketSessionContext) => {
      const { ticket, escalation } = latest.current;
      const result = recordTicketStatusChange(tickets, ticket, draft, withEscalationDecisions(context, escalation));
      if (result.ok) commit({ ...latest.current, ticket: result.ledger });
      return result;
    },
    [commit],
  );

  const recordTicketAssign = useCallback(
    (tickets: readonly Ticket[], draft: TicketAssignmentDraft, context: TicketSessionContext) => {
      const { ticket, escalation } = latest.current;
      const result = recordTicketAssignment(tickets, ticket, draft, withEscalationDecisions(context, escalation));
      if (result.ok) commit({ ...latest.current, ticket: result.ledger });
      return result;
    },
    [commit],
  );

  const recordNote = useCallback(
    (tickets: readonly Ticket[], draft: TicketNoteDraft, context: Pick<TicketUpdateContext, "effectiveAt">) => {
      const result = recordTicketNote(tickets, latest.current.ticket, draft, context);
      if (result.ok) commit({ ...latest.current, ticket: result.ledger });
      return result;
    },
    [commit],
  );

  // Decisions read no other ledger: an escalation decision never depends on a ticket, dispatch or stock.
  const recordEscalation = useCallback(
    (escalations: readonly Escalation[], draft: EscalationDecisionDraft, context: EscalationDecisionContext) => {
      const result = recordEscalationDecision(escalations, latest.current.escalation, draft, context);
      if (result.ok) commit({ ...latest.current, escalation: result.ledger });
      return result;
    },
    [commit],
  );

  const reassignEscalation = useCallback(
    (escalations: readonly Escalation[], draft: EscalationReassignDraft, context: EscalationDecisionContext) => {
      const result = recordEscalationReassign(escalations, latest.current.escalation, draft, context);
      if (result.ok) commit({ ...latest.current, escalation: result.ledger });
      return result;
    },
    [commit],
  );

  const changeEscalationPriority = useCallback(
    (escalations: readonly Escalation[], draft: EscalationPriorityDraft, context: EscalationDecisionContext) => {
      const result = recordEscalationPriority(escalations, latest.current.escalation, draft, context);
      if (result.ok) commit({ ...latest.current, escalation: result.ledger });
      return result;
    },
    [commit],
  );

  const addEscalationNote = useCallback(
    (escalations: readonly Escalation[], draft: EscalationNoteDraft, context: EscalationDecisionContext) => {
      const result = recordEscalationNote(escalations, latest.current.escalation, draft, context);
      if (result.ok) commit({ ...latest.current, escalation: result.ledger });
      return result;
    },
    [commit],
  );

  const resetStock = useCallback(() => commit({ ...latest.current, stock: [] }), [commit]);
  // Saved dispatch changes are not simulated, so a reset keeps them.
  const resetAll = useCallback(
    () => commit({ ...EMPTY, dispatch: persistDispatches ? latest.current.dispatch : [] }),
    [commit, persistDispatches],
  );

  const value = useMemo(
    () => ({
      ledgers,
      dispatchLog,
      saveDispatch,
      reloadDispatchLog,
      recordStock,
      recordDispatch,
      recordTicketStatus,
      recordTicketAssignment: recordTicketAssign,
      recordTicketNote: recordNote,
      recordEscalation,
      reassignEscalation,
      changeEscalationPriority,
      addEscalationNote,
      resetStock,
      resetAll,
    }),
    [
      ledgers,
      dispatchLog,
      saveDispatch,
      reloadDispatchLog,
      recordStock,
      recordDispatch,
      recordTicketStatus,
      recordTicketAssign,
      recordNote,
      recordEscalation,
      reassignEscalation,
      changeEscalationPriority,
      addEscalationNote,
      resetStock,
      resetAll,
    ],
  );
  return <SimulationSessionContext value={value}>{children}</SimulationSessionContext>;
}

function useSession(hook: string): SessionValue {
  const value = useContext(SimulationSessionContext);
  if (!value) throw new Error(`${hook} must be used inside <SimulationSessionProvider> (or <StockAdjustmentsProvider>).`);
  return value;
}

/* ─── Stock adjustments: the Milestone 5 API, unchanged ──────────────────────────────────────── */

export type StockAdjustmentsValue = {
  /** Confirmed simulated adjustments in this tab, oldest first. */
  ledger: StockAdjustmentLedger;
  /**
   * Re-validates the draft against stock as adjusted by the latest ledger, then appends it.
   * `products` are the sample records the caller shows (unadjusted, from the data layer).
   */
  record: (products: readonly Product[], draft: StockAdjustmentDraft) => RecordAdjustmentResult;
  /** Clears every simulated stock adjustment in this tab (dispatch changes are kept). Callers must confirm first. */
  reset: () => void;
};

export function useStockAdjustments(): StockAdjustmentsValue {
  const { ledgers, recordStock, resetStock } = useSession("useStockAdjustments");
  return useMemo(() => ({ ledger: ledgers.stock, record: recordStock, reset: resetStock }), [ledgers.stock, recordStock, resetStock]);
}

/** The given sample products with this tab's simulated adjustments applied. */
export function useAdjustedProducts(products: readonly Product[]): Product[] {
  const { ledger } = useStockAdjustments();
  return useMemo(() => applyStockAdjustments(products, ledger), [products, ledger]);
}

/* ─── Dispatch status changes ────────────────────────────────────────────────────────────────── */

export type DispatchChangesValue = {
  /** Confirmed simulated status changes in this tab, oldest first. */
  ledger: DispatchChangeLedger;
  /**
   * Re-validates the draft against the dispatch as changed by the latest ledger, then appends it.
   * `dispatches` are the sample records the caller shows (unchanged, from the data layer).
   */
  record: (dispatches: readonly Dispatch[], draft: DispatchChangeDraft, context: DispatchChangeContext) => RecordDispatchChangeResult;
};

export function useDispatchChanges(): DispatchChangesValue {
  const { ledgers, recordDispatch } = useSession("useDispatchChanges");
  return useMemo(() => ({ ledger: ledgers.dispatch, record: recordDispatch }), [ledgers.dispatch, recordDispatch]);
}

export type DispatchLogValue = DispatchLogState & {
  /** Validates, then saves (saved mode) or records in this tab (simulated mode). */
  save: SessionValue["saveDispatch"];
  reload: () => Promise<void>;
};

/** Whether dispatch changes are saved in the backend, the saved history, and the save action. */
export function useDispatchLog(): DispatchLogValue {
  const { dispatchLog, saveDispatch, reloadDispatchLog } = useSession("useDispatchLog");
  return useMemo(() => ({ ...dispatchLog, save: saveDispatch, reload: reloadDispatchLog }), [dispatchLog, saveDispatch, reloadDispatchLog]);
}

/** The given sample dispatches with this tab's simulated status changes applied. */
export function useAdjustedDispatches(dispatches: readonly Dispatch[]): Dispatch[] {
  const { ledger } = useDispatchChanges();
  return useMemo(() => applyDispatchChanges(dispatches, ledger), [dispatches, ledger]);
}

/* ─── Ticket updates ─────────────────────────────────────────────────────────────────────────── */

export type TicketUpdatesValue = {
  /** Confirmed simulated ticket updates (status changes and assignments) in this tab, oldest first. */
  ledger: TicketUpdateLedger;
  /**
   * Re-validates a status change against the ticket as updated by the latest ledger, then appends
   * it. `tickets` are the sample records the caller shows (unchanged, from the data layer), and so
   * are `context.escalations`: this tab's latest escalation decisions are applied to them here.
   */
  recordStatus: (tickets: readonly Ticket[], draft: TicketStatusDraft, context: TicketSessionContext) => RecordTicketStatusResult;
  /** The same for an assignment. */
  recordAssignment: (tickets: readonly Ticket[], draft: TicketAssignmentDraft, context: TicketSessionContext) => RecordTicketAssignmentResult;
  /** Records an internal session note on a ticket (Scope B). */
  recordNote: (tickets: readonly Ticket[], draft: TicketNoteDraft, context: Pick<TicketUpdateContext, "effectiveAt">) => RecordTicketNoteResult;
};

export function useTicketUpdates(): TicketUpdatesValue {
  const { ledgers, recordTicketStatus, recordTicketAssignment, recordTicketNote } = useSession("useTicketUpdates");
  return useMemo(
    () => ({
      ledger: ledgers.ticket,
      recordStatus: recordTicketStatus,
      recordAssignment: recordTicketAssignment,
      recordNote: recordTicketNote,
    }),
    [ledgers.ticket, recordTicketStatus, recordTicketAssignment, recordTicketNote],
  );
}

/** The given sample tickets with this tab's simulated updates applied. */
export function useAdjustedTickets(tickets: readonly Ticket[]): Ticket[] {
  const { ledger } = useTicketUpdates();
  return useMemo(() => applyTicketUpdates(tickets, ledger), [tickets, ledger]);
}

/* ─── Escalation decisions ───────────────────────────────────────────────────────────────────── */

export type EscalationDecisionsValue = {
  /** Confirmed simulated escalation decisions and Scope C session updates in this tab, oldest first. */
  ledger: EscalationDecisionLedger;
  /**
   * Re-validates a decision against the escalation as decided by the latest ledger, then appends it.
   * `escalations` are the sample records the caller shows (unchanged, from the data layer).
   */
  record: (escalations: readonly Escalation[], draft: EscalationDecisionDraft, context: EscalationDecisionContext) => RecordEscalationDecisionResult;
  /** Scope C in-tab session action: reassign supervisor (respects authority & finality). */
  reassign: (escalations: readonly Escalation[], draft: EscalationReassignDraft, context: EscalationDecisionContext) => RecordEscalationReassignResult;
  /** Scope C in-tab session action: change priority (respects authority & finality). */
  changePriority: (
    escalations: readonly Escalation[],
    draft: EscalationPriorityDraft,
    context: EscalationDecisionContext,
  ) => RecordEscalationPriorityResult;
  /** Scope C in-tab session action: add internal note (respects authority & finality). */
  addNote: (escalations: readonly Escalation[], draft: EscalationNoteDraft, context: EscalationDecisionContext) => RecordEscalationNoteResult;
};

export function useEscalationDecisions(): EscalationDecisionsValue {
  const { ledgers, recordEscalation, reassignEscalation, changeEscalationPriority, addEscalationNote } = useSession("useEscalationDecisions");
  return useMemo(
    () => ({
      ledger: ledgers.escalation,
      record: recordEscalation,
      reassign: reassignEscalation,
      changePriority: changeEscalationPriority,
      addNote: addEscalationNote,
    }),
    [ledgers.escalation, recordEscalation, reassignEscalation, changeEscalationPriority, addEscalationNote],
  );
}

/** The given sample escalations with this tab's simulated decisions applied. */
export function useAdjustedEscalations(escalations: readonly Escalation[]): Escalation[] {
  const { ledger } = useEscalationDecisions();
  return useMemo(() => applyEscalationDecisions(escalations, ledger), [escalations, ledger]);
}

/* ─── The session as a whole ─────────────────────────────────────────────────────────────────── */

export type SimulationSessionSummary = {
  stockAdjustments: number;
  dispatchChanges: number;
  ticketUpdates: number;
  escalationDecisions: number;
  /** Clears all four ledgers together. Callers must confirm with the user first. */
  resetAll: () => void;
};

export function useSimulationSession(): SimulationSessionSummary {
  const { ledgers, resetAll, dispatchLog } = useSession("useSimulationSession");
  return {
    stockAdjustments: ledgers.stock.length,
    // Saved dispatch changes are real local records, not simulated ones.
    dispatchChanges: dispatchLog.mode === "saved" ? 0 : ledgers.dispatch.length,
    ticketUpdates: ledgers.ticket.length,
    escalationDecisions: ledgers.escalation.length,
    resetAll,
  };
}
