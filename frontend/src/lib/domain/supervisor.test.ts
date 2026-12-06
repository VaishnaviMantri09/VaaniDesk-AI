import { describe, expect, it } from "vitest";

import { listSessions } from "@/lib/data/assistant";
import { listCustomers } from "@/lib/data/customers";
import { listDispatches } from "@/lib/data/dispatches";
import { getDataSnapshot } from "@/lib/data/sample";
import { listEscalations } from "@/lib/data/supervisor";
import { listTickets } from "@/lib/data/tickets";
import { listTeamMembers } from "@/lib/data/workspace";
import type { ISODateTime, MemberId } from "@/lib/domain/common";
import {
  describeEscalations,
  type EscalationFilter,
  filterEscalationRows,
  isEscalationFiltering,
  NO_ESCALATION_FILTER,
} from "@/lib/domain/escalation-list";
import {
  applyEscalationDecisions,
  compareEscalationQueue,
  describeEscalationTransitionBlock,
  type Escalation,
  escalationAgeMinutes,
  escalationAuthority,
  type EscalationDecisionContext,
  type EscalationDecisionEntry,
  type EscalationDecisionLedger,
  escalationDecisionOptions,
  escalationHistory,
  ESCALATION_STATUSES,
  type EscalationStatus,
  escalationTransitionBlock,
  ESCALATION_TRANSITIONS,
  isAllowedEscalationTransition,
  isEscalationDecisionEntry,
  isEscalationId,
  isFinalEscalation,
  isUnresolvedEscalation,
  MAX_ESCALATION_NOTE_LENGTH,
  normalizeEscalationNote,
  orderEscalationQueue,
  recordEscalationDecision,
  recordEscalationNote,
  recordEscalationPriority,
  recordEscalationReassign,
  requiredDecisionNotePrompt,
  summarizeEscalationQueue,
  type SupervisorMember,
  validateEscalationDecision,
} from "@/lib/domain/supervisor";
import {
  applyTicketUpdates,
  awaitingEscalations,
  isOpenTicket,
  recordTicketAssignment,
  recordTicketStatusChange,
  type TicketSessionContext,
  ticketStatusOptions,
  TICKET_TRANSITIONS,
  type TicketUpdateLedger,
  withEscalationDecisions,
} from "@/lib/domain/tickets";
import { toEpochMs } from "@/lib/domain/time";
import { canHandleTickets, canSupervise } from "@/lib/domain/workspace";

const [{ asOf: NOW }, escalations, team, tickets, dispatches, sessions, customers] = await Promise.all([
  getDataSnapshot(),
  listEscalations(),
  listTeamMembers(),
  listTickets(),
  listDispatches(),
  listSessions(),
  listCustomers(),
]);
const members: SupervisorMember[] = team.map(({ id, name, role }) => ({ id, name, role }));
/** The signed-in sample member: Priya Sharma, the owner. */
const OWNER: EscalationDecisionContext = { members, actorId: "TM-01", effectiveAt: NOW };
/** Rahul Deshmukh, the operations manager, assigned four of the five sample escalations. */
const MANAGER: EscalationDecisionContext = { members, actorId: "TM-02", effectiveAt: NOW };
const byId = (id: string) => escalations.find((e) => e.id === id)!;

type Step = [escalationId: string, target: EscalationStatus, note?: string, context?: EscalationDecisionContext];
/** Records each decision through the same validated path the UI uses; throws if one is rejected. */
function ledgerOf(...steps: Step[]): EscalationDecisionLedger {
  let ledger: EscalationDecisionLedger = [];
  for (const [escalationId, target, note = "", context = OWNER] of steps) {
    const result = recordEscalationDecision(escalations, ledger, { escalationId, target, note }, context);
    if (!result.ok) throw new Error(`${escalationId} → ${target}: ${JSON.stringify(result.errors)}`);
    ledger = result.ledger;
  }
  return ledger;
}
const adjusted = (ledger: EscalationDecisionLedger) => applyEscalationDecisions(escalations, ledger);
const errorsOf = (escalationId: string, target: EscalationStatus | null, note = "", context = OWNER, from: readonly Escalation[] = escalations) => {
  const result = validateEscalationDecision(from, { escalationId, target, note }, context);
  if (result.ok) throw new Error("expected errors");
  return result.errors;
};
const codes = (errors: object) => Object.fromEntries(Object.entries(errors).map(([field, e]) => [field, (e as { code: string }).code]));

/**
 * The dataset's escalation integrity constraints (lib/mock/integrity.test.ts), restated so every
 * session-adjusted record can be held to them.
 */
function integrityProblems(e: Escalation): string[] {
  const problems: string[] = [];
  const atOrBefore = (a: ISODateTime, b: ISODateTime) => toEpochMs(a) <= toEpochMs(b);
  const open = isUnresolvedEscalation(e);
  if ((e.closedAt === null) !== open) problems.push("closedAt does not match status");
  if ((e.resolutionNote === null) !== open) problems.push("resolutionNote does not match status");
  if (e.resolutionNote !== null && e.resolutionNote.trim() === "") problems.push("empty resolution note");
  if (!atOrBefore(e.createdAt, e.updatedAt)) problems.push("update before creation");
  if (e.closedAt && !(atOrBefore(e.createdAt, e.closedAt) && atOrBefore(e.closedAt, e.updatedAt))) problems.push("closing order");
  for (const time of [e.createdAt, e.updatedAt, e.closedAt]) if (time && !atOrBefore(time, NOW)) problems.push(`after the sample clock: ${time}`);
  const supervisor = members.find((m) => m.id === e.supervisorId);
  if (!supervisor || !canSupervise(supervisor)) problems.push("supervisor cannot supervise");
  return problems;
}

/** The fields no decision may change. */
const immutable = ({ id, source, raisedBy, reason, priority, supervisorId, createdAt }: Escalation) => ({ id, source, raisedBy, reason, priority, supervisorId, createdAt });

describe("the sample escalations", () => {
  it("meet the integrity rules the session will be held to", () => {
    for (const e of escalations) expect(integrityProblems(e), e.id).toEqual([]);
  });

  it("are the designed picture: three awaiting a decision, two final", () => {
    expect(escalations.map((e) => [e.id, e.status, e.priority, e.supervisorId])).toEqual([
      ["ESC-0029", "resolved", "medium", "TM-02"],
      ["ESC-0030", "dismissed", "low", "TM-02"],
      ["ESC-0031", "pending", "urgent", "TM-02"],
      ["ESC-0032", "acknowledged", "high", "TM-02"],
      ["ESC-0033", "pending", "medium", "TM-01"],
    ]);
  });
});

