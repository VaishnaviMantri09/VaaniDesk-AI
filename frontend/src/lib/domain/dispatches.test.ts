import { describe, expect, it } from "vitest";

import { listCustomers } from "@/lib/data/customers";
import { listDispatches } from "@/lib/data/dispatches";
import { listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { listTeamMembers } from "@/lib/data/workspace";
import type { ISODateTime } from "@/lib/domain/common";
import { describeDispatches, type DispatchFilter, filterDispatchRows, isDispatchFiltering, NO_DISPATCH_FILTER } from "@/lib/domain/dispatch-list";
import {
  applyDispatchChanges,
  type Dispatch,
  DISPATCH_TRANSITIONS,
  dispatchActionOptions,
  type DispatchChangeContext,
  type DispatchChangeDraft,
  type DispatchChangeLedger,
  dispatchHistory,
  DISPATCH_STATUSES,
  type DispatchStatus,
  dispatchTiming,
  isAllowedTransition,
  isDeliveredToday,
  isDispatchId,
  isDueToday,
  overdueMinutes,
  recordDispatchChange,
  summarizeDispatches,
  transitionBlock,
  validateDispatchChange,
} from "@/lib/domain/dispatches";
import { toEpochMs } from "@/lib/domain/time";
import { canDeliver } from "@/lib/domain/workspace";

const [{ asOf: NOW }, dispatches, members, customers, products] = await Promise.all([
  getDataSnapshot(),
  listDispatches(),
  listTeamMembers(),
  listCustomers(),
  listProducts(),
]);
const CONTEXT: DispatchChangeContext = { members, effectiveAt: NOW };
const byId = (id: string) => dispatches.find((d) => d.id === id)!;

/** Records each change through the same validated path the UI uses; throws if one is rejected. */
function ledgerOf(...drafts: [string, DispatchStatus, string?][]): DispatchChangeLedger {
  let ledger: DispatchChangeLedger = [];
  for (const [dispatchId, target, reason = ""] of drafts) {
    const result = recordDispatchChange(dispatches, ledger, { dispatchId, target, reason }, CONTEXT);
    if (!result.ok) throw new Error(`${dispatchId} → ${target}: ${JSON.stringify(result.errors)}`);
    ledger = result.ledger;
  }
  return ledger;
}
const adjusted = (ledger: DispatchChangeLedger) => applyDispatchChanges(dispatches, ledger);
const errorsOf = (dispatchId: string, target: DispatchStatus | null, reason = "", context = CONTEXT, from: readonly Dispatch[] = dispatches) => {
  const result = validateDispatchChange(from, { dispatchId, target, reason }, context);
  if (result.ok) throw new Error("expected errors");
  return result.errors;
};

/**
 * The dataset's dispatch integrity constraints (lib/mock/integrity.test.ts), restated independently
 * so every session-adjusted record can be held to them.
 */
function integrityProblems(d: Dispatch): string[] {
  const problems: string[] = [];
  const atOrBefore = (a: ISODateTime, b: ISODateTime) => toEpochMs(a) <= toEpochMs(b);
  if (["scheduled", "packed", "cancelled"].includes(d.status) && (d.dispatchedAt !== null || d.deliveredAt !== null)) problems.push("pre-dispatch times set");
  if (d.status === "in-transit" && (d.dispatchedAt === null || d.deliveredAt !== null)) problems.push("in-transit times");
  if (d.status === "delivered" && d.deliveredAt === null) problems.push("delivered without deliveredAt");
  if ((d.status === "in-transit" || d.status === "delivered") && d.assigneeId === null) problems.push("moving without assignee");
  if (d.assigneeId !== null) {
    const member = members.find((m) => m.id === d.assigneeId);
    if (!member || !canDeliver(member)) problems.push("assignee not delivery");
  }
  if (!atOrBefore(d.createdAt, d.scheduledFor) || !atOrBefore(d.scheduledFor, d.expectedBy) || !atOrBefore(d.createdAt, d.updatedAt)) problems.push("plan order");
  if (d.dispatchedAt && !(atOrBefore(d.createdAt, d.dispatchedAt) && atOrBefore(d.dispatchedAt, d.updatedAt))) problems.push("dispatch order");
  if (d.deliveredAt && !(d.dispatchedAt && atOrBefore(d.dispatchedAt, d.deliveredAt) && atOrBefore(d.deliveredAt, d.updatedAt))) problems.push("delivery order");
  for (const t of [d.createdAt, d.dispatchedAt, d.deliveredAt, d.updatedAt]) if (t && !atOrBefore(t, NOW)) problems.push(`after the sample clock: ${t}`);
  return problems;
}

describe("transition rules", () => {
  it("allows exactly five of the 25 status pairs: forward one stage, or cancel before leaving", () => {
    const allowed = DISPATCH_STATUSES.flatMap((from) => DISPATCH_STATUSES.filter((to) => isAllowedTransition(from, to)).map((to) => `${from}→${to}`));
    expect(allowed).toEqual(["scheduled→packed", "scheduled→cancelled", "packed→in-transit", "packed→cancelled", "in-transit→delivered"]);
    for (const from of DISPATCH_STATUSES) {
      for (const to of DISPATCH_STATUSES) expect(transitionBlock(from, to) === null, `${from}→${to}`).toBe(isAllowedTransition(from, to));
    }
  });

  it("names the rule each blocked pair breaks", () => {
    const block = (from: DispatchStatus, to: DispatchStatus) => transitionBlock(from, to);
    for (const s of DISPATCH_STATUSES) expect(block(s, s), s).toBe("repeat");
    for (const to of ["scheduled", "packed", "in-transit"] as const) {
      expect(block("delivered", to)).toBe("final");
      expect(block("cancelled", to)).toBe("final");
    }
    expect(block("delivered", "cancelled")).toBe("final");
    expect(block("cancelled", "delivered")).toBe("final");
    expect(block("packed", "scheduled")).toBe("backward");
    expect(block("in-transit", "scheduled")).toBe("backward");
    expect(block("in-transit", "packed")).toBe("backward");
    expect(block("scheduled", "in-transit")).toBe("skips-stage");
    expect(block("scheduled", "delivered")).toBe("skips-stage");
    expect(block("packed", "delivered")).toBe("skips-stage");
    expect(block("in-transit", "cancelled")).toBe("already-dispatched");
  });

  it("explains blocked actions in plain words", () => {
    const reasons = Object.fromEntries(
      dispatchActionOptions(byId("DSP-1043"), members).map((o) => [o.target, o.available ? "available" : o.reason]),
    );
    expect(reasons).toEqual({
      packed: "available",
      "in-transit": "Mark it as packed first.",
      delivered: "Pack it and mark it in transit first.",
      cancelled: "available",
    });
    const inTransit = Object.fromEntries(dispatchActionOptions(byId("DSP-1048"), members).map((o) => [o.target, o.available ? "available" : o.reason]));
    expect(inTransit).toEqual({
      packed: "It is already in transit, and a dispatch never moves back to an earlier stage.",
      "in-transit": "It is already in transit.",
      delivered: "available",
      cancelled: "It has already left for delivery. Returns are not part of this sample workflow, so it cannot be cancelled.",
    });
    for (const option of dispatchActionOptions(byId("DSP-1041"), members)) {
      expect(option, option.target).toMatchObject({
        available: false,
        reason: option.target === "delivered" ? "It is already delivered." : "Delivered dispatches are final: no further status change is possible.",
      });
    }
    expect(dispatchActionOptions(byId("DSP-1045"), members).find((o) => o.target === "delivered")).toMatchObject({ reason: "Mark it as in transit first." });
    expect(errorsOf("DSP-1045", "scheduled").target?.message).toBe("A dispatch never moves back to scheduled.");
    expect(errorsOf("DSP-1047", "packed").target?.message).toBe("It is already in transit, and a dispatch never moves back to an earlier stage.");
    expect(errorsOf("DSP-1043", "scheduled").target?.code).toBe("target-repeat");
    expect(errorsOf("DSP-1045", "scheduled").target?.code).toBe("target-backward");
  });

  it("offers every sample dispatch exactly the actions the matrix allows", () => {
    for (const d of dispatches) {
      const available = dispatchActionOptions(d, members).filter((o) => o.available).map((o) => o.target);
      expect(available, d.id).toEqual(DISPATCH_STATUSES.filter((to) => isAllowedTransition(d.status, to)));
    }
  });
});

describe("validating a status change", () => {
  it("previews a valid change without recording it", () => {
    const result = validateDispatchChange(dispatches, { dispatchId: "DSP-1048", target: "delivered", reason: "  Signed by  Hitesh \n Mehta " }, CONTEXT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preview).toMatchObject({ previousStatus: "in-transit", newStatus: "delivered", reason: "Signed by Hitesh Mehta", effectiveAt: NOW });
    expect(result.preview.dispatch).toBe(byId("DSP-1048"));
    expect(result.preview.result).toEqual({ ...byId("DSP-1048"), status: "delivered", deliveredAt: NOW, updatedAt: NOW });
  });

  it("reports an unknown dispatch and a missing choice", () => {
    expect(errorsOf("DSP-9999", "packed").dispatch?.code).toBe("dispatch-not-found");
    expect(errorsOf("not-an-id", null)).toMatchObject({ dispatch: { code: "dispatch-not-found" }, target: { code: "target-missing" } });
    expect(errorsOf("DSP-1043", null).target).toEqual({ code: "target-missing", message: "Choose the new status." });
  });

  it("rejects repeated, terminal, backward, stage-skipping and post-dispatch cancellations", () => {
    expect(errorsOf("DSP-1045", "packed").target?.code).toBe("target-repeat");
    expect(errorsOf("DSP-1041", "cancelled", "Reason").target?.code).toBe("target-final");
    expect(errorsOf("DSP-1038", "packed").target).toEqual({
      code: "target-final",
      message: "Cancelled dispatches are final: no further status change is possible.",
    });
    expect(errorsOf("DSP-1048", "packed").target?.code).toBe("target-backward");
    expect(errorsOf("DSP-1044", "in-transit").target?.code).toBe("target-skips-stage");
    expect(errorsOf("DSP-1049", "cancelled", "Customer refused").target?.code).toBe("target-already-dispatched");
  });

  it("needs a delivery-role assignee to mark a packed dispatch in transit", () => {
    const packed = byId("DSP-1045"); // TM-04, delivery
    expect(validateDispatchChange(dispatches, { dispatchId: packed.id, target: "in-transit", reason: "" }, CONTEXT).ok).toBe(true);
    const unassigned = { ...packed, assigneeId: null };
    expect(errorsOf(packed.id, "in-transit", "", CONTEXT, [unassigned]).target).toEqual({
      code: "assignee-missing",
      message: "Assign a delivery team member before marking it in transit.",
    });
    const warehouse = { ...packed, assigneeId: "TM-03" as const }; // Sunil Jadhav, warehouse
    expect(errorsOf(packed.id, "in-transit", "", CONTEXT, [warehouse]).target).toEqual({
      code: "assignee-not-delivery",
      message: "Sunil Jadhav is not in the delivery team. Only a delivery team member can take a dispatch out.",
    });
    expect(errorsOf(packed.id, "in-transit", "", { ...CONTEXT, members: [] }).target?.code).toBe("assignee-missing");
    // The guard applies only to leaving the warehouse: packing and cancelling need no assignee.
    expect(validateDispatchChange([unassigned], { dispatchId: packed.id, target: "cancelled", reason: "Order withdrawn" }, CONTEXT).ok).toBe(true);
    expect(validateDispatchChange([{ ...byId("DSP-1044"), assigneeId: null }], { dispatchId: "DSP-1044", target: "packed", reason: "" }, CONTEXT).ok).toBe(true);
    // The same rule is reported among the action options.
    expect(dispatchActionOptions(warehouse, members).find((o) => o.target === "in-transit")).toMatchObject({ available: false });
  });

  it("requires a non-empty reason to cancel, after trimming", () => {
    for (const blank of ["", "   ", "\n\t "]) {
      expect(errorsOf("DSP-1043", "cancelled", blank).reason, JSON.stringify(blank)).toEqual({
        code: "reason-missing",
        message: "Enter a reason for cancelling this dispatch.",
      });
    }
    const ok = validateDispatchChange(dispatches, { dispatchId: "DSP-1043", target: "cancelled", reason: "  Customer\ncancelled  " }, CONTEXT);
    expect(ok.ok && ok.preview.reason).toBe("Customer cancelled");
  });

  it("treats a note as optional on other changes, and limits any note or reason to 200 characters", () => {
    const blank = validateDispatchChange(dispatches, { dispatchId: "DSP-1043", target: "packed", reason: "   " }, CONTEXT);
    expect(blank.ok && blank.preview.reason).toBeNull();
    expect(validateDispatchChange(dispatches, { dispatchId: "DSP-1043", target: "packed", reason: "x".repeat(200) }, CONTEXT).ok).toBe(true);
    expect(errorsOf("DSP-1043", "packed", "x".repeat(201)).reason).toEqual({
      code: "reason-too-long",
      message: "Shorten it to 200 characters or fewer (it has 201).",
    });
    expect(errorsOf("DSP-1043", "cancelled", "y".repeat(250)).reason?.code).toBe("reason-too-long");
    // Length is measured after collapsing whitespace.
    expect(validateDispatchChange(dispatches, { dispatchId: "DSP-1043", target: "packed", reason: `${"x".repeat(199)}      ` }, CONTEXT).ok).toBe(true);
  });

  it("reports every problem at once", () => {
    expect(Object.keys(errorsOf("DSP-1049", "cancelled", "")).sort()).toEqual(["reason", "target"]);
  });

  it("never records a change before the record's own latest time", () => {
    // DSP-1049 was last updated at 09:45; a change stamped 09:00 would break the timestamp order.
    expect(errorsOf("DSP-1049", "delivered", "", { ...CONTEXT, effectiveAt: "2026-12-01T09:00:00+05:30" }).dispatch?.code).toBe("time-before-record");
    expect(validateDispatchChange(dispatches, { dispatchId: "DSP-1049", target: "delivered", reason: "" }, { ...CONTEXT, effectiveAt: "2026-12-01T09:45:00+05:30" }).ok).toBe(true);
  });
});

describe("the session ledger", () => {
  it("stamps each change with the sample time and sets only the fields the new status implies", () => {
    const ledger = ledgerOf(["DSP-1044", "packed"], ["DSP-1044", "in-transit", "MH-12 AB 1234"], ["DSP-1044", "delivered"], ["DSP-1043", "cancelled", "Customer cancelled"]);
    const original = byId("DSP-1044");
    const steps = [ledgerOf(["DSP-1044", "packed"]), ledgerOf(["DSP-1044", "packed"], ["DSP-1044", "in-transit"]), ledger].map(
      (l) => adjusted(l).find((d) => d.id === "DSP-1044")!,
    );
    expect(steps[0]).toEqual({ ...original, status: "packed", updatedAt: NOW });
    expect(steps[1]).toEqual({ ...original, status: "in-transit", dispatchedAt: NOW, updatedAt: NOW });
    expect(steps[2]).toEqual({ ...original, status: "delivered", dispatchedAt: NOW, deliveredAt: NOW, updatedAt: NOW });
    expect(adjusted(ledger).find((d) => d.id === "DSP-1043")).toEqual({ ...byId("DSP-1043"), status: "cancelled", updatedAt: NOW });
    expect(ledger.map((e) => [e.sequence, e.dispatchId, e.previousStatus, e.newStatus, e.reason, e.effectiveAt, e.execution])).toEqual([
      [1, "DSP-1044", "scheduled", "packed", null, NOW, "simulated"],
      [2, "DSP-1044", "packed", "in-transit", "MH-12 AB 1234", NOW, "simulated"],
      [3, "DSP-1044", "in-transit", "delivered", null, NOW, "simulated"],
      [4, "DSP-1043", "scheduled", "cancelled", "Customer cancelled", NOW, "simulated"],
    ]);
  });

  it("appends without changing, reordering or removing earlier entries", () => {
    const first = ledgerOf(["DSP-1045", "in-transit"]);
    const result = recordDispatchChange(dispatches, first, { dispatchId: "DSP-1045", target: "delivered", reason: "" }, CONTEXT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ledger).toHaveLength(2);
    expect(result.ledger[0]).toBe(first[0]);
    expect(first).toHaveLength(1); // the input ledger is untouched
    expect(result.change).toBe(result.ledger[1]);
  });

  it("re-validates at confirmation: the same change confirmed twice is rejected and not appended", () => {
    const once = ledgerOf(["DSP-1043", "packed"]);
    const twice = recordDispatchChange(dispatches, once, { dispatchId: "DSP-1043", target: "packed", reason: "" }, CONTEXT);
    expect(twice).toEqual({ ok: false, errors: { target: { code: "target-repeat", message: "It is already packed." } } });
    // A choice made against the sample status is checked against the session status.
    const stale = recordDispatchChange(dispatches, once, { dispatchId: "DSP-1043", target: "cancelled", reason: "" }, CONTEXT);
    expect(stale.ok).toBe(false);
  });

  it("rejects every change to a dispatch the session made final, leaving the ledger as it was", () => {
    const ledger = ledgerOf(["DSP-1048", "delivered"]);
    for (const target of DISPATCH_STATUSES) {
      const result = recordDispatchChange(dispatches, ledger, { dispatchId: "DSP-1048", target, reason: "Any reason" }, CONTEXT);
      expect(result.ok, target).toBe(false);
    }
    const cancelled = ledgerOf(["DSP-1046", "cancelled", "Site closed"]);
    expect(recordDispatchChange(dispatches, cancelled, { dispatchId: "DSP-1046", target: "in-transit", reason: "" }, CONTEXT)).toMatchObject({
      ok: false,
      errors: { target: { code: "target-final" } },
    });
  });

  it("applies purely: never changes the sample records, and unchanged records keep their identity", () => {
    const snapshot = structuredClone(dispatches);
    const ledger = ledgerOf(["DSP-1043", "packed"], ["DSP-1048", "delivered"]);
    const result = adjusted(ledger);
    expect(dispatches).toEqual(snapshot);
    expect(result).not.toBe(dispatches);
    expect(result.map((d) => d.id)).toEqual(dispatches.map((d) => d.id)); // order kept
    for (const [i, d] of result.entries()) expect(d === dispatches[i], d.id).toBe(!["DSP-1043", "DSP-1048"].includes(d.id));
    expect(adjusted([])).toEqual(dispatches);
  });

  it("skips entries for dispatches the caller did not pass, so a page can apply the ledger to one record", () => {
    const ledger = ledgerOf(["DSP-1043", "packed"], ["DSP-1048", "delivered"]);
    expect(applyDispatchChanges([byId("DSP-1048")], ledger)).toEqual([{ ...byId("DSP-1048"), status: "delivered", deliveredAt: NOW, updatedAt: NOW }]);
    expect(applyDispatchChanges([], ledger)).toEqual([]);
  });

  it("throws on a ledger the recording rules could never produce", () => {
    const [entry] = ledgerOf(["DSP-1043", "packed"]);
    expect(() => applyDispatchChanges(dispatches, [{ ...entry, previousStatus: "packed" }])).toThrow(RangeError);
    expect(() => applyDispatchChanges(dispatches, [{ ...entry, newStatus: "delivered" }])).toThrow(/cannot apply to DSP-1043/);
    expect(() => applyDispatchChanges(dispatches, [entry, { ...entry, sequence: 2 }])).toThrow(RangeError); // replayed
    expect(() => applyDispatchChanges(dispatches, [{ ...entry, effectiveAt: "2026-11-01T00:00:00+05:30" }])).toThrow(RangeError);
  });

  it("lists one dispatch's history newest first", () => {
    const ledger = ledgerOf(["DSP-1044", "packed"], ["DSP-1043", "packed"], ["DSP-1044", "in-transit"], ["DSP-1044", "delivered"]);
    expect(dispatchHistory(ledger, "DSP-1044").map((e) => e.sequence)).toEqual([4, 3, 1]);
    expect(dispatchHistory(ledger, "DSP-1049")).toEqual([]);
    expect(ledger.map((e) => e.sequence)).toEqual([1, 2, 3, 4]); // not reordered in place
  });
});

describe("timing and summary effects", () => {
  const summary = (ledger: DispatchChangeLedger = []) => summarizeDispatches(adjusted(ledger), NOW);

  it("derives due-today, delivered-today and minutes overdue from the sample clock", () => {
    expect(dispatches.filter((d) => isDueToday(d, NOW)).map((d) => d.id)).toEqual(["DSP-1045", "DSP-1047", "DSP-1048", "DSP-1049"]);
    expect(dispatches.filter((d) => isDeliveredToday(d, NOW)).map((d) => d.id)).toEqual(["DSP-1041", "DSP-1042"]);
    expect(Object.fromEntries(dispatches.map((d) => [d.id, overdueMinutes(d, NOW)]).filter(([, m]) => m !== null))).toEqual({
      "DSP-1043": 17 * 60 + 30,
      "DSP-1047": 90,
    });
    expect(dispatchTiming(byId("DSP-1047"), NOW)).toEqual({ active: true, delayed: true, dueToday: true, deliveredToday: false, overdueMinutes: 90 });
  });

  it("delivering DSP-1048: due today 4 → 3, delivered today 2 → 3, in transit 3 → 2", () => {
    expect(summary(ledgerOf(["DSP-1048", "delivered"]))).toEqual({
      ...summary(),
      active: 6,
      dueToday: 3,
      deliveredToday: 3,
      activeByStatus: { scheduled: 2, packed: 2, "in-transit": 2 },
    });
  });

  it("delivering DSP-1047: delayed 2 → 1", () => {
    expect(summary(ledgerOf(["DSP-1047", "delivered"]))).toMatchObject({ active: 6, delayed: 1, dueToday: 3, deliveredToday: 3 });
  });

  it("cancelling DSP-1043: delayed 2 → 1, active 7 → 6", () => {
    expect(summary(ledgerOf(["DSP-1043", "cancelled", "Customer cancelled"]))).toEqual({
      ...summary(),
      active: 6,
      delayed: 1,
      activeByStatus: { scheduled: 1, packed: 2, "in-transit": 3 },
    });
  });

  it("packing DSP-1043 leaves it delayed: a stage change is not a delivery", () => {
    expect(summary(ledgerOf(["DSP-1043", "packed"]))).toMatchObject({ delayed: 2, activeByStatus: { scheduled: 1, packed: 3, "in-transit": 3 } });
  });
});

describe("seeded random status-change sequences (deterministic)", () => {
  it("keep every record valid, every entry consistent and the ledger append-only", () => {
    let seed = 20261206;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; // exact 32-bit LCG, so failures reproduce
      return Math.floor((seed / 2 ** 32) * n);
    };
    const reasons = ["", "   ", "Customer cancelled", "MH-12 AB 1234", "x".repeat(201)];
    const snapshot = structuredClone(dispatches);
    let recorded = 0;
    let rejected = 0;
    const seen = new Set<string>();
    for (let run = 0; run < 300; run++) {
      let ledger: DispatchChangeLedger = [];
      for (let step = random(16); step >= 0; step--) {
        // Mostly a step the lifecycle allows from the dispatch's session status (so sequences run
        // through to delivered or cancelled); otherwise any target, unknown IDs and bad reasons.
        const movable = adjusted(ledger).filter((d) => DISPATCH_TRANSITIONS[d.status].length > 0);
        const valid = movable.length > 0 && random(4) > 0;
        const dispatch = valid ? movable[random(movable.length)] : dispatches[random(dispatches.length)];
        const allowed = DISPATCH_TRANSITIONS[dispatch.status];
        const target = valid ? allowed[random(allowed.length)] : random(12) === 0 ? null : DISPATCH_STATUSES[random(DISPATCH_STATUSES.length)];
        const draft: DispatchChangeDraft = {
          dispatchId: !valid && random(10) === 0 ? "DSP-9999" : dispatch.id,
          target,
          reason: valid ? (target === "cancelled" ? "Customer cancelled" : reasons[random(4)]) : reasons[random(reasons.length)],
        };
        const before = ledger;
        const expected = validateDispatchChange(adjusted(ledger), draft, CONTEXT).ok;
        const result = recordDispatchChange(dispatches, ledger, draft, CONTEXT);
        expect(result.ok, `run ${run}: ${JSON.stringify(draft)}`).toBe(expected);
        if (result.ok) {
          expect(result.ledger.slice(0, -1)).toEqual(before);
          ledger = result.ledger;
          recorded++;
        } else {
          rejected++;
        }
      }
      const current = adjusted(ledger);
      for (const d of current) expect(integrityProblems(d), `run ${run} ${d.id}`).toEqual([]);
      expect(ledger.map((e) => e.sequence)).toEqual(ledger.map((_, i) => i + 1));
      // Each entry starts where the previous change to that dispatch ended, by an allowed step, at the sample time.
      const status = new Map(dispatches.map((d) => [d.id, d.status]));
      for (const e of ledger) {
        seen.add(`${e.previousStatus}→${e.newStatus}`);
        expect(e.previousStatus).toBe(status.get(e.dispatchId));
        expect(isAllowedTransition(e.previousStatus, e.newStatus)).toBe(true);
        expect([e.effectiveAt, e.execution]).toEqual([NOW, "simulated"]);
        if (e.newStatus === "cancelled") expect(e.reason?.length).toBeGreaterThan(0);
        status.set(e.dispatchId, e.newStatus);
      }
      const s = summarizeDispatches(current, NOW);
      expect(s.activeByStatus.scheduled + s.activeByStatus.packed + s.activeByStatus["in-transit"]).toBe(s.active);
      expect(s.delayed).toBeLessThanOrEqual(s.active);
    }
    expect(dispatches).toEqual(snapshot);
    expect(recorded).toBeGreaterThan(1000); // the runs really exercised valid changes…
    expect(rejected).toBeGreaterThan(500); // …and invalid ones
    // Sequences reached both final statuses through every forward step.
    expect(seen).toEqual(new Set(["scheduled→packed", "scheduled→cancelled", "packed→in-transit", "packed→cancelled", "in-transit→delivered"]));
  });
});

