import { describe, expect, it } from "vitest";

import { listCustomers } from "@/lib/data/customers";
import { listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { listEscalations } from "@/lib/data/supervisor";
import { listTickets } from "@/lib/data/tickets";
import { listTeamMembers } from "@/lib/data/workspace";
import type { ISODateTime, MemberId } from "@/lib/domain/common";
import { describeTickets, filterTicketRows, isTicketFiltering, NO_TICKET_FILTER, type TicketFilter } from "@/lib/domain/ticket-list";
import {
  applyTicketUpdates,
  awaitingEscalations,
  canReassign,
  compareTicketQueue,
  describeEscalationBlock,
  isAllowedTicketTransition,
  isEscalatedTicket,
  isOpenTicket,
  isReopening,
  isTicketId,
  MAX_TICKET_NOTE_LENGTH,
  orderTicketQueue,
  recordTicketAssignment,
  recordTicketStatusChange,
  summarizeTicketQueue,
  type Ticket,
  ticketActionLabel,
  ticketAgeMinutes,
  type TicketEscalation,
  ticketHistory,
  ticketOwnerCandidates,
  TICKET_STATUSES,
  type TicketStatus,
  ticketStatusOptions,
  TICKET_TRANSITIONS,
  ticketTransitionBlock,
  type TicketUpdateContext,
  type TicketUpdateLedger,
  validateTicketAssignment,
  validateTicketStatusChange,
} from "@/lib/domain/tickets";
import { toEpochMs } from "@/lib/domain/time";
import { canHandleTickets } from "@/lib/domain/workspace";

const [{ asOf: NOW }, tickets, members, escalations, customers, products] = await Promise.all([
  getDataSnapshot(),
  listTickets(),
  listTeamMembers(),
  listEscalations(),
  listCustomers(),
  listProducts(),
]);
const CONTEXT: TicketUpdateContext = { members, escalations, effectiveAt: NOW };
const byId = (id: string) => tickets.find((t) => t.id === id)!;

type Step = ["status", string, TicketStatus, string?] | ["assign", string, string, string?];

/** Records each update through the same validated path the UI uses; throws if one is rejected. */
function ledgerOf(...steps: Step[]): TicketUpdateLedger {
  let ledger: TicketUpdateLedger = [];
  for (const [kind, ticketId, value, note = ""] of steps) {
    const result =
      kind === "status"
        ? recordTicketStatusChange(tickets, ledger, { ticketId, target: value, note }, CONTEXT)
        : recordTicketAssignment(tickets, ledger, { ticketId, assigneeId: value, note }, CONTEXT);
    if (!result.ok) throw new Error(`${ticketId} ${kind} ${value}: ${JSON.stringify(result.errors)}`);
    ledger = result.ledger;
  }
  return ledger;
}
const adjusted = (ledger: TicketUpdateLedger) => applyTicketUpdates(tickets, ledger);
const statusErrors = (ticketId: string, target: TicketStatus | null, note = "", context = CONTEXT, from: readonly Ticket[] = tickets) => {
  const result = validateTicketStatusChange(from, { ticketId, target, note }, context);
  if (result.ok) throw new Error("expected errors");
  return result.errors;
};
const assignErrors = (ticketId: string, assigneeId: string | null, note = "", context = CONTEXT, from: readonly Ticket[] = tickets) => {
  const result = validateTicketAssignment(from, { ticketId, assigneeId, note }, context);
  if (result.ok) throw new Error("expected errors");
  return result.errors;
};
const codes = (errors: object) => Object.fromEntries(Object.entries(errors).map(([field, e]) => [field, (e as { code: string }).code]));

/**
 * The dataset's ticket integrity constraints (lib/mock/integrity.test.ts), restated so every
 * session-adjusted record can be held to them, plus the owner rule for worked-on statuses.
 */
function integrityProblems(t: Ticket): string[] {
  const problems: string[] = [];
  const atOrBefore = (a: ISODateTime, b: ISODateTime) => toEpochMs(a) <= toEpochMs(b);
  if ((t.resolvedAt === null) !== isOpenTicket(t)) problems.push("resolvedAt does not match status");
  if (t.assigneeId !== null) {
    const member = members.find((m) => m.id === t.assigneeId);
    if (!member || !canHandleTickets(member)) problems.push("assignee cannot handle tickets");
  }
  if (t.status !== "open" && t.assigneeId === null) problems.push("worked on without an owner");
  if (!atOrBefore(t.createdAt, t.updatedAt)) problems.push("update before creation");
  if (t.resolvedAt && !(atOrBefore(t.createdAt, t.resolvedAt) && atOrBefore(t.resolvedAt, t.updatedAt))) problems.push("resolution order");
  for (const time of [t.createdAt, t.updatedAt, t.resolvedAt]) if (time && !atOrBefore(time, NOW)) problems.push(`after the sample clock: ${time}`);
  return problems;
}

describe("the sample tickets", () => {
  it("meet the integrity rules the session will be held to", () => {
    for (const t of tickets) expect(integrityProblems(t), t.id).toEqual([]);
  });
});

describe("transition rules", () => {
  it("allows exactly nine of the 25 status pairs", () => {
    const allowed = TICKET_STATUSES.flatMap((from) => TICKET_STATUSES.filter((to) => isAllowedTicketTransition(from, to)).map((to) => `${from}→${to}`));
    expect(allowed).toEqual([
      "open→in-progress",
      "open→waiting-on-customer",
      "open→resolved",
      "in-progress→waiting-on-customer",
      "in-progress→resolved",
      "waiting-on-customer→in-progress",
      "waiting-on-customer→resolved",
      "resolved→in-progress",
      "resolved→closed",
    ]);
    expect(TICKET_TRANSITIONS.closed).toEqual([]);
    for (const status of TICKET_STATUSES) expect(isAllowedTicketTransition(status, "open")).toBe(false);
  });

  it("names the rule each blocked pair breaks", () => {
    const blocks = Object.fromEntries(
      TICKET_STATUSES.flatMap((from) => TICKET_STATUSES.map((to) => [`${from}→${to}`, ticketTransitionBlock(from, to)])),
    );
    for (const status of TICKET_STATUSES) expect(blocks[`${status}→${status}`]).toBe("repeat");
    for (const to of ["open", "in-progress", "waiting-on-customer", "resolved"]) expect(blocks[`closed→${to}`]).toBe("final");
    for (const from of ["in-progress", "waiting-on-customer", "resolved"]) expect(blocks[`${from}→open`]).toBe("back-to-open");
    for (const from of ["open", "in-progress", "waiting-on-customer"]) expect(blocks[`${from}→closed`]).toBe("close-unresolved");
    expect(blocks["resolved→waiting-on-customer"]).toBe("reopen-first");
    const counts = Object.values(blocks).reduce<Record<string, number>>((n, b) => ({ ...n, [String(b)]: (n[String(b)] ?? 0) + 1 }), {});
    expect(counts).toEqual({ null: 9, repeat: 5, final: 4, "back-to-open": 3, "close-unresolved": 3, "reopen-first": 1 });
  });

  it("labels reopening separately from starting work", () => {
    expect(isReopening("resolved", "in-progress")).toBe(true);
    expect(isReopening("waiting-on-customer", "in-progress")).toBe(false);
    expect(ticketActionLabel("resolved", "in-progress")).toBe("Reopen ticket");
    expect(ticketActionLabel("open", "in-progress")).toBe("Mark as in progress");
    expect(ticketActionLabel("open", "resolved")).toBe("Resolve ticket");
    expect(ticketActionLabel("resolved", "closed")).toBe("Close ticket");
  });

  it("explains blocked actions in plain words", () => {
    expect(statusErrors("TKT-2041", "open").target?.message).toBe("It is already open.");
    expect(statusErrors("TKT-2050", "in-progress", "x").target?.message).toBe("Closed tickets are final: no further change is possible.");
    expect(statusErrors("TKT-2042", "open").target?.message).toBe("A ticket never moves back to open. Mark it as in progress instead.");
    expect(statusErrors("TKT-2042", "closed").target?.message).toBe("Only a resolved ticket can be closed. Resolve it first.");
    expect(statusErrors("TKT-2049", "waiting-on-customer").target?.message).toBe("It is resolved. Reopen it first (back to in progress).");
  });
});

describe("the owner rule", () => {
  it("needs an owner before an unassigned ticket is worked on, waited on or resolved", () => {
    for (const target of ["in-progress", "waiting-on-customer", "resolved"] as const) {
      const errors = statusErrors("TKT-2043", target, "Replaced both panels");
      expect(errors.target?.code).toBe("target-owner-missing");
    }
    expect(statusErrors("TKT-2043", "in-progress").target?.message).toBe("Assign an owner before marking it in progress.");
    const ledger = ledgerOf(["assign", "TKT-2043", "TM-07"]);
    expect(validateTicketStatusChange(adjusted(ledger), { ticketId: "TKT-2043", target: "in-progress", note: "" }, CONTEXT).ok).toBe(true);
  });

  it("rejects an owner who is not in the team or cannot handle tickets", () => {
    const withoutSneha = { ...CONTEXT, members: members.filter((m) => m.id !== "TM-06") };
    expect(statusErrors("TKT-2041", "in-progress", "", withoutSneha).target).toEqual({
      code: "target-owner-unknown",
      message: "The owner (TM-06) is not in the team. Reassign it before marking it in progress.",
    });
    const warehouseOwned = tickets.map((t) => (t.id === "TKT-2048" ? { ...t, assigneeId: "TM-03" as MemberId } : t));
    expect(statusErrors("TKT-2048", "waiting-on-customer", "", CONTEXT, warehouseOwned).target).toEqual({
      code: "target-owner-ineligible",
      message: "Sunil Jadhav cannot own support tickets. Reassign it before marking it waiting on customer.",
    });
  });

  it("does not need an owner to close a resolved ticket", () => {
    const ownerless = tickets.map((t) => (t.id === "TKT-2049" ? { ...t, assigneeId: null } : t));
    expect(validateTicketStatusChange(ownerless, { ticketId: "TKT-2049", target: "closed", note: "" }, CONTEXT).ok).toBe(true);
  });
});

describe("escalations awaiting a supervisor decision", () => {
  it("finds only escalations raised from the ticket that are pending or acknowledged", () => {
    expect(awaitingEscalations("TKT-2041", escalations).map((e) => [e.id, e.status])).toEqual([["ESC-0032", "acknowledged"]]);
    expect(awaitingEscalations("TKT-2047", escalations).map((e) => [e.id, e.status])).toEqual([["ESC-0033", "pending"]]);
    expect(awaitingEscalations("TKT-2051", escalations)).toEqual([]); // ESC-0029 is resolved
    expect(tickets.filter((t) => isEscalatedTicket(t, escalations)).map((t) => t.id)).toEqual(["TKT-2041", "TKT-2047"]);
  });

  it("blocks resolving TKT-2041 and TKT-2047, naming the escalation and its status", () => {
    expect(statusErrors("TKT-2041", "resolved", "Redelivered").target).toEqual({
      code: "target-escalation-pending",
      message:
        "Escalation ESC-0032 (acknowledged) is still awaiting a supervisor decision. This ticket can be resolved once it has been decided. Escalations are not changed here.",
    });
    expect(statusErrors("TKT-2047", "resolved", "Replacement sent").target?.message).toContain("ESC-0033 (pending)");
    // Every other unresolved ticket with an owner can be resolved.
    for (const id of ["TKT-2042", "TKT-2044", "TKT-2046", "TKT-2048"]) {
      expect(validateTicketStatusChange(tickets, { ticketId: id, target: "resolved", note: "Done" }, CONTEXT).ok, id).toBe(true);
    }
  });

  it("names several escalations at once", () => {
    const two: TicketEscalation[] = [
      { id: "ESC-0032", source: { kind: "ticket", id: "TKT-2041" }, status: "acknowledged" },
      { id: "ESC-0099", source: { kind: "ticket", id: "TKT-2041" }, status: "pending" },
    ];
    expect(describeEscalationBlock(two)).toBe(
      "Escalations ESC-0032 (acknowledged) and ESC-0099 (pending) are still awaiting a supervisor decision. This ticket can be resolved once they have been decided. Escalations are not changed here.",
    );
  });

  it("checks the escalation's actual status: once decided, resolving is allowed", () => {
    for (const decided of ["resolved", "dismissed"] as const) {
      const after = escalations.map((e) => (e.id === "ESC-0032" ? { ...e, status: decided } : e));
      expect(validateTicketStatusChange(tickets, { ticketId: "TKT-2041", target: "resolved", note: "Redelivered" }, { ...CONTEXT, escalations: after }).ok).toBe(
        true,
      );
    }
    // A dispatch escalation (ESC-0031 on DSP-1043) never blocks a ticket that mentions the dispatch.
    const onlyDispatch = escalations.filter((e) => e.source.kind !== "ticket");
    expect(validateTicketStatusChange(tickets, { ticketId: "TKT-2041", target: "resolved", note: "x" }, { ...CONTEXT, escalations: onlyDispatch }).ok).toBe(true);
  });

  it("blocks only resolving: other changes to an escalated ticket stay available", () => {
    const options = ticketStatusOptions(byId("TKT-2041"), CONTEXT);
    expect(options.map((o) => [o.target, o.available])).toEqual([
      ["in-progress", true],
      ["waiting-on-customer", true],
      ["resolved", false],
      ["closed", false],
    ]);
    const ledger = ledgerOf(["status", "TKT-2041", "in-progress"], ["assign", "TKT-2041", "TM-02"]);
    expect(adjusted(ledger).find((t) => t.id === "TKT-2041")).toMatchObject({ status: "in-progress", assigneeId: "TM-02" });
  });

  it("never changes an escalation record", () => {
    const snapshot = structuredClone(escalations);
    ledgerOf(["status", "TKT-2041", "in-progress"], ["status", "TKT-2042", "resolved", "Called back"], ["status", "TKT-2042", "closed"]);
    statusErrors("TKT-2041", "resolved", "x");
    ticketStatusOptions(byId("TKT-2047"), CONTEXT);
    expect(escalations).toEqual(snapshot);
  });
});

describe("notes", () => {
  it("requires a resolution note, after trimming", () => {
    expect(statusErrors("TKT-2042", "resolved", "   \n ").note).toEqual({
      code: "note-missing",
      message: "Enter a resolution note: what was done for the customer.",
    });
    const result = validateTicketStatusChange(tickets, { ticketId: "TKT-2042", target: "resolved", note: "  Shared the\n new   ETA " }, CONTEXT);
    expect(result.ok && result.preview.note).toBe("Shared the new ETA");
  });

  it("requires a reason to reopen", () => {
    expect(statusErrors("TKT-2049", "in-progress", " ").note).toEqual({ code: "note-missing", message: "Enter a reason for reopening this ticket." });
    expect(validateTicketStatusChange(tickets, { ticketId: "TKT-2049", target: "in-progress", note: "Lights failed again" }, CONTEXT).ok).toBe(true);
  });

  it("treats notes as optional elsewhere, and limits every note to 200 characters", () => {
    expect(validateTicketStatusChange(tickets, { ticketId: "TKT-2048", target: "in-progress", note: "  " }, CONTEXT)).toMatchObject({
      ok: true,
      preview: { note: null },
    });
    expect(validateTicketAssignment(tickets, { ticketId: "TKT-2045", assigneeId: "TM-06", note: "" }, CONTEXT)).toMatchObject({ ok: true, preview: { note: null } });
    const max = "x".repeat(MAX_TICKET_NOTE_LENGTH);
    expect(validateTicketStatusChange(tickets, { ticketId: "TKT-2042", target: "resolved", note: max }, CONTEXT).ok).toBe(true);
    expect(statusErrors("TKT-2042", "resolved", `${max}y`).note).toEqual({
      code: "note-too-long",
      message: "Shorten it to 200 characters or fewer (it has 201).",
    });
    expect(assignErrors("TKT-2045", "TM-06", `${max}y`).note?.code).toBe("note-too-long");
  });
});

describe("validating a status change", () => {
  it("previews a valid change without recording it", () => {
    const result = validateTicketStatusChange(tickets, { ticketId: "TKT-2042", target: "resolved", note: "Shared ETA" }, CONTEXT);
    expect(result).toEqual({
      ok: true,
      preview: {
        ticket: byId("TKT-2042"),
        result: { ...byId("TKT-2042"), status: "resolved", resolvedAt: NOW, updatedAt: NOW },
        previousStatus: "in-progress",
        newStatus: "resolved",
        note: "Shared ETA",
        effectiveAt: NOW,
      },
    });
  });

  it("reports an unknown ticket, a missing choice and every problem at once", () => {
    expect(codes(statusErrors("TKT-9999", "resolved"))).toEqual({ ticket: "ticket-not-found" });
    expect(codes(statusErrors("TKT-2042", null))).toEqual({ target: "target-missing" });
    expect(codes(statusErrors("TKT-2041", "resolved", "x".repeat(201)))).toEqual({ target: "target-escalation-pending", note: "note-too-long" });
  });

  it("never records an update before the record's own latest time", () => {
    const early = { ...CONTEXT, effectiveAt: "2026-12-01T11:00:00+05:30" };
    expect(codes(statusErrors("TKT-2044", "resolved", "x", early))).toEqual({ ticket: "time-before-record" }); // updated 11:10
    expect(codes(assignErrors("TKT-2045", "TM-06", "", early))).toEqual({ ticket: "time-before-record" }); // created 11:15
  });

  it("offers every sample ticket exactly what the matrix, owner and escalation rules allow", () => {
    const offered = Object.fromEntries(tickets.map((t) => [t.id, ticketStatusOptions(t, CONTEXT).filter((o) => o.available).map((o) => o.target)]));
    expect(offered).toEqual({
      "TKT-2041": ["in-progress", "waiting-on-customer"],
      "TKT-2042": ["waiting-on-customer", "resolved"],
      "TKT-2043": [],
      "TKT-2044": ["waiting-on-customer", "resolved"],
      "TKT-2045": [],
      "TKT-2046": ["in-progress", "resolved"],
      "TKT-2047": ["waiting-on-customer"],
      "TKT-2048": ["in-progress", "waiting-on-customer", "resolved"],
      "TKT-2049": ["in-progress", "closed"],
      "TKT-2050": [],
      "TKT-2051": ["in-progress", "closed"],
      "TKT-2052": ["in-progress", "closed"],
    });
    for (const t of tickets) {
      for (const option of ticketStatusOptions(t, CONTEXT)) {
        const note = option.notePrompt ? "A note" : "";
        expect(validateTicketStatusChange(tickets, { ticketId: t.id, target: option.target, note }, CONTEXT).ok, `${t.id} ${option.target}`).toBe(option.available);
      }
    }
  });
});

describe("validating an assignment", () => {
  it("assigns an unassigned ticket and reassigns an assigned one, changing only the owner and update time", () => {
    const first = validateTicketAssignment(tickets, { ticketId: "TKT-2043", assigneeId: "TM-07", note: "Speaks Hindi" }, CONTEXT);
    expect(first).toEqual({
      ok: true,
      preview: {
        ticket: byId("TKT-2043"),
        result: { ...byId("TKT-2043"), assigneeId: "TM-07", updatedAt: NOW },
        previousAssigneeId: null,
        newAssigneeId: "TM-07",
        note: "Speaks Hindi",
        effectiveAt: NOW,
      },
    });
    const again = validateTicketAssignment(tickets, { ticketId: "TKT-2041", assigneeId: "TM-01", note: "" }, CONTEXT);
    expect(again.ok && again.preview.result).toEqual({ ...byId("TKT-2041"), assigneeId: "TM-01", updatedAt: NOW });
    expect(again.ok && again.preview.result.status).toBe("open");
  });

  it("never unassigns, and never assigns the current owner, an unknown member or someone who cannot handle tickets", () => {
    expect(assignErrors("TKT-2041", null).assignee).toEqual({ code: "assignee-missing", message: "Choose a team member. A ticket cannot be left without an owner." });
    expect(assignErrors("TKT-2041", "TM-06").assignee).toEqual({ code: "assignee-unchanged", message: "Sneha Kulkarni already owns this ticket." });
    expect(assignErrors("TKT-2041", "TM-99").assignee).toEqual({ code: "assignee-not-found", message: "TM-99 is not in the team." });
    for (const id of ["TM-03", "TM-04", "TM-05", "TM-08"]) expect(assignErrors("TKT-2043", id).assignee?.code, id).toBe("assignee-ineligible");
    expect(assignErrors("TKT-2043", "TM-04").assignee?.message).toBe("Ganesh Pawar cannot own support tickets.");
  });

  it("only (re)assigns unresolved tickets", () => {
    expect(assignErrors("TKT-2049", "TM-06").ticket).toEqual({ code: "ticket-resolved", message: "Resolved tickets cannot be reassigned. Reopen it first." });
    expect(assignErrors("TKT-2050", "TM-07").ticket).toEqual({ code: "ticket-closed", message: "Closed tickets are final and cannot be reassigned." });
    expect(codes(assignErrors("TKT-9999", "TM-06"))).toEqual({ ticket: "ticket-not-found" });
    expect(tickets.filter(canReassign).map((t) => t.id)).toEqual(tickets.filter(isOpenTicket).map((t) => t.id));
  });
});

describe("independent event types", () => {
  it("records status changes and assignments as separate kinds sharing one sequence", () => {
    const ledger = ledgerOf(["assign", "TKT-2043", "TM-07", "Hindi speaker"], ["status", "TKT-2043", "in-progress"], ["assign", "TKT-2043", "TM-06"]);
    expect(ledger).toEqual([
      { kind: "assignment", sequence: 1, ticketId: "TKT-2043", previousAssigneeId: null, newAssigneeId: "TM-07", note: "Hindi speaker", effectiveAt: NOW, execution: "simulated" },
      { kind: "status", sequence: 2, ticketId: "TKT-2043", previousStatus: "open", newStatus: "in-progress", note: null, effectiveAt: NOW, execution: "simulated" },
      { kind: "assignment", sequence: 3, ticketId: "TKT-2043", previousAssigneeId: "TM-07", newAssigneeId: "TM-06", note: null, effectiveAt: NOW, execution: "simulated" },
    ]);
    expect(adjusted(ledger).find((t) => t.id === "TKT-2043")).toEqual({ ...byId("TKT-2043"), status: "in-progress", assigneeId: "TM-06", updatedAt: NOW });
  });

  it("a status change never alters the owner, and an assignment never alters the status", () => {
    const status = ledgerOf(["status", "TKT-2042", "resolved", "Done"]);
    expect(adjusted(status).find((t) => t.id === "TKT-2042")?.assigneeId).toBe("TM-07");
    const assign = ledgerOf(["assign", "TKT-2046", "TM-01"]);
    const after = adjusted(assign).find((t) => t.id === "TKT-2046")!;
    expect([after.status, after.resolvedAt]).toEqual(["waiting-on-customer", null]);
  });

  it("a rejected update appends nothing and leaves both kinds of state as they were", () => {
    const ledger = ledgerOf(["assign", "TKT-2043", "TM-07"]);
    const before = adjusted(ledger);
    const rejected = [
      recordTicketAssignment(tickets, ledger, { ticketId: "TKT-2043", assigneeId: "TM-07", note: "" }, CONTEXT),
      recordTicketAssignment(tickets, ledger, { ticketId: "TKT-2043", assigneeId: null, note: "" }, CONTEXT),
      recordTicketAssignment(tickets, ledger, { ticketId: "TKT-2043", assigneeId: "TM-03", note: "" }, CONTEXT),
      recordTicketStatusChange(tickets, ledger, { ticketId: "TKT-2043", target: "closed", note: "" }, CONTEXT),
      recordTicketStatusChange(tickets, ledger, { ticketId: "TKT-2043", target: "resolved", note: "" }, CONTEXT),
      recordTicketStatusChange(tickets, ledger, { ticketId: "TKT-2041", target: "resolved", note: "x" }, CONTEXT),
    ];
    for (const result of rejected) {
      expect(result.ok).toBe(false);
      expect(Object.keys(result)).toEqual(["ok", "errors"]);
    }
    expect(adjusted(ledger)).toEqual(before);
    expect(ledger).toHaveLength(1);
  });
});

describe("the session ledger", () => {
  it("stamps resolution, clears it on reopening and keeps it when closing", () => {
    const resolved = ledgerOf(["status", "TKT-2042", "resolved", "ETA shared"]);
    expect(adjusted(resolved).find((t) => t.id === "TKT-2042")).toMatchObject({ status: "resolved", resolvedAt: NOW, updatedAt: NOW });
    const reopened = ledgerOf(["status", "TKT-2052", "in-progress", "Customer called again"]);
    expect(adjusted(reopened).find((t) => t.id === "TKT-2052")).toMatchObject({ status: "in-progress", resolvedAt: null, updatedAt: NOW });
    const closed = ledgerOf(["status", "TKT-2049", "closed"]);
    expect(adjusted(closed).find((t) => t.id === "TKT-2049")).toMatchObject({ status: "closed", resolvedAt: "2026-11-28T12:30:00+05:30", updatedAt: NOW });
  });

  it("re-validates at confirmation: the same update confirmed twice is rejected and not appended", () => {
    const ledger = ledgerOf(["status", "TKT-2042", "waiting-on-customer"], ["assign", "TKT-2045", "TM-06"]);
    const status = recordTicketStatusChange(tickets, ledger, { ticketId: "TKT-2042", target: "waiting-on-customer", note: "" }, CONTEXT);
    expect(status.ok || codes(status.errors)).toEqual({ target: "target-repeat" });
    const assign = recordTicketAssignment(tickets, ledger, { ticketId: "TKT-2045", assigneeId: "TM-06", note: "" }, CONTEXT);
    expect(assign.ok || codes(assign.errors)).toEqual({ assignee: "assignee-unchanged" });
    expect(ledger).toHaveLength(2);
  });

  it("rejects every update to a ticket the session closed, and reassignment of one it resolved", () => {
    const ledger = ledgerOf(["status", "TKT-2042", "resolved", "Done"]);
    expect(codes(assignErrors("TKT-2042", "TM-06", "", CONTEXT, adjusted(ledger)))).toEqual({ ticket: "ticket-resolved" });
    const closed = ledgerOf(["status", "TKT-2042", "resolved", "Done"], ["status", "TKT-2042", "closed"]);
    for (const target of TICKET_STATUSES) {
      expect(statusErrors("TKT-2042", target, "x", CONTEXT, adjusted(closed)).target?.code).toMatch(/^target-(final|repeat)$/);
    }
    expect(codes(assignErrors("TKT-2042", "TM-06", "", CONTEXT, adjusted(closed)))).toEqual({ ticket: "ticket-closed" });
  });

  it("reopens a resolved ticket and can resolve it again, needing a fresh note each time", () => {
    const ledger = ledgerOf(
      ["status", "TKT-2051", "in-progress", "Replacement also failed"],
      ["assign", "TKT-2051", "TM-06"],
      ["status", "TKT-2051", "resolved", "Second replacement delivered"],
    );
    expect(
      ledger.map((e) =>
        e.kind === "status" ? `${e.previousStatus}→${e.newStatus}` : e.kind === "assignment" ? `→${e.newAssigneeId}` : `note:${e.note}`,
      ),
    ).toEqual([
      "resolved→in-progress",
      "→TM-06",
      "in-progress→resolved",
    ]);
    expect(adjusted(ledger).find((t) => t.id === "TKT-2051")).toMatchObject({ status: "resolved", resolvedAt: NOW, assigneeId: "TM-06" });
  });

  it("applies purely: never changes the sample records, and unchanged records keep their identity", () => {
    const snapshot = structuredClone(tickets);
    const ledger = ledgerOf(["status", "TKT-2042", "resolved", "x"], ["assign", "TKT-2043", "TM-07"]);
    const after = adjusted(ledger);
    expect(tickets).toEqual(snapshot);
    for (const t of after) if (!["TKT-2042", "TKT-2043"].includes(t.id)) expect(t).toBe(byId(t.id));
    expect(applyTicketUpdates(tickets, [])).toEqual(tickets);
  });

  it("skips entries for tickets the caller did not pass, so a page can apply the ledger to one record", () => {
    const ledger = ledgerOf(["status", "TKT-2042", "resolved", "x"], ["assign", "TKT-2043", "TM-07"]);
    expect(applyTicketUpdates([byId("TKT-2043")], ledger)).toEqual([{ ...byId("TKT-2043"), assigneeId: "TM-07", updatedAt: NOW }]);
  });

  it("throws on a ledger the recording rules could never produce", () => {
    const base = { sequence: 1, note: null, effectiveAt: NOW, execution: "simulated" as const };
    expect(() => applyTicketUpdates(tickets, [{ ...base, kind: "status", ticketId: "TKT-2041", previousStatus: "in-progress", newStatus: "resolved" }])).toThrow(RangeError);
    expect(() => applyTicketUpdates(tickets, [{ ...base, kind: "status", ticketId: "TKT-2050", previousStatus: "closed", newStatus: "in-progress" }])).toThrow(RangeError);
    expect(() =>
      applyTicketUpdates(tickets, [{ ...base, kind: "status", ticketId: "TKT-2045", previousStatus: "open", newStatus: "in-progress", effectiveAt: "2026-12-01T11:00:00+05:30" }]),
    ).toThrow(RangeError);
    expect(() => applyTicketUpdates(tickets, [{ ...base, kind: "assignment", ticketId: "TKT-2049", previousAssigneeId: "TM-07", newAssigneeId: "TM-06" }])).toThrow(RangeError);
    expect(() => applyTicketUpdates(tickets, [{ ...base, kind: "assignment", ticketId: "TKT-2041", previousAssigneeId: null, newAssigneeId: "TM-07" }])).toThrow(RangeError);
    expect(() => applyTicketUpdates(tickets, [{ ...base, kind: "assignment", ticketId: "TKT-2041", previousAssigneeId: "TM-06", newAssigneeId: "TM-06" }])).toThrow(RangeError);
  });

  it("lists one ticket's history of both kinds newest first", () => {
    const ledger = ledgerOf(["assign", "TKT-2043", "TM-07"], ["status", "TKT-2042", "resolved", "x"], ["status", "TKT-2043", "in-progress"]);
    expect(ticketHistory(ledger, "TKT-2043").map((e) => [e.sequence, e.kind])).toEqual([
      [3, "status"],
      [1, "assignment"],
    ]);
    expect(ticketHistory(ledger, "TKT-2050")).toEqual([]);
  });
});

describe("the queue", () => {
  it("puts unresolved tickets first by priority then age, then resolved and closed ones by most recent update", () => {
    expect(orderTicketQueue(tickets).map((t) => t.id)).toEqual([
      "TKT-2041", // urgent
      "TKT-2043", // high, 30 Nov 18:20
      "TKT-2042", // high, 1 Dec 10:25
      "TKT-2047", // medium, 29 Nov 15:40
      "TKT-2048", // medium, 1 Dec 08:35
      "TKT-2044", // medium, 1 Dec 10:45
      "TKT-2046", // low, 29 Nov 12:00
      "TKT-2045", // low, 1 Dec 11:15
      "TKT-2052", // resolved, updated 30 Nov 12:10
      "TKT-2050", // closed, updated 29 Nov 09:00
      "TKT-2051", // resolved, updated 28 Nov 17:30
      "TKT-2049", // resolved, updated 28 Nov 12:30
    ]);
  });

  it("breaks every tie by ticket ID, whatever the input order", () => {
    const twin = (id: `TKT-${string}`, patch: Partial<Ticket>): Ticket => ({ ...byId("TKT-2049"), id, ...patch });
    const ties = [
      twin("TKT-3002", { status: "open", resolvedAt: null }),
      twin("TKT-3001", { status: "open", resolvedAt: null }),
      twin("TKT-3004", {}),
      twin("TKT-3003", { status: "closed" }),
    ];
    for (const input of [ties, [...ties].reverse()]) expect(orderTicketQueue(input).map((t) => t.id)).toEqual(["TKT-3001", "TKT-3002", "TKT-3003", "TKT-3004"]);
    expect(compareTicketQueue(ties[0], ties[0])).toBe(0);
  });

  it("re-orders as the session changes tickets, without changing the input", () => {
    const ledger = ledgerOf(["status", "TKT-2042", "resolved", "x"], ["status", "TKT-2049", "in-progress", "Again"]);
    const snapshot = structuredClone(tickets);
    expect(orderTicketQueue(adjusted(ledger)).map((t) => t.id)).toEqual([
      "TKT-2041",
      "TKT-2043",
      "TKT-2047",
      "TKT-2048",
      "TKT-2044",
      "TKT-2049", // reopened: low, created 28 Nov, so now the oldest low-priority ticket
      "TKT-2046",
      "TKT-2045",
      "TKT-2042", // resolved at the sample time: the most recently updated finished ticket
      "TKT-2052",
      "TKT-2050",
      "TKT-2051",
    ]);
    expect(tickets).toEqual(snapshot);
  });

  it("summarises the queue by status, urgency, owner, escalation and overdue (Open > 24h)", () => {
    expect(summarizeTicketQueue(tickets, escalations, NOW)).toEqual({
      total: 12,
      open: 8,
      highPriority: 3,
      unassigned: 2,
      urgent: 1,
      escalated: 2,
      overdue: 2,
      byStatus: { open: 4, "in-progress": 3, "waiting-on-customer": 1, resolved: 3, closed: 1 },
    });
    expect(summarizeTicketQueue(tickets, escalations).overdue).toBe(0);
    const ledger = ledgerOf(["assign", "TKT-2043", "TM-07"], ["status", "TKT-2043", "resolved", "Replaced"], ["status", "TKT-2052", "closed"]);
    expect(summarizeTicketQueue(adjusted(ledger), escalations, NOW)).toMatchObject({
      open: 7,
      highPriority: 2,
      unassigned: 1,
      overdue: 2,
      byStatus: { open: 3, "in-progress": 3, "waiting-on-customer": 1, resolved: 3, closed: 2 },
    });
  });

  it("ages tickets from the sample clock", () => {
    expect(ticketAgeMinutes(byId("TKT-2045"), NOW)).toBe(15);
    expect(ticketAgeMinutes(byId("TKT-2041"), NOW)).toBe(145);
  });
});

describe("owner candidates", () => {
  it("lists everyone who can handle tickets in team order, with their load and the customer's language", () => {
    const candidates = ticketOwnerCandidates(byId("TKT-2041"), members, tickets);
    expect(candidates.map((c) => [c.member.id, c.unresolvedOwned, c.speaksCustomerLanguage, c.current])).toEqual([
      ["TM-01", 0, true, false],
      ["TM-02", 1, true, false],
      ["TM-06", 3, true, true],
      ["TM-07", 2, false, false],
    ]);
  });

  it("counts load from the tickets passed, so session updates show", () => {
    const ledger = ledgerOf(["assign", "TKT-2043", "TM-07"], ["assign", "TKT-2045", "TM-07"]);
    const tm07 = ticketOwnerCandidates(byId("TKT-2041"), members, adjusted(ledger)).find((c) => c.member.id === "TM-07");
    expect(tm07?.unresolvedOwned).toBe(4);
  });
});

describe("seeded random ticket update sequences (deterministic)", () => {
  it("keep every record valid, every entry consistent and the ledger append-only", () => {
    let seed = 20261207;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; // exact 32-bit LCG, so failures reproduce
      return Math.floor((seed / 2 ** 32) * n);
    };
    const notes = ["", "   ", "Called the customer", "Replacement sent", "x".repeat(201)];
    const memberIds = [...members.map((m) => m.id), "TM-99", null];
    const handlers = members.filter(canHandleTickets).map((m) => m.id);
    const ticketSnapshot = structuredClone(tickets);
    const escalationSnapshot = structuredClone(escalations);
    let recorded = 0;
    let rejected = 0;
    const seen = new Set<string>();
    for (let run = 0; run < 300; run++) {
      let ledger: TicketUpdateLedger = [];
      for (let step = random(18); step >= 0; step--) {
        const current = adjusted(ledger);
        const valid = random(4) > 0;
        const ticket = current[random(current.length)];
        const before = ledger;
        if (random(3) === 0) {
          const assigneeId = valid ? handlers[random(handlers.length)] : memberIds[random(memberIds.length)];
          const draft = { ticketId: !valid && random(10) === 0 ? "TKT-9999" : ticket.id, assigneeId, note: valid ? notes[random(4)] : notes[random(notes.length)] };
          const expected = validateTicketAssignment(current, draft, CONTEXT).ok;
          const result = recordTicketAssignment(tickets, ledger, draft, CONTEXT);
          expect(result.ok, `run ${run}: ${JSON.stringify(draft)}`).toBe(expected);
          if (result.ok) ledger = result.ledger;
        } else {
          const allowed = TICKET_TRANSITIONS[ticket.status];
          const target = valid && allowed.length > 0 ? allowed[random(allowed.length)] : random(12) === 0 ? null : TICKET_STATUSES[random(TICKET_STATUSES.length)];
          const draft = { ticketId: !valid && random(10) === 0 ? "TKT-9999" : ticket.id, target, note: valid ? notes[2 + random(2)] : notes[random(notes.length)] };
          const expected = validateTicketStatusChange(current, draft, CONTEXT).ok;
          const result = recordTicketStatusChange(tickets, ledger, draft, CONTEXT);
          expect(result.ok, `run ${run}: ${JSON.stringify(draft)}`).toBe(expected);
          if (result.ok) ledger = result.ledger;
        }
        if (ledger === before) {
          rejected++;
        } else {
          expect(ledger.slice(0, -1)).toEqual(before);
          recorded++;
        }
      }
      const current = adjusted(ledger);
      for (const t of current) expect(integrityProblems(t), `run ${run} ${t.id}`).toEqual([]);
      // Escalated tickets are never resolved while their escalation awaits a decision.
      for (const id of ["TKT-2041", "TKT-2047"]) expect(isOpenTicket(current.find((t) => t.id === id)!), id).toBe(true);
      expect(ledger.map((e) => e.sequence)).toEqual(ledger.map((_, i) => i + 1));
      const status = new Map(tickets.map((t) => [t.id, t.status]));
      const owner = new Map(tickets.map((t) => [t.id, t.assigneeId]));
      for (const e of ledger) {
        expect([e.effectiveAt, e.execution]).toEqual([NOW, "simulated"]);
        if (e.kind === "status") {
          seen.add(`${e.previousStatus}→${e.newStatus}`);
          expect(e.previousStatus).toBe(status.get(e.ticketId));
          expect(isAllowedTicketTransition(e.previousStatus, e.newStatus)).toBe(true);
          if (e.newStatus === "resolved" || isReopening(e.previousStatus, e.newStatus)) expect(e.note?.length).toBeGreaterThan(0);
          status.set(e.ticketId, e.newStatus);
        } else if (e.kind === "assignment") {
          seen.add("assignment");
          expect(e.previousAssigneeId).toBe(owner.get(e.ticketId));
          expect(e.newAssigneeId).not.toBe(e.previousAssigneeId);
          expect(isOpenTicket({ status: status.get(e.ticketId)! })).toBe(true);
          owner.set(e.ticketId, e.newAssigneeId);
        }
        if (e.note !== null) expect(e.note.length).toBeLessThanOrEqual(MAX_TICKET_NOTE_LENGTH);
      }
      const s = summarizeTicketQueue(current, escalations);
      expect(Object.values(s.byStatus).reduce((a, b) => a + b)).toBe(12);
      expect(s.byStatus.open + s.byStatus["in-progress"] + s.byStatus["waiting-on-customer"]).toBe(s.open);
      // The queue keeps unresolved tickets ahead of resolved and closed ones.
      const queue = orderTicketQueue(current);
      expect(queue.slice(0, s.open).every(isOpenTicket)).toBe(true);
    }
    expect(tickets).toEqual(ticketSnapshot);
    expect(escalations).toEqual(escalationSnapshot);
    expect(recorded).toBeGreaterThan(1000);
    expect(rejected).toBeGreaterThan(500);
    // Every allowed transition and assignment was exercised.
    expect(seen).toEqual(new Set([...TICKET_STATUSES.flatMap((from) => TICKET_TRANSITIONS[from].map((to) => `${from}→${to}`)), "assignment"]));
  });
});