describe("transition rules", () => {
  it("allows exactly five of the 16 status pairs", () => {
    const pairs = ESCALATION_STATUSES.flatMap((from) => ESCALATION_STATUSES.map((to) => [from, to] as const));
    expect(pairs).toHaveLength(16);
    expect(pairs.filter(([from, to]) => isAllowedEscalationTransition(from, to)).map(([from, to]) => `${from}→${to}`)).toEqual([
      "pending→acknowledged",
      "pending→resolved",
      "pending→dismissed",
      "acknowledged→resolved",
      "acknowledged→dismissed",
    ]);
    expect(ESCALATION_TRANSITIONS.resolved).toEqual([]);
    expect(ESCALATION_TRANSITIONS.dismissed).toEqual([]);
  });

  it("names the rule each of the 11 blocked pairs breaks: 4 repeats, 6 from a final status, 1 back to pending", () => {
    const blocks = Object.fromEntries(
      ESCALATION_STATUSES.flatMap((from) => ESCALATION_STATUSES.map((to) => [`${from}→${to}`, escalationTransitionBlock(from, to)])),
    );
    expect(blocks).toEqual({
      "pending→pending": "repeat",
      "pending→acknowledged": null,
      "pending→resolved": null,
      "pending→dismissed": null,
      "acknowledged→pending": "back-to-pending",
      "acknowledged→acknowledged": "repeat",
      "acknowledged→resolved": null,
      "acknowledged→dismissed": null,
      "resolved→pending": "final",
      "resolved→acknowledged": "final",
      "resolved→resolved": "repeat",
      "resolved→dismissed": "final",
      "dismissed→pending": "final",
      "dismissed→acknowledged": "final",
      "dismissed→resolved": "final",
      "dismissed→dismissed": "repeat",
    });
    const counts = Object.values(blocks).reduce<Record<string, number>>((acc, b) => ({ ...acc, [String(b)]: (acc[String(b)] ?? 0) + 1 }), {});
    expect(counts).toEqual({ null: 5, repeat: 4, final: 6, "back-to-pending": 1 });
  });

  it("explains each block in plain words", () => {
    expect(describeEscalationTransitionBlock("acknowledged", "acknowledged", "repeat")).toBe("It is already acknowledged.");
    expect(describeEscalationTransitionBlock("resolved", "dismissed", "final")).toBe("Resolved escalations are final: no further decision is possible.");
    expect(describeEscalationTransitionBlock("dismissed", "resolved", "final")).toBe("Dismissed escalations are final: no further decision is possible.");
    expect(describeEscalationTransitionBlock("acknowledged", "pending", "back-to-pending")).toBe("It is acknowledged. An escalation never returns to pending.");
  });

  it("lists every decision with its availability, in lifecycle order", () => {
    const view = (status: EscalationStatus) => escalationDecisionOptions({ status }).map((o) => [o.target, o.available ? "ok" : o.reason]);
    expect(view("pending")).toEqual([
      ["acknowledged", "ok"],
      ["resolved", "ok"],
      ["dismissed", "ok"],
    ]);
    expect(view("acknowledged")).toEqual([
      ["acknowledged", "It is already acknowledged."],
      ["resolved", "ok"],
      ["dismissed", "ok"],
    ]);
    expect(view("resolved").every(([, r]) => r !== "ok")).toBe(true);
    expect(view("dismissed").every(([, r]) => r !== "ok")).toBe(true);
    expect(escalationDecisionOptions({ status: "pending" }).map((o) => [o.label, o.notePrompt])).toEqual([
      ["Acknowledge", null],
      ["Resolve", "Enter a resolution note: what was decided."],
      ["Dismiss", "Enter a reason for dismissing this escalation."],
    ]);
  });

  it("treats pending and acknowledged as awaiting a decision, resolved and dismissed as final", () => {
    expect(ESCALATION_STATUSES.map((status) => [isUnresolvedEscalation({ status }), isFinalEscalation({ status })])).toEqual([
      [true, false],
      [true, false],
      [false, true],
      [false, true],
    ]);
  });
});