describe("dispatch list: rows, search and filters", () => {
  const records = { customers, products, members };
  const rows = describeDispatches(dispatches, records, NOW);
  const ids = (filter: Partial<DispatchFilter>, from = rows) => filterDispatchRows(from, { ...NO_DISPATCH_FILTER, ...filter }).map((r) => r.dispatch.id);

  it("resolves each dispatch's customer, products and delivery staff, in sample order", () => {
    expect(rows.map((r) => r.dispatch.id)).toEqual(dispatches.map((d) => d.id));
    const row = rows.find((r) => r.dispatch.id === "DSP-1043")!;
    expect(row.customer).toBe("Bhosale Electrical Works");
    expect(row.assignee).toBe("Ganesh Pawar");
    expect(row.lines).toEqual([
      { productId: "PRD-001", name: "Copper wire 1.5 sq mm FR, 90 m coil", sku: "WC-CU15-90", quantity: 30, unit: "coil" },
      { productId: "PRD-002", name: "Copper wire 2.5 sq mm FR, 90 m coil", sku: "WC-CU25-90", quantity: 20, unit: "coil" },
    ]);
    expect(row.timing).toMatchObject({ delayed: true, overdueMinutes: 1050 });
    expect(rows.find((r) => r.dispatch.id === "DSP-1038")!.assignee).toBeNull();
  });

  it("degrades missing customers, products and staff to labelled placeholders", () => {
    const [row] = describeDispatches([byId("DSP-1043")], { customers: [], products: [], members: [] }, NOW);
    expect(row.customer).toBe("Unknown customer (CUS-002)");
    expect(row.assignee).toBe("Unknown team member (TM-04)");
    expect(row.lines[0]).toEqual({ productId: "PRD-001", name: "Unknown product (PRD-001)", sku: null, quantity: 30, unit: null });
    expect(filterDispatchRows([row], { ...NO_DISPATCH_FILTER, query: "unknown customer" })).toHaveLength(1);
  });

  it("searches dispatch ID, order reference, customer, city, product names and SKUs, case-insensitively", () => {
    expect(ids({ query: "bhosale" })).toEqual(["DSP-1039", "DSP-1043"]);
    expect(ids({ query: "dsp-1047" })).toEqual(["DSP-1047"]);
    expect(ids({ query: "SO-0419" })).toEqual(["DSP-1043"]);
    expect(ids({ query: "Copper" })).toEqual(["DSP-1043"]);
    expect(ids({ query: "WC-CU15" })).toEqual(["DSP-1043"]);
    expect(ids({ query: "kolhapur" })).toEqual(["DSP-1046"]);
    expect(ids({ query: "LED bulb" })).toEqual(["DSP-1036", "DSP-1046", "DSP-1048"]);
    expect(ids({ query: "  bhosale   copper " })).toEqual(["DSP-1043"]); // every term must match
    expect(ids({ query: "zzz" })).toEqual([]);
  });

  it("filters by status, including all active stages at once", () => {
    expect(ids({ status: "active" })).toEqual(["DSP-1043", "DSP-1044", "DSP-1045", "DSP-1046", "DSP-1047", "DSP-1048", "DSP-1049"]);
    expect(ids({ status: "scheduled" })).toEqual(["DSP-1043", "DSP-1044"]);
    expect(ids({ status: "in-transit" })).toEqual(["DSP-1047", "DSP-1048", "DSP-1049"]);
    expect(ids({ status: "cancelled" })).toEqual(["DSP-1038"]);
    expect(ids({ status: "delivered" })).toHaveLength(6);
  });

  it("filters by timing with the same rules as the summary", () => {
    expect(ids({ timing: "delayed" })).toEqual(["DSP-1043", "DSP-1047"]);
    expect(ids({ timing: "due-today" })).toEqual(["DSP-1045", "DSP-1047", "DSP-1048", "DSP-1049"]);
    expect(ids({ timing: "delivered-today" })).toEqual(["DSP-1041", "DSP-1042"]);
    const s = summarizeDispatches(dispatches, NOW);
    expect([ids({ timing: "delayed" }).length, ids({ timing: "due-today" }).length, ids({ timing: "delivered-today" }).length]).toEqual([s.delayed, s.dueToday, s.deliveredToday]);
  });

  it("combines search, status and timing", () => {
    expect(ids({ query: "pune", status: "active", timing: "due-today" })).toEqual(["DSP-1045", "DSP-1049"]);
    expect(ids({ query: "pune", status: "delivered", timing: "delayed" })).toEqual([]);
    expect(isDispatchFiltering(NO_DISPATCH_FILTER)).toBe(false);
    expect(isDispatchFiltering({ ...NO_DISPATCH_FILTER, query: "   " })).toBe(false);
    expect(isDispatchFiltering({ ...NO_DISPATCH_FILTER, timing: "delayed" })).toBe(true);
  });

  it("filters session-adjusted rows by their adjusted status and timing", () => {
    const changed = describeDispatches(adjusted(ledgerOf(["DSP-1048", "delivered"], ["DSP-1043", "cancelled", "Customer cancelled"])), records, NOW);
    expect(ids({ timing: "delivered-today" }, changed)).toEqual(["DSP-1041", "DSP-1042", "DSP-1048"]);
    expect(ids({ timing: "delayed" }, changed)).toEqual(["DSP-1047"]);
    expect(ids({ status: "cancelled" }, changed)).toEqual(["DSP-1038", "DSP-1043"]);
  });
});

describe("dispatch IDs", () => {
  it("recognises the DSP- shape only", () => {
    expect(dispatches.every((d) => isDispatchId(d.id))).toBe(true);
    for (const bad of ["", "DSP-", "dsp-1043", "PRD-001", "DSP-10 43", "DSP-1043/x"]) expect(isDispatchId(bad), bad).toBe(false);
  });
});