describe("ticket list: rows, search and filters", () => {
  const records = { customers, products, members, escalations };
  const rows = describeTickets(orderTicketQueue(tickets), records, NOW);
  const ids = (filter: Partial<TicketFilter>, from = rows) => filterTicketRows(from, { ...NO_TICKET_FILTER, ...filter }).map((r) => r.ticket.id);

  it("resolves each ticket's customer, city, owner, related records and open escalations", () => {
    const first = rows[0];
    expect(first.ticket.id).toBe("TKT-2041");
    expect([first.customer, first.city, first.assignee]).toEqual(["Bhosale Electrical Works", "Pune", "Sneha Kulkarni"]);
    expect(first.related.map((r) => r.ref.id)).toEqual(["DSP-1043", "PRD-001"]);
    expect(first.related[0].label).toBe("DSP-1043");
    expect(first.related[1].label).toBe(products.find((p) => p.id === "PRD-001")!.name);
    expect(first.escalations.map((e) => e.id)).toEqual(["ESC-0032"]);
    expect(rows.find((r) => r.ticket.id === "TKT-2043")?.assignee).toBeNull();
  });

  it("degrades missing customers, products and owners to labelled placeholders", () => {
    const [row] = describeTickets([byId("TKT-2041")], { customers: [], products: [], members: [], escalations: [] }, NOW);
    expect([row.customer, row.city, row.assignee, row.related[1].label]).toEqual([
      "Unknown customer (CUS-002)",
      null,
      "Unknown team member (TM-06)",
      "Unknown product (PRD-001)",
    ]);
  });

  it("searches ID, subject, summary, customer, city, related IDs and product names, case-insensitively", () => {
    expect(ids({ query: "tkt-2045" })).toEqual(["TKT-2045"]);
    expect(ids({ query: "FLICKERING" })).toEqual(["TKT-2043"]);
    expect(ids({ query: "SO-0419" })).toEqual(["TKT-2041"]); // summary
    expect(ids({ query: "mehta" })).toEqual(rows.filter((r) => r.customer.includes("Mehta")).map((r) => r.ticket.id));
    expect(ids({ query: "mumbai" })).toEqual(rows.filter((r) => r.city === "Mumbai").map((r) => r.ticket.id));
    expect(ids({ query: "DSP-1037" })).toEqual(["TKT-2043", "TKT-2050"]);
    const panel = products.find((p) => p.id === "PRD-007")!.name.split(" ")[0];
    expect(ids({ query: panel })).toEqual(expect.arrayContaining(["TKT-2043", "TKT-2046"]));
    expect(ids({ query: "no such words" })).toEqual([]);
  });

  it("filters by status, priority and owner", () => {
    expect(ids({ status: "unresolved" })).toEqual(rows.slice(0, 8).map((r) => r.ticket.id));
    expect(ids({ status: "waiting-on-customer" })).toEqual(["TKT-2046"]);
    expect(ids({ status: "closed" })).toEqual(["TKT-2050"]);
    expect(ids({ priority: "high-or-urgent" })).toEqual(["TKT-2041", "TKT-2043", "TKT-2042"]);
    expect(ids({ priority: "urgent" })).toEqual(["TKT-2041"]);
    expect(ids({ owner: "unassigned" })).toEqual(["TKT-2043", "TKT-2045"]);
    expect(ids({ owner: "TM-02" })).toEqual(["TKT-2047", "TKT-2052"]);
    expect(ids({ owner: "TM-02", status: "unresolved", query: "TKT" })).toEqual(["TKT-2047"]);
    expect(isTicketFiltering(NO_TICKET_FILTER)).toBe(false);
    expect(isTicketFiltering({ ...NO_TICKET_FILTER, query: "   " })).toBe(false);
    expect(isTicketFiltering({ ...NO_TICKET_FILTER, owner: "unassigned" })).toBe(true);
  });

  it("filters session-adjusted rows by their adjusted status and owner", () => {
    const ledger = ledgerOf(["assign", "TKT-2043", "TM-07"], ["status", "TKT-2043", "resolved", "Replaced"]);
    const live = describeTickets(orderTicketQueue(adjusted(ledger)), records, NOW);
    expect(ids({ owner: "unassigned" }, live)).toEqual(["TKT-2045"]);
    expect(ids({ status: "resolved" }, live)[0]).toBe("TKT-2043");
  });
});

describe("ticket IDs", () => {
  it("recognises the TKT- shape only", () => {
    expect(isTicketId("TKT-2041")).toBe(true);
    for (const value of ["tkt-2041", "TKT-", "DSP-1043", "TKT 2041", "TKT-20/41"]) expect(isTicketId(value), value).toBe(false);
  });
});