describe("who may decide", () => {
  const authority = (escalationId: string, actorId: string, team: readonly SupervisorMember[] = members) =>
    escalationAuthority(byId(escalationId), actorId, team);

  it("lets the owner (TM-01, the signed-in member) decide all five, on behalf of the assigned supervisor where it is someone else", () => {
    expect(escalations.map((e) => [e.id, authority(e.id, "TM-01")])).toEqual([
      ["ESC-0029", { ok: true, decidedBy: "TM-01", onBehalfOf: "TM-02" }],
      ["ESC-0030", { ok: true, decidedBy: "TM-01", onBehalfOf: "TM-02" }],
      ["ESC-0031", { ok: true, decidedBy: "TM-01", onBehalfOf: "TM-02" }],
      ["ESC-0032", { ok: true, decidedBy: "TM-01", onBehalfOf: "TM-02" }],
      ["ESC-0033", { ok: true, decidedBy: "TM-01", onBehalfOf: null }],
    ]);
  });

  it("lets the operations manager (TM-02) decide only escalations assigned to them", () => {
    for (const id of ["ESC-0029", "ESC-0030", "ESC-0031", "ESC-0032"]) expect(authority(id, "TM-02"), id).toEqual({ ok: true, decidedBy: "TM-02", onBehalfOf: null });
    expect(authority("ESC-0033", "TM-02")).toEqual({
      ok: false,
      code: "actor-not-assigned",
      message: "Rahul Deshmukh can decide only escalations assigned to them. This one is assigned to Priya Sharma; they or the owner can decide it.",
    });
  });

  it("rejects support, warehouse, delivery and unknown members", () => {
    const supervisors = members.filter(canSupervise).map((m) => m.id);
    expect(supervisors).toEqual(["TM-01", "TM-02"]);
    for (const m of members.filter((m) => !canSupervise(m))) {
      for (const e of escalations) {
        const result = authority(e.id, m.id);
        expect(result.ok, `${m.id} ${e.id}`).toBe(false);
        if (!result.ok) expect(result.code).toBe("actor-cannot-supervise");
      }
    }
    expect(authority("ESC-0031", "TM-06")).toMatchObject({
      message: "Sneha Kulkarni (Customer support) cannot decide escalations. Only the owner and the operations manager supervise.",
    });
    expect(authority("ESC-0031", "TM-99")).toEqual({ ok: false, code: "actor-not-found", message: "TM-99 is not in the team, so they cannot decide escalations." });
  });

  it("never broadens: a second operations manager cannot decide the first one's escalations, but the owner always can", () => {
    const extra: SupervisorMember[] = [...members, { id: "TM-50", name: "Second Manager", role: "operations-manager" }];
    expect(authority("ESC-0031", "TM-50", extra)).toMatchObject({ ok: false, code: "actor-not-assigned" });
    expect(authority("ESC-0031", "TM-01", extra)).toMatchObject({ ok: true, onBehalfOf: "TM-02" });
    // An owner deciding an escalation assigned to an unknown member still decides on their behalf, named as unknown.
    const orphan = { ...byId("ESC-0031"), supervisorId: "TM-77" as MemberId };
    expect(escalationAuthority(orphan, "TM-01", members)).toEqual({ ok: true, decidedBy: "TM-01", onBehalfOf: "TM-77" });
    expect(escalationAuthority(orphan, "TM-02", members)).toMatchObject({ ok: false, message: expect.stringContaining("Unknown team member (TM-77)") });
  });

  it("reports a decision the member may not make on the actor field, and records nothing", () => {
    expect(codes(errorsOf("ESC-0033", "resolved", "Approved", MANAGER))).toEqual({ actor: "actor-not-assigned" });
    expect(codes(errorsOf("ESC-0031", "acknowledged", "", { ...OWNER, actorId: "TM-04" }))).toEqual({ actor: "actor-cannot-supervise" });
    const result = recordEscalationDecision(escalations, [], { escalationId: "ESC-0033", target: "resolved", note: "Approved" }, MANAGER);
    expect(result.ok).toBe(false);
  });

  it("stamps who decided and on whose behalf", () => {
    const [owner] = ledgerOf(["ESC-0031", "acknowledged"]);
    expect([owner.decidedBy, owner.onBehalfOf]).toEqual(["TM-01", "TM-02"]);
    const [own] = ledgerOf(["ESC-0033", "resolved", "Approved as a one-time exception"]);
    expect([own.decidedBy, own.onBehalfOf]).toEqual(["TM-01", null]);
    const [manager] = ledgerOf(["ESC-0032", "dismissed", "Handled with the customer", MANAGER]);
    expect([manager.decidedBy, manager.onBehalfOf]).toEqual(["TM-02", null]);
  });
});

describe("notes", () => {
  it("requires a resolution note and a reason for dismissing; a note is optional when acknowledging", () => {
    expect(requiredDecisionNotePrompt("resolved")).toBe("Enter a resolution note: what was decided.");
    expect(requiredDecisionNotePrompt("dismissed")).toBe("Enter a reason for dismissing this escalation.");
    expect(requiredDecisionNotePrompt("acknowledged")).toBeNull();
    expect(codes(errorsOf("ESC-0031", "resolved"))).toEqual({ note: "note-missing" });
    expect(codes(errorsOf("ESC-0031", "dismissed", "   \n\t "))).toEqual({ note: "note-missing" });
    const ack = validateEscalationDecision(escalations, { escalationId: "ESC-0031", target: "acknowledged", note: "  " }, OWNER);
    expect(ack.ok && ack.preview.note).toBeNull();
  });

  it("trims and collapses whitespace, and checks the limit after normalising", () => {
    expect(normalizeEscalationNote("  Approved\n\n as   an   exception  ")).toBe("Approved as an exception");
    const [entry] = ledgerOf(["ESC-0033", "resolved", "  Approved\n\n as   an   exception  "]);
    expect(entry.note).toBe("Approved as an exception");
    expect(adjusted([entry]).find((e) => e.id === "ESC-0033")?.resolutionNote).toBe("Approved as an exception");
    const exact = "x".repeat(MAX_ESCALATION_NOTE_LENGTH);
    expect(validateEscalationDecision(escalations, { escalationId: "ESC-0031", target: "resolved", note: exact }, OWNER).ok).toBe(true);
    expect(validateEscalationDecision(escalations, { escalationId: "ESC-0031", target: "resolved", note: `  ${exact}  ` }, OWNER).ok).toBe(true);
    expect(errorsOf("ESC-0031", "resolved", `${exact}y`).note).toEqual({ code: "note-too-long", message: "Shorten it to 200 characters or fewer (it has 201)." });
    expect(codes(errorsOf("ESC-0031", "acknowledged", "y".repeat(201)))).toEqual({ note: "note-too-long" });
  });
});

describe("timestamps and immutability", () => {
  it("acknowledging sets only the status and update time; the note stays on the ledger entry", () => {
    const ledger = ledgerOf(["ESC-0031", "acknowledged", "Checking stock with the warehouse"]);
    const after = adjusted(ledger).find((e) => e.id === "ESC-0031")!;
    expect(after).toEqual({ ...byId("ESC-0031"), status: "acknowledged", updatedAt: NOW });
    expect(ledger[0]).toEqual({
      sequence: 1,
      escalationId: "ESC-0031",
      previousStatus: "pending",
      newStatus: "acknowledged",
      decidedBy: "TM-01",
      onBehalfOf: "TM-02",
      note: "Checking stock with the warehouse",
      effectiveAt: NOW,
      execution: "simulated",
    });
  });

  it("resolving or dismissing also stamps the closing time and the note", () => {
    const resolved = adjusted(ledgerOf(["ESC-0032", "resolved", "Redelivery confirmed for today"])).find((e) => e.id === "ESC-0032")!;
    expect(resolved).toEqual({ ...byId("ESC-0032"), status: "resolved", updatedAt: NOW, closedAt: NOW, resolutionNote: "Redelivery confirmed for today" });
    const dismissed = adjusted(ledgerOf(["ESC-0031", "dismissed", "Stock arrived; no decision needed"])).find((e) => e.id === "ESC-0031")!;
    expect(dismissed).toEqual({ ...byId("ESC-0031"), status: "dismissed", updatedAt: NOW, closedAt: NOW, resolutionNote: "Stock arrived; no decision needed" });
  });

  it("never changes the source, reason, priority, supervisor, raiser or creation time", () => {
    const ledger = ledgerOf(["ESC-0031", "acknowledged"], ["ESC-0031", "resolved", "Done"], ["ESC-0032", "dismissed", "No"], ["ESC-0033", "resolved", "Yes"]);
    const after = adjusted(ledger);
    for (const e of after) expect(immutable(e), e.id).toEqual(immutable(byId(e.id)));
  });

  it("rejects a decision time earlier than any time on the record, and accepts the record's own latest time", () => {
    // ESC-0032 was last updated at 10:05; ESC-0031 created at 09:16.
    expect(codes(errorsOf("ESC-0032", "resolved", "Done", { ...OWNER, effectiveAt: "2026-12-01T10:04:59+05:30" }))).toEqual({ escalation: "time-before-record" });
    expect(codes(errorsOf("ESC-0031", "acknowledged", "", { ...OWNER, effectiveAt: "2026-12-01T09:00:00+05:30" }))).toEqual({ escalation: "time-before-record" });
    expect(validateEscalationDecision(escalations, { escalationId: "ESC-0032", target: "resolved", note: "Done" }, { ...OWNER, effectiveAt: "2026-12-01T10:05:00+05:30" }).ok).toBe(true);
    // Offsets are compared as instants: 04:35 UTC is 10:05 IST.
    expect(validateEscalationDecision(escalations, { escalationId: "ESC-0032", target: "resolved", note: "Done" }, { ...OWNER, effectiveAt: "2026-12-01T04:35:00Z" }).ok).toBe(true);
    // A later decision on the same record is checked against the earlier decision's time.
    const early = recordEscalationDecision(escalations, [], { escalationId: "ESC-0031", target: "acknowledged", note: "" }, OWNER);
    if (!early.ok) throw new Error();
    const before = recordEscalationDecision(escalations, early.ledger, { escalationId: "ESC-0031", target: "resolved", note: "x" }, { ...OWNER, effectiveAt: "2026-12-01T11:29:00+05:30" });
    expect(before.ok || codes(before.errors)).toEqual({ escalation: "time-before-record" });
  });

  it("never changes the sample records or a ledger it was given; unchanged records keep their identity", () => {
    const snapshot = structuredClone(escalations);
    const ledger = ledgerOf(["ESC-0031", "acknowledged"]);
    const frozen = [...ledger];
    const after = recordEscalationDecision(escalations, ledger, { escalationId: "ESC-0031", target: "resolved", note: "Done" }, OWNER);
    expect(after.ok && after.ledger).toHaveLength(2);
    expect(ledger).toEqual(frozen);
    expect(escalations).toEqual(snapshot);
    const applied = adjusted(ledger);
    expect(applied).not.toBe(escalations);
    for (const id of ["ESC-0029", "ESC-0030", "ESC-0032", "ESC-0033"]) expect(applied.find((e) => e.id === id)).toBe(byId(id));
    expect(applied.find((e) => e.id === "ESC-0031")).not.toBe(byId("ESC-0031"));
    expect(adjusted([])).toEqual(escalations);
  });
});

describe("validation and recording", () => {
  it("rejects repeats, decisions on final escalations and returns to pending", () => {
    expect(codes(errorsOf("ESC-0032", "acknowledged"))).toEqual({ target: "target-repeat" });
    expect(codes(errorsOf("ESC-0032", "pending"))).toEqual({ target: "target-back-to-pending" });
    expect(codes(errorsOf("ESC-0031", "pending"))).toEqual({ target: "target-repeat" });
    for (const id of ["ESC-0029", "ESC-0030"]) {
      for (const target of ["pending", "acknowledged", "dismissed", "resolved"] as const) {
        expect(errorsOf(id, target, "Note").target?.code, `${id} → ${target}`).toMatch(/^target-(final|repeat)$/);
      }
    }
    // A decision made in this tab is final too.
    const ledger = ledgerOf(["ESC-0031", "resolved", "Done"]);
    expect(codes(errorsOf("ESC-0031", "dismissed", "No", OWNER, adjusted(ledger)))).toEqual({ target: "target-final" });
  });

  it("reports an unknown escalation and a missing decision, every problem at once", () => {
    expect(codes(errorsOf("ESC-9999", "resolved", ""))).toEqual({ escalation: "escalation-not-found", note: "note-missing" });
    expect(codes(errorsOf("not an id", null, "x".repeat(300)))).toEqual({ escalation: "escalation-not-found", target: "target-missing", note: "note-too-long" });
    expect(codes(errorsOf("ESC-0033", null, "", MANAGER))).toEqual({ actor: "actor-not-assigned", target: "target-missing" });
  });

  it("re-validates against the latest ledger: a second confirmation in the same tick sees the first", () => {
    const first = recordEscalationDecision(escalations, [], { escalationId: "ESC-0031", target: "acknowledged", note: "" }, OWNER);
    if (!first.ok) throw new Error();
    // Same draft again (a stale dialog): rejected as a repeat, nothing appended.
    const again = recordEscalationDecision(escalations, first.ledger, { escalationId: "ESC-0031", target: "acknowledged", note: "" }, OWNER);
    expect(again.ok || codes(again.errors)).toEqual({ target: "target-repeat" });
    const next = recordEscalationDecision(escalations, first.ledger, { escalationId: "ESC-0031", target: "resolved", note: "Done" }, OWNER);
    expect(next.ok && next.decision).toMatchObject({ sequence: 2, previousStatus: "acknowledged", newStatus: "resolved" });
  });

  it("lists one escalation's decisions newest first", () => {
    const ledger = ledgerOf(["ESC-0031", "acknowledged"], ["ESC-0033", "resolved", "Approved"], ["ESC-0031", "dismissed", "Stock arrived"]);
    expect(escalationHistory(ledger, "ESC-0031").map((e) => e.sequence)).toEqual([3, 1]);
    expect(escalationHistory(ledger, "ESC-0032")).toEqual([]);
  });
});

describe("applyEscalationDecisions rejects ledgers the rules could never produce", () => {
  const entry = (overrides: Partial<EscalationDecisionEntry>): EscalationDecisionEntry => ({
    sequence: 1,
    escalationId: "ESC-0031",
    previousStatus: "pending",
    newStatus: "acknowledged",
    decidedBy: "TM-02",
    onBehalfOf: null,
    note: null,
    effectiveAt: NOW,
    execution: "simulated",
    ...overrides,
  });

  it("accepts a well-formed entry and skips entries for escalations it was not given", () => {
    expect(() => applyEscalationDecisions(escalations, [entry({})])).not.toThrow();
    expect(applyEscalationDecisions([byId("ESC-0033")], [entry({})])).toEqual([byId("ESC-0033")]);
  });

  it.each([
    ["a wrong starting status", { previousStatus: "acknowledged" as const, newStatus: "resolved" as const, note: "x" }],
    ["a disallowed transition", { newStatus: "pending" as const }],
    ["a decision on a final escalation", { escalationId: "ESC-0029" as const, previousStatus: "resolved" as const, newStatus: "dismissed" as const, note: "x" }],
    ["a time before the record's own", { effectiveAt: "2026-12-01T09:00:00+05:30" }],
    ["a decider who is not the supervisor and not acting for them", { decidedBy: "TM-01" as const }],
    ["an on-behalf decision naming someone else", { decidedBy: "TM-01" as const, onBehalfOf: "TM-03" as const }],
    ["an on-behalf decision by the supervisor themselves", { onBehalfOf: "TM-02" as const }],
    ["a resolution without a note", { newStatus: "resolved" as const }],
    ["a dismissal with an empty note", { newStatus: "dismissed" as const, note: "" }],
    ["a note over the limit", { note: "x".repeat(201) }],
  ])("throws on %s", (_name, overrides) => {
    expect(() => applyEscalationDecisions(escalations, [entry(overrides)])).toThrow(RangeError);
  });
});

describe("the supervisor queue", () => {
  it("puts escalations awaiting a decision first by priority then age, then decided ones most recently closed first", () => {
    expect(orderEscalationQueue(escalations).map((e) => e.id)).toEqual(["ESC-0031", "ESC-0032", "ESC-0033", "ESC-0030", "ESC-0029"]);
    const after = orderEscalationQueue(adjusted(ledgerOf(["ESC-0033", "resolved", "Approved"], ["ESC-0031", "acknowledged"])));
    expect(after.map((e) => [e.id, e.status])).toEqual([
      ["ESC-0031", "acknowledged"],
      ["ESC-0032", "acknowledged"],
      ["ESC-0033", "resolved"],
      ["ESC-0030", "dismissed"],
      ["ESC-0029", "resolved"],
    ]);
    expect(escalations.map((e) => e.id)).toEqual(["ESC-0029", "ESC-0030", "ESC-0031", "ESC-0032", "ESC-0033"]);
  });

  it("matches the dashboard's order for escalations awaiting a decision, and breaks ties by ID", () => {
    const a = { ...byId("ESC-0031"), id: "ESC-0041" as const };
    const b = { ...byId("ESC-0031"), id: "ESC-0040" as const };
    expect(orderEscalationQueue([a, b]).map((e) => e.id)).toEqual(["ESC-0040", "ESC-0041"]);
    const c = { ...byId("ESC-0029"), id: "ESC-0051" as const };
    const d = { ...byId("ESC-0029"), id: "ESC-0050" as const };
    expect([c, d].sort(compareEscalationQueue).map((e) => e.id)).toEqual(["ESC-0050", "ESC-0051"]);
  });

  it("summarises the queue by status", () => {
    expect(summarizeEscalationQueue(escalations)).toEqual({
      total: 5,
      unresolved: 3,
      highPriority: 2,
      urgent: 1,
      byStatus: { pending: 2, acknowledged: 1, resolved: 1, dismissed: 1 },
    });
    expect(summarizeEscalationQueue(adjusted(ledgerOf(["ESC-0031", "resolved", "Done"])))).toEqual({
      total: 5,
      unresolved: 2,
      highPriority: 1,
      urgent: 0,
      byStatus: { pending: 1, acknowledged: 1, resolved: 2, dismissed: 1 },
    });
  });

  it("measures age from when it was raised", () => {
    expect(escalationAgeMinutes(byId("ESC-0032"), NOW)).toBe(108);
    expect(escalationAgeMinutes(byId("ESC-0032"), "2026-12-01T09:00:00+05:30")).toBe(0);
  });

  it("recognises the ESC- shape only", () => {
    expect(isEscalationId("ESC-0032")).toBe(true);
    for (const value of ["esc-0032", "ESC-", "TKT-2041", "ESC 0032", "ESC-00/32"]) expect(isEscalationId(value), value).toBe(false);
  });
});

describe("seeded random decision sequences (deterministic)", () => {
  it("keep every record valid and immutable fields fixed, every entry consistent and the ledger append-only", () => {
    let seed = 20261209;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; // exact 32-bit LCG, so failures reproduce
      return Math.floor((seed / 2 ** 32) * n);
    };
    const notes = ["", "   ", "Approved", "Customer called back", "x".repeat(201)];
    const actors = [...members.map((m) => m.id), "TM-99"];
    const snapshot = structuredClone(escalations);
    let recorded = 0;
    let rejected = 0;
    const seen = new Set<string>();
    const rejections = new Set<string>();
    for (let run = 0; run < 400; run++) {
      let ledger: EscalationDecisionLedger = [];
      for (let step = random(10); step >= 0; step--) {
        const current = adjusted(ledger);
        const escalation = current[random(current.length)];
        const valid = random(3) > 0;
        const allowed = ESCALATION_TRANSITIONS[escalation.status];
        const target = valid && allowed.length > 0 ? allowed[random(allowed.length)] : random(10) === 0 ? null : ESCALATION_STATUSES[random(4)];
        const context = { members, actorId: valid ? (random(2) === 0 ? "TM-01" : "TM-02") : actors[random(actors.length)], effectiveAt: NOW };
        const draft = { escalationId: !valid && random(8) === 0 ? "ESC-9999" : escalation.id, target, note: valid ? notes[2 + random(2)] : notes[random(notes.length)] };
        const expected = validateEscalationDecision(current, draft, context);
        const before = ledger;
        const result = recordEscalationDecision(escalations, ledger, draft, context);
        expect(result.ok, `run ${run}: ${JSON.stringify(draft)} by ${context.actorId}`).toBe(expected.ok);
        if (result.ok) {
          ledger = result.ledger;
          expect(ledger.slice(0, -1)).toEqual(before);
          recorded++;
        } else {
          for (const e of Object.values(result.errors)) rejections.add(e.code);
          rejected++;
        }
      }
      const current = adjusted(ledger);
      for (const e of current) {
        expect(integrityProblems(e), `run ${run} ${e.id}`).toEqual([]);
        expect(immutable(e), `run ${run} ${e.id}`).toEqual(immutable(byId(e.id)));
      }
      expect(ledger.map((e) => e.sequence)).toEqual(ledger.map((_, i) => i + 1));
      const status = new Map(escalations.map((e) => [e.id, e.status]));
      for (const e of ledger) {
        if (!isEscalationDecisionEntry(e)) continue;
        seen.add(`${e.previousStatus}→${e.newStatus}`);
        expect([e.effectiveAt, e.execution]).toEqual([NOW, "simulated"]);
        expect(e.previousStatus).toBe(status.get(e.escalationId));
        expect(isAllowedEscalationTransition(e.previousStatus, e.newStatus)).toBe(true);
        const supervisor = byId(e.escalationId).supervisorId;
        if (e.onBehalfOf === null) expect(e.decidedBy).toBe(supervisor);
        else expect([e.onBehalfOf, members.find((m) => m.id === e.decidedBy)?.role]).toEqual([supervisor, "owner"]);
        if (isFinalEscalation({ status: e.newStatus })) expect(e.note?.length).toBeGreaterThan(0);
        if (e.note !== null) expect(e.note.length).toBeLessThanOrEqual(MAX_ESCALATION_NOTE_LENGTH);
        status.set(e.escalationId, e.newStatus);
      }
      // Final escalations stay final: the sample's two never appear in a ledger.
      expect(ledger.some((e) => e.escalationId === "ESC-0029" || e.escalationId === "ESC-0030")).toBe(false);
      const s = summarizeEscalationQueue(current);
      expect(s.byStatus.pending + s.byStatus.acknowledged).toBe(s.unresolved);
      expect(orderEscalationQueue(current).slice(0, s.unresolved).every(isUnresolvedEscalation)).toBe(true);
    }
    expect(escalations).toEqual(snapshot);
    // At most five decisions fit in one session (ESC-0031 and ESC-0033 twice, ESC-0032 once).
    expect(recorded).toBeGreaterThan(500);
    expect(rejected).toBeGreaterThan(500);
    // Every allowed transition was exercised, and every kind of rejection seen.
    expect(seen).toEqual(new Set(ESCALATION_STATUSES.flatMap((from) => ESCALATION_TRANSITIONS[from].map((to) => `${from}→${to}`))));
    for (const code of ["escalation-not-found", "actor-not-found", "actor-cannot-supervise", "actor-not-assigned", "target-missing", "target-repeat", "target-final", "target-back-to-pending", "note-missing", "note-too-long"]) {
      expect(rejections.has(code), code).toBe(true);
    }
  });
});

describe("ticket blocking across the ticket and escalation ledgers", () => {
  const ticketMembers = team.map(({ id, name, role, languages }) => ({ id, name, role, languages }));
  const SESSION: TicketSessionContext = { members: ticketMembers, escalations, effectiveAt: NOW };
  const resolve = (ticketId: string, decisions: EscalationDecisionLedger, ticketLedger: TicketUpdateLedger = []) =>
    recordTicketStatusChange(tickets, ticketLedger, { ticketId, target: "resolved", note: "Fixed" }, withEscalationDecisions(SESSION, decisions));
  const resolveOptions = (ticketId: string, decisions: EscalationDecisionLedger) =>
    ticketStatusOptions(tickets.find((t) => t.id === ticketId)!, withEscalationDecisions(SESSION, decisions)).find((o) => o.target === "resolved")!;

  it("keeps TKT-2041 blocked while ESC-0032 is acknowledged, and TKT-2047 while ESC-0033 is pending or acknowledged", () => {
    const blocked = resolve("TKT-2041", []);
    expect(blocked.ok || codes(blocked.errors)).toEqual({ target: "target-escalation-pending" });
    const ack = ledgerOf(["ESC-0033", "acknowledged", "Checking the invoice"]);
    const r = resolve("TKT-2047", ack);
    expect(r.ok || codes(r.errors)).toEqual({ target: "target-escalation-pending" });
    expect(resolveOptions("TKT-2047", ack)).toMatchObject({ available: false, reason: expect.stringContaining("ESC-0033 (acknowledged)") });
  });

  it("makes TKT-2041 resolvable once ESC-0032 is resolved or dismissed in this tab, and blocked again after a reset", () => {
    for (const decision of [ledgerOf(["ESC-0032", "resolved", "Redelivered"]), ledgerOf(["ESC-0032", "dismissed", "Customer withdrew"])]) {
      expect(resolveOptions("TKT-2041", decision)).toMatchObject({ available: true });
      const result = resolve("TKT-2041", decision);
      expect(result.ok && result.update).toMatchObject({ ticketId: "TKT-2041", previousStatus: "open", newStatus: "resolved" });
    }
    // Reset clears every ledger together: with no decisions, the sample escalation blocks again.
    expect(resolveOptions("TKT-2041", [])).toMatchObject({ available: false });
  });

  it("never lets ESC-0031 (raised from DSP-1043) affect TKT-2041, which refers to DSP-1043", () => {
    const decided = ledgerOf(["ESC-0031", "resolved", "Stock arrived"]);
    expect(resolveOptions("TKT-2041", decided)).toEqual(resolveOptions("TKT-2041", []));
    expect(awaitingEscalations("TKT-2041", adjusted(decided)).map((e) => e.id)).toEqual(["ESC-0032"]);
  });

  it("keeps a ticket with several escalations blocked until every one is decided", () => {
    const second: Escalation = { ...byId("ESC-0032"), id: "ESC-0099", status: "pending", updatedAt: byId("ESC-0032").createdAt };
    const both = [...escalations, second];
    const context: TicketSessionContext = { ...SESSION, escalations: both };
    const decide = (...steps: [string, EscalationStatus, string][]) => {
      let ledger: EscalationDecisionLedger = [];
      for (const [escalationId, target, note] of steps) {
        const r = recordEscalationDecision(both, ledger, { escalationId, target, note }, OWNER);
        if (!r.ok) throw new Error(JSON.stringify(r.errors));
        ledger = r.ledger;
      }
      return ledger;
    };
    const attempt = (ledger: EscalationDecisionLedger) =>
      recordTicketStatusChange(tickets, [], { ticketId: "TKT-2041", target: "resolved", note: "Fixed" }, withEscalationDecisions(context, ledger));
    const one = attempt(decide(["ESC-0032", "resolved", "Done"]));
    expect(one.ok || one.errors.target?.message).toBe(
      "Escalation ESC-0099 (pending) is still awaiting a supervisor decision. This ticket can be resolved once it has been decided. Escalations are not changed here.",
    );
    expect(attempt(decide(["ESC-0032", "resolved", "Done"], ["ESC-0099", "dismissed", "Duplicate"])).ok).toBe(true);
  });

  it("decisions never change a ticket, and ticket updates never change an escalation", () => {
    const snapshot = structuredClone({ tickets, escalations });
    const decisions = ledgerOf(["ESC-0032", "resolved", "Done"], ["ESC-0033", "dismissed", "Not needed"]);
    const result = resolve("TKT-2041", decisions);
    if (!result.ok) throw new Error();
    expect(applyTicketUpdates(tickets, []).map((t) => t.status)).toEqual(tickets.map((t) => t.status));
    expect(adjusted(decisions).find((e) => e.id === "ESC-0032")?.status).toBe("resolved");
    expect({ tickets, escalations }).toEqual(snapshot);
    // withEscalationDecisions with an empty ledger passes the sample escalations through.
    expect(withEscalationDecisions(SESSION, []).escalations).toBe(escalations);
  });

  it("in 400 seeded random interleaved sessions, never records a resolution while an escalation from the ticket awaits a decision", () => {
    let seed = 20261210;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const handlers = ticketMembers.filter(canHandleTickets).map((m) => m.id);
    let resolutionsOfEscalated = 0;
    let blockedAttempts = 0;
    for (let run = 0; run < 400; run++) {
      let decisions: EscalationDecisionLedger = [];
      let ticketLedger: TicketUpdateLedger = [];
      /** For each ticket entry: the decision ledger length when it was recorded. */
      const decisionsAt = new Map<number, number>();
      for (let step = random(24); step >= 0; step--) {
        if (random(3) === 0) {
          const current = adjusted(decisions).filter(isUnresolvedEscalation);
          if (current.length === 0) continue;
          const e = current[random(current.length)];
          const options = ESCALATION_TRANSITIONS[e.status];
          const result = recordEscalationDecision(escalations, decisions, { escalationId: e.id, target: options[random(options.length)], note: "Decided" }, OWNER);
          if (result.ok) decisions = result.ledger;
        } else {
          const current = applyTicketUpdates(tickets, ticketLedger);
          const t = current[random(current.length)];
          // Bias towards the escalated tickets, so resolutions of them are attempted often.
          const target = ["TKT-2041", "TKT-2047"].includes(t.id) && random(2) === 0 ? "resolved" : TICKET_TRANSITIONS[t.status][random(Math.max(TICKET_TRANSITIONS[t.status].length, 1))];
          const result =
            random(4) === 0
              ? recordTicketAssignment(tickets, ticketLedger, { ticketId: t.id, assigneeId: handlers[random(handlers.length)], note: "" }, withEscalationDecisions(SESSION, decisions))
              : target
                ? recordTicketStatusChange(tickets, ticketLedger, { ticketId: t.id, target, note: "Random" }, withEscalationDecisions(SESSION, decisions))
                : null;
          if (result?.ok) {
            ticketLedger = result.ledger;
            decisionsAt.set(ticketLedger.length, decisions.length);
          } else if (result && "target" in result.errors && result.errors.target?.code === "target-escalation-pending") {
            blockedAttempts++;
          }
        }
      }
      // At the moment each resolution was recorded, no escalation from that ticket awaited a decision.
      for (const entry of ticketLedger) {
        if (entry.kind !== "status" || entry.newStatus !== "resolved") continue;
        const atThatTime = adjusted(decisions.slice(0, decisionsAt.get(entry.sequence)));
        expect(awaitingEscalations(entry.ticketId, atThatTime), `run ${run} #${entry.sequence} ${entry.ticketId}`).toEqual([]);
        if (entry.ticketId === "TKT-2041" || entry.ticketId === "TKT-2047") resolutionsOfEscalated++;
      }
      // And since decisions are final, no resolved ticket ends the session with one awaiting either.
      const finalTickets = applyTicketUpdates(tickets, ticketLedger);
      const finalEscalations = adjusted(decisions);
      for (const t of finalTickets) if (!isOpenTicket(t)) expect(awaitingEscalations(t.id, finalEscalations), `run ${run} ${t.id}`).toEqual([]);
    }
    expect(resolutionsOfEscalated).toBeGreaterThan(100); // the escalated tickets really were resolved after decisions…
    expect(blockedAttempts).toBeGreaterThan(100); // …and really were blocked before them
  });
});

describe("escalation list: rows, search and filters", () => {
  const records = { tickets, dispatches, sessions, customers, members };
  const rows = describeEscalations(orderEscalationQueue(escalations), records, NOW);
  const ids = (filter: Partial<EscalationFilter>, from = rows) => filterEscalationRows(from, { ...NO_ESCALATION_FILTER, ...filter }).map((r) => r.escalation.id);

  it("resolves each escalation's source, customer, supervisor and raiser", () => {
    expect(rows.map((r) => [r.escalation.id, r.sourceKind, r.sourceTitle, r.customer, r.city, r.supervisor, r.raisedBy])).toEqual([
      ["ESC-0031", "Dispatch", "SO-0419 to Pune", "Bhosale Electrical Works", "Pune", "Rahul Deshmukh", "Voice assistant"],
      ["ESC-0032", "Support ticket", tickets.find((t) => t.id === "TKT-2041")!.subject, "Bhosale Electrical Works", "Pune", "Rahul Deshmukh", "Sneha Kulkarni"],
      ["ESC-0033", "Support ticket", tickets.find((t) => t.id === "TKT-2047")!.subject, expect.any(String), expect.any(String), "Priya Sharma", "Rahul Deshmukh"],
      ["ESC-0030", "Assistant conversation", "Mehta Lighting House order query", null, null, "Rahul Deshmukh", "Voice assistant"],
      ["ESC-0029", "Support ticket", tickets.find((t) => t.id === "TKT-2051")!.subject, expect.any(String), expect.any(String), "Rahul Deshmukh", "Anjali Verma"],
    ]);
    expect(rows[1].ageMinutes).toBe(108);
  });

  it("degrades missing records to labelled placeholders", () => {
    const [row] = describeEscalations([byId("ESC-0032")], { tickets: [], dispatches: [], sessions: [], customers: [], members: [] }, NOW);
    expect([row.sourceTitle, row.customer, row.supervisor, row.raisedBy]).toEqual([null, null, "Unknown team member (TM-02)", "Unknown team member (TM-06)"]);
    const [noCustomer] = describeEscalations([byId("ESC-0032")], { ...records, customers: [] }, NOW);
    expect([noCustomer.customer, noCustomer.city]).toEqual(["Unknown customer (CUS-002)", null]);
  });

  it("searches ID, reason, source ID, customer and resolution note, case-insensitively", () => {
    expect(ids({ query: "esc-0033" })).toEqual(["ESC-0033"]);
    expect(ids({ query: "COPPER wire" })).toEqual(["ESC-0031"]);
    expect(ids({ query: "TKT-2041" })).toEqual(["ESC-0032"]);
    expect(ids({ query: "SES-0102" })).toEqual(["ESC-0030"]);
    expect(ids({ query: "bhosale" })).toEqual(["ESC-0031", "ESC-0032"]);
    expect(ids({ query: "free replacement" })).toEqual(["ESC-0029"]); // reason
    expect(ids({ query: "followed up" })).toEqual(["ESC-0030"]); // resolution note
    expect(ids({ query: "no such words" })).toEqual([]);
  });

  it("filters by status, priority, source and supervisor", () => {
    expect(ids({ status: "unresolved" })).toEqual(["ESC-0031", "ESC-0032", "ESC-0033"]);
    expect(ids({ status: "decided" })).toEqual(["ESC-0030", "ESC-0029"]);
    expect(ids({ status: "acknowledged" })).toEqual(["ESC-0032"]);
    expect(ids({ priority: "high-or-urgent" })).toEqual(["ESC-0031", "ESC-0032"]);
    expect(ids({ priority: "low" })).toEqual(["ESC-0030"]);
    expect(ids({ source: "ticket" })).toEqual(["ESC-0032", "ESC-0033", "ESC-0029"]);
    expect(ids({ source: "dispatch" })).toEqual(["ESC-0031"]);
    expect(ids({ source: "assistant-session" })).toEqual(["ESC-0030"]);
    expect(ids({ supervisor: "TM-01" })).toEqual(["ESC-0033"]);
    expect(ids({ supervisor: "TM-02", status: "unresolved", query: "ESC" })).toEqual(["ESC-0031", "ESC-0032"]);
    expect(isEscalationFiltering(NO_ESCALATION_FILTER)).toBe(false);
    expect(isEscalationFiltering({ ...NO_ESCALATION_FILTER, query: "  " })).toBe(false);
    expect(isEscalationFiltering({ ...NO_ESCALATION_FILTER, source: "dispatch" })).toBe(true);
  });

  it("filters and searches session-adjusted rows by their decided status and note", () => {
    const live = describeEscalations(orderEscalationQueue(adjusted(ledgerOf(["ESC-0033", "resolved", "Approved as a one-time exception"]))), records, NOW);
    expect(ids({ status: "unresolved" }, live)).toEqual(["ESC-0031", "ESC-0032"]);
    expect(ids({ status: "decided" }, live)).toEqual(["ESC-0033", "ESC-0030", "ESC-0029"]);
    expect(ids({ query: "one-time exception" }, live)).toEqual(["ESC-0033"]);
  });
});

describe("Scope C: in-tab escalation reassignment, priority changes, and internal notes", () => {
  it("reassigns supervisor while enforcing authority, supervisor role, and finality", () => {
    const denied = recordEscalationReassign(
      escalations,
      [],
      { escalationId: "ESC-0031", supervisorId: "TM-01", note: "" },
      { ...OWNER, actorId: "TM-06" },
    );
    expect(denied.ok).toBe(false);
    const ineligible = recordEscalationReassign(
      escalations,
      [],
      { escalationId: "ESC-0031", supervisorId: "TM-06", note: "" },
      OWNER,
    );
    expect(ineligible.ok).toBe(false);
    const closed = recordEscalationReassign(
      escalations,
      [],
      { escalationId: "ESC-0029", supervisorId: "TM-01", note: "" },
      OWNER,
    );
    expect(closed.ok).toBe(false);

    const ok = recordEscalationReassign(
      escalations,
      [],
      { escalationId: "ESC-0031", supervisorId: "TM-01", note: "Owner taking over" },
      OWNER,
    );
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    const after = applyEscalationDecisions(escalations, ok.ledger);
    const updated = after.find((e) => e.id === "ESC-0031")!;
    expect(updated.supervisorId).toBe("TM-01");
    expect(updated.status).toBe("pending");
    expect(escalationAuthority(updated, "TM-02", members).ok).toBe(false);
    expect(escalationAuthority(updated, "TM-01", members).ok).toBe(true);
  });

  it("updates priority and recomputes summary figures while keeping status unresolved", () => {
    const same = recordEscalationPriority(
      escalations,
      [],
      { escalationId: "ESC-0033", priority: "medium", note: "" },
      OWNER,
    );
    expect(same.ok).toBe(false);
    const closed = recordEscalationPriority(
      escalations,
      [],
      { escalationId: "ESC-0029", priority: "urgent", note: "" },
      OWNER,
    );
    expect(closed.ok).toBe(false);

    const raised = recordEscalationPriority(
      escalations,
      [],
      { escalationId: "ESC-0033", priority: "urgent", note: "Customer escalated again" },
      OWNER,
    );
    expect(raised.ok).toBe(true);
    if (!raised.ok) return;
    const after = applyEscalationDecisions(escalations, raised.ledger);
    expect(after.find((e) => e.id === "ESC-0033")!.priority).toBe("urgent");
    expect(summarizeEscalationQueue(after).urgent).toBe(2);
    expect(isUnresolvedEscalation(after.find((e) => e.id === "ESC-0033")!)).toBe(true);
  });

  it("records internal notes with required non-empty text and authority checks", () => {
    const empty = recordEscalationNote(escalations, [], { escalationId: "ESC-0032", note: "   " }, OWNER);
    expect(empty.ok).toBe(false);
    const unauth = recordEscalationNote(
      escalations,
      [],
      { escalationId: "ESC-0033", note: "Check" },
      { ...OWNER, actorId: "TM-02" },
    );
    expect(unauth.ok).toBe(false);

    const noted = recordEscalationNote(escalations, [], { escalationId: "ESC-0032", note: "  Called supplier  " }, OWNER);
    expect(noted.ok).toBe(true);
    if (!noted.ok) return;
    expect(noted.entry).toMatchObject({ kind: "note", escalationId: "ESC-0032", note: "Called supplier", execution: "simulated" });
    const after = applyEscalationDecisions(escalations, noted.ledger);
    expect(after.find((e) => e.id === "ESC-0032")!.status).toBe("acknowledged");
  });
});
