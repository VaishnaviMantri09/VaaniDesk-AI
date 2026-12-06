import { describe, expect, it } from "vitest";

import { listSessions } from "@/lib/data/assistant";
import { listCustomers } from "@/lib/data/customers";
import { getDashboardSummary } from "@/lib/data/dashboard";
import { listDispatches } from "@/lib/data/dispatches";
import { listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { listEscalations } from "@/lib/data/supervisor";
import { listTickets } from "@/lib/data/tickets";
import { listTeamMembers } from "@/lib/data/workspace";
import { summarizeSessions } from "@/lib/domain/assistant";
import {
  ACTIVITY_PER_SOURCE,
  type DashboardRecords,
  type DashboardSummary,
  recentActivity,
  summarizeDashboard,
  withDispatches,
  withEscalations,
  withInventory,
  withTickets,
} from "@/lib/domain/dashboard";
import {
  applyDispatchChanges,
  type Dispatch,
  type DispatchChangeLedger,
  DISPATCH_TRANSITIONS,
  recordDispatchChange,
  summarizeDispatches,
} from "@/lib/domain/dispatches";
import {
  applyStockAdjustments,
  type Product,
  recordStockAdjustment,
  type StockAdjustmentDraft,
  type StockAdjustmentLedger,
  summarizeInventory,
} from "@/lib/domain/inventory";
import {
  applyEscalationDecisions,
  type Escalation,
  type EscalationDecisionLedger,
  type EscalationStatus,
  ESCALATION_TRANSITIONS,
  isUnresolvedEscalation,
  recordEscalationDecision,
  summarizeEscalations,
} from "@/lib/domain/supervisor";
import {
  applyTicketUpdates,
  recordTicketAssignment,
  recordTicketStatusChange,
  summarizeTickets,
  type Ticket,
  TICKET_TRANSITIONS,
  type TicketUpdateLedger,
  withEscalationDecisions,
} from "@/lib/domain/tickets";
import { canHandleTickets } from "@/lib/domain/workspace";

const NOW = "2026-12-01T11:30:00+05:30";

describe("summarizeDashboard on hand-built fixtures", () => {
  const product = (id: string, sku: string, availableQty: number, reorderLevel: number): Product => ({
    id: id as Product["id"],
    sku,
    name: `Product ${id}`,
    category: "lighting",
    unit: "pcs",
    availableQty,
    reorderLevel,
    updatedAt: NOW,
  });
  const dispatch = (id: string, status: Dispatch["status"], expectedBy: string): Dispatch => ({
    id: id as Dispatch["id"],
    orderRef: `SO-${id}`,
    customerId: "CUS-T",
    destination: { city: "Pune", state: "Maharashtra" },
    items: [],
    status,
    assigneeId: null,
    createdAt: "2026-11-29T09:00:00+05:30",
    scheduledFor: "2026-11-29T10:00:00+05:30",
    expectedBy,
    dispatchedAt: status === "scheduled" ? null : "2026-11-29T10:00:00+05:30",
    deliveredAt: status === "delivered" ? "2026-11-29T12:00:00+05:30" : null,
    updatedAt: "2026-11-29T12:00:00+05:30",
  });
  const escalation = (
    id: string,
    priority: Escalation["priority"],
    status: Escalation["status"],
    createdAt: string,
  ): Escalation => ({
    id: id as Escalation["id"],
    source: { kind: "ticket", id: "TKT-T" },
    raisedBy: { kind: "assistant" },
    reason: `Reason ${id}`,
    priority,
    supervisorId: "TM-T",
    status,
    createdAt,
    updatedAt: createdAt,
    closedAt: null,
    resolutionNote: null,
  });
  const ticket = (id: string, priority: Ticket["priority"], status: Ticket["status"], createdAt: string): Ticket => ({
    id: id as Ticket["id"],
    customerId: "CUS-T",
    subject: `Subject ${id}`,
    summary: "",
    category: "general",
    priority,
    status,
    channel: "phone",
    language: "en-IN",
    assigneeId: null,
    related: [],
    createdAt,
    updatedAt: createdAt,
    resolvedAt: null,
  });

  const records: DashboardRecords = {
    products: [
      product("PRD-A", "B-2", 0, 10),
      product("PRD-B", "A-1", 0, 10),
      product("PRD-C", "C-3", 5, 10),
      product("PRD-D", "D-4", 9, 10),
      product("PRD-E", "E-5", 2, 10),
      product("PRD-F", "F-6", 50, 10),
    ],
    dispatches: [
      dispatch("DSP-1", "in-transit", "2026-12-01T09:00:00+05:30"),
      dispatch("DSP-2", "scheduled", "2026-11-30T18:00:00+05:30"),
      dispatch("DSP-3", "delivered", "2026-11-29T13:00:00+05:30"),
      dispatch("DSP-4", "packed", "2026-12-01T17:00:00+05:30"),
    ],
    tickets: [
      ticket("TKT-1", "urgent", "open", "2026-12-01T10:00:00+05:30"),
      ticket("TKT-2", "urgent", "resolved", "2026-12-01T08:00:00+05:30"),
      ticket("TKT-3", "high", "open", "2026-12-01T07:00:00+05:30"),
    ],
    escalations: [
      escalation("ESC-1", "high", "pending", "2026-12-01T10:00:00+05:30"),
      escalation("ESC-2", "urgent", "acknowledged", "2026-12-01T11:00:00+05:30"),
      escalation("ESC-3", "urgent", "resolved", "2026-12-01T09:00:00+05:30"),
      escalation("ESC-4", "medium", "pending", "2026-12-01T08:00:00+05:30"),
    ],
    sessions: [],
    customers: [], // related records unavailable: context must degrade, not fail
  };

  const summary = summarizeDashboard(records, NOW);

  it("orders inventory alerts: out of stock first, then lowest share of reorder level", () => {
    expect(summary.inventory.alerts.map((a) => a.productId)).toEqual(["PRD-B", "PRD-A", "PRD-E", "PRD-C", "PRD-D"]);
    expect(summary.inventory).toMatchObject({ totalProducts: 6, lowStock: 3, outOfStock: 2 });
  });

  it("ranks attention items by kind, then by priority and age", () => {
    expect(summary.attention.map((a) => [a.reason, a.ref.id, a.priority, a.status])).toEqual([
      ["escalation", "ESC-2", "urgent", "acknowledged"], // all unresolved escalations, urgent first
      ["escalation", "ESC-1", "high", "pending"],
      ["escalation", "ESC-4", "medium", "pending"], // resolved ESC-3 excluded
      ["out-of-stock", "PRD-B", "high", "out-of-stock"], // SKU A-1 before B-2
      ["out-of-stock", "PRD-A", "high", "out-of-stock"],
      ["delayed-dispatch", "DSP-2", "high", "scheduled"], // most overdue first
      ["delayed-dispatch", "DSP-1", "high", "in-transit"],
      ["priority-ticket", "TKT-1", "urgent", "open"], // open high-or-urgent tickets, urgent first
      ["priority-ticket", "TKT-3", "high", "open"], // resolved TKT-2 excluded
    ]);
  });

  it("reports how overdue each delayed dispatch is, in whole minutes", () => {
    expect(summary.attention.filter((a) => a.reason === "delayed-dispatch").map((a) => a.overdueMinutes)).toEqual([
      17 * 60 + 30, // due 30 Nov 18:00, now 1 Dec 11:30
      150, // due 09:00, now 11:30
    ]);
    expect(summary.attention.filter((a) => a.reason !== "delayed-dispatch").every((a) => a.overdueMinutes === null)).toBe(true);
  });

  it("degrades context when related records are unavailable instead of failing", () => {
    const context = Object.fromEntries(summary.attention.map((a) => [a.ref.id, a.context]));
    expect(context["DSP-1"]).toBeNull(); // customer unknown
    expect(context["TKT-1"]).toBeNull();
    expect(context["ESC-1"]).toBe("TKT-T"); // source known only by its ID
    expect(context["PRD-A"]).toBe("SKU B-2 · reorder level 10 pcs"); // product context needs nothing else
  });

  it("returns empty, zeroed figures for an empty dataset", () => {
    const empty = summarizeDashboard(
      { products: [], dispatches: [], tickets: [], escalations: [], sessions: [], customers: [] },
      NOW,
    );
    expect(empty.attention).toEqual([]);
    expect(empty.inventory).toEqual({ totalProducts: 0, inStock: 0, lowStock: 0, outOfStock: 0, alerts: [] });
    expect(empty.dispatches.activeByStatus).toEqual({ scheduled: 0, packed: 0, "in-transit": 0 });
    expect(empty.assistant.languagesToday).toEqual([]);
  });

  it("reports the snapshot time it was computed for", () => {
    expect(summary.asOf).toBe(NOW);
  });

  it("reports each record's latest movement as activity, newest first", () => {
    const at = (item: { kind: string; ref: { id: string }; at: string; label: string; context: string | null }) => [item.kind, item.ref.id, item.at, item.label, item.context];
    // DSP-1 left 29 Nov 10:00; DSP-3 delivered 29 Nov 12:00 (its departure is not repeated); scheduled and packed have no movement.
    expect(summary.activity.dispatches.map(at)).toEqual([
      ["dispatch-delivered", "DSP-3", "2026-11-29T12:00:00+05:30", "SO-DSP-3 delivered in Pune", null],
      ["dispatch-on-the-way", "DSP-1", "2026-11-29T10:00:00+05:30", "SO-DSP-1 left for Pune", null],
    ]);
    // TKT-2 is resolved but has no resolvedAt, so only its opening is known.
    expect(summary.activity.tickets.map((a) => [a.kind, a.ref.id])).toEqual([
      ["ticket-opened", "TKT-1"],
      ["ticket-opened", "TKT-2"],
      ["ticket-opened", "TKT-3"],
    ]);
    expect(summary.activity.escalations.map((a) => [a.kind, a.ref.id, a.label, a.context])).toEqual([
      ["escalation-raised", "ESC-2", "Reason ESC-2", "TKT-T"],
      ["escalation-raised", "ESC-1", "Reason ESC-1", "TKT-T"],
      ["escalation-raised", "ESC-3", "Reason ESC-3", "TKT-T"],
      ["escalation-raised", "ESC-4", "Reason ESC-4", "TKT-T"],
    ]);
    expect(recentActivity(summary, 3).map((a) => a.ref.id)).toEqual(["ESC-2", "ESC-1", "TKT-1"]); // ESC-1 and TKT-1 tie at 10:00: by ID
  });

  it("reports closed escalations and resolved tickets by when they closed, and never events after the snapshot", () => {
    const later = "2026-12-01T12:00:00+05:30";
    const closed = summarizeDashboard(
      {
        ...records,
        tickets: [{ ...ticket("TKT-9", "low", "closed", "2026-11-30T09:00:00+05:30"), resolvedAt: "2026-11-30T15:00:00+05:30" }, ticket("TKT-8", "low", "open", later)],
        escalations: [
          { ...escalation("ESC-8", "low", "dismissed", "2026-11-30T09:00:00+05:30"), closedAt: "2026-11-30T10:00:00+05:30" },
          { ...escalation("ESC-9", "low", "resolved", "2026-11-30T09:00:00+05:30"), closedAt: later },
        ],
      },
      NOW,
    );
    expect(closed.activity.tickets.map((a) => [a.kind, a.ref.id, a.at])).toEqual([["ticket-resolved", "TKT-9", "2026-11-30T15:00:00+05:30"]]);
    expect(closed.activity.escalations.map((a) => [a.kind, a.ref.id])).toEqual([["escalation-dismissed", "ESC-8"]]);
  });

  it(`keeps at most ${ACTIVITY_PER_SOURCE} events per source`, () => {
    const many = Array.from({ length: 8 }, (_, i) => ticket(`TKT-${i}`, "low", "open", `2026-11-2${i}T09:00:00+05:30`));
    const s = summarizeDashboard({ ...records, tickets: many }, NOW);
    expect(s.activity.tickets.map((a) => a.ref.id)).toEqual(["TKT-7", "TKT-6", "TKT-5", "TKT-4", "TKT-3"]);
  });
});

describe("dashboard for the sample dataset", () => {
  // Expected values were calculated by hand from the dataset design (see the comments at the top
  // of each lib/mock file); they are deliberately literals, not recomputed with the code under test.
  it("matches the independently calculated figures", async () => {
    const summary = await getDashboardSummary();

    expect(summary.asOf).toBe("2026-12-01T11:30:00+05:30");
    expect(summary.inventory).toMatchObject({ totalProducts: 24, inStock: 18, lowStock: 4, outOfStock: 2 });
    expect(summary.inventory.alerts.map((a) => a.productId)).toEqual([
      "PRD-010", // out of stock, SKU SG-MCB-32D
      "PRD-001", // out of stock, SKU WC-CU15-90
      "PRD-014", // 12 / 25 = 0.48
      "PRD-006", // 120 / 150 = 0.8
      "PRD-003", // 18 / 20 = 0.9
      "PRD-011", // 35 / 35 = 1.0 (at the reorder level)
    ]);
    expect(summary.inventory.alerts[1]).toEqual({
      productId: "PRD-001",
      sku: "WC-CU15-90",
      name: "Copper wire 1.5 sq mm FR, 90 m coil",
      unit: "coil",
      availableQty: 0,
      reorderLevel: 40,
      status: "out-of-stock",
    });
    expect(summary.dispatches).toEqual({
      total: 14,
      active: 7,
      delayed: 2,
      dueToday: 4,
      deliveredToday: 2,
      activeByStatus: { scheduled: 2, packed: 2, "in-transit": 3 }, // DSP-1043/1044, 1045/1046, 1047/1048/1049
    });
    expect(summary.tickets).toEqual({ total: 12, open: 8, highPriority: 3, unassigned: 2 });
    expect(summary.escalations).toEqual({ total: 5, unresolved: 3, highPriority: 2 });
    expect(summary.assistant).toEqual({
      totalSessions: 6,
      languages: 3,
      escalated: 1,
      sessionsToday: 4,
      escalatedToday: 1,
      languagesToday: [
        { language: "mr-IN", sessions: 2 },
        { language: "en-IN", sessions: 1 },
        { language: "hi-IN", sessions: 1 },
      ],
    });
    expect(summary.attention).toEqual([
      {
        reason: "escalation",
        ref: { kind: "escalation", id: "ESC-0031" },
        label: "Order delayed: 1.5 sq mm copper wire is out of stock and the contractor's site work is waiting.",
        priority: "urgent",
        status: "pending",
        context: "DSP-1043 · Bhosale Electrical Works, Pune",
        overdueMinutes: null,
      },
      {
        reason: "escalation",
        ref: { kind: "escalation", id: "ESC-0032" },
        label: "Urgent complaint from a contractor about a missed delivery.",
        priority: "high",
        status: "acknowledged",
        context: "TKT-2041 · Bhosale Electrical Works, Pune",
        overdueMinutes: null,
      },
      {
        reason: "escalation",
        ref: { kind: "escalation", id: "ESC-0033" },
        label: "Return requested outside the 7-day window needs the owner's approval.",
        priority: "medium",
        status: "pending",
        context: "TKT-2047 · Godavari Power Solutions, Nashik",
        overdueMinutes: null,
      },
      {
        reason: "out-of-stock",
        ref: { kind: "product", id: "PRD-010" },
        label: "MCB 32 A, double pole",
        priority: "high",
        status: "out-of-stock",
        context: "SKU SG-MCB-32D · reorder level 60 pcs",
        overdueMinutes: null,
      },
      {
        reason: "out-of-stock",
        ref: { kind: "product", id: "PRD-001" },
        label: "Copper wire 1.5 sq mm FR, 90 m coil",
        priority: "high",
        status: "out-of-stock",
        context: "SKU WC-CU15-90 · reorder level 40 coil",
        overdueMinutes: null,
      },
      {
        reason: "delayed-dispatch",
        ref: { kind: "dispatch", id: "DSP-1043" },
        label: "SO-0419 to Pune",
        priority: "high",
        status: "scheduled",
        context: "Bhosale Electrical Works, Pune",
        overdueMinutes: 17 * 60 + 30, // due 30 Nov 18:00
      },
      {
        reason: "delayed-dispatch",
        ref: { kind: "dispatch", id: "DSP-1047" },
        label: "SO-0420 to Pimpri-Chinchwad",
        priority: "high",
        status: "in-transit",
        context: "Sai Hardware Mart, Pimpri-Chinchwad",
        overdueMinutes: 90, // due 1 Dec 10:00
      },
      {
        reason: "priority-ticket",
        ref: { kind: "ticket", id: "TKT-2041" },
        label: "Copper wire order not delivered",
        priority: "urgent",
        status: "open",
        context: "Bhosale Electrical Works, Pune",
        overdueMinutes: null,
      },
      {
        reason: "priority-ticket",
        ref: { kind: "ticket", id: "TKT-2043" }, // high, opened 30 Nov 18:20
        label: "LED panel lights flickering",
        priority: "high",
        status: "open",
        context: "Mehta Lighting House, Mumbai",
        overdueMinutes: null,
      },
      {
        reason: "priority-ticket",
        ref: { kind: "ticket", id: "TKT-2042" }, // high, opened 1 Dec 10:25
        label: "Delivery running late",
        priority: "high",
        status: "in-progress",
        context: "Sai Hardware Mart, Pimpri-Chinchwad",
        overdueMinutes: null,
      },
    ]);
  });

  it("agrees with the summaries the module pages compute from the same records", async () => {
    const [summary, { asOf }, products, dispatches, tickets, escalations, sessions] = await Promise.all([
      getDashboardSummary(),
      getDataSnapshot(),
      listProducts(),
      listDispatches(),
      listTickets(),
      listEscalations(),
      listSessions(),
    ]);
    expect(summary.inventory).toMatchObject(summarizeInventory(products));
    expect(summary.dispatches).toEqual(summarizeDispatches(dispatches, asOf));
    expect(summary.tickets).toEqual(summarizeTickets(tickets));
    expect(summary.escalations).toEqual(summarizeEscalations(escalations));
    expect(summary.assistant).toEqual(summarizeSessions(sessions, asOf));
  });

  it("lists exactly the records the KPI counts describe", async () => {
    const summary = await getDashboardSummary();
    const count = (reason: string) => summary.attention.filter((a) => a.reason === reason).length;
    expect(count("escalation")).toBe(summary.escalations.unresolved);
    expect(count("out-of-stock")).toBe(summary.inventory.outOfStock);
    expect(count("delayed-dispatch")).toBe(summary.dispatches.delayed);
    expect(count("priority-ticket")).toBe(summary.tickets.highPriority);
  });
});

describe("withInventory: session-adjusted stock on the dashboard", async () => {
  const [base, { asOf }, products, dispatches, tickets, escalations, sessions, customers] = await Promise.all([
    getDashboardSummary(),
    getDataSnapshot(),
    listProducts(),
    listDispatches(),
    listTickets(),
    listEscalations(),
    listSessions(),
    listCustomers(),
  ]);
  const records: DashboardRecords = { products, dispatches, tickets, escalations, sessions, customers };

  /** Records each adjustment through the same validated path the UI uses. */
  const adjust = (...drafts: [string, StockAdjustmentDraft["type"], string][]) => {
    let ledger: StockAdjustmentLedger = [];
    for (const [productId, type, quantity] of drafts) {
      const result = recordStockAdjustment(products, ledger, { productId, type, quantity, reason: "Test" });
      if (!result.ok) throw new Error(`${productId}: ${JSON.stringify(result.errors)}`);
      ledger = result.ledger;
    }
    return applyStockAdjustments(products, ledger);
  };

  const scenarios: [string, Product[]][] = [
    ["no adjustments", adjust()],
    ["out-of-stock product restocked", adjust(["PRD-001", "received", "100"])],
    ["in-stock product issued down to zero", adjust(["PRD-002", "issued", "64"])],
    ["low product corrected above its reorder level", adjust(["PRD-011", "correction", "36"])],
    ["in-stock product issued down to exactly its reorder level", adjust(["PRD-005", "issued", "950"])],
    ["both stock-outs restocked (empty out-of-stock group)", adjust(["PRD-001", "received", "40"], ["PRD-010", "received", "61"])],
    [
      "several products, several adjustments each, new stock-outs sorted among old ones",
      adjust(["PRD-024", "issued", "70"], ["PRD-003", "correction", "0"], ["PRD-001", "received", "5"], ["PRD-001", "issued", "5"], ["PRD-013", "issued", "84"]),
    ],
    ["every product counted at zero", adjust(...products.filter((p) => p.availableQty > 0).map((p): [string, "correction", string] => [p.id, "correction", "0"]))],
  ];

  it.each(scenarios)("equals recalculating the whole dashboard from the adjusted records: %s", (_name, adjusted) => {
    expect(withInventory(base, adjusted)).toEqual(summarizeDashboard({ ...records, products: adjusted }, asOf));
  });

  it.each(scenarios)("leaves every non-inventory section and attention item unchanged: %s", (_name, adjusted) => {
    const live = withInventory(base, adjusted);
    expect(live.asOf).toBe(base.asOf);
    expect(live.dispatches).toBe(base.dispatches);
    expect(live.tickets).toBe(base.tickets);
    expect(live.escalations).toBe(base.escalations);
    expect(live.assistant).toBe(base.assistant);
    const others = (s: typeof base) => s.attention.filter((a) => a.reason !== "out-of-stock");
    expect(others(live)).toEqual(others(base));
  });

  it.each(scenarios)("keeps the alert count, stock counts and out-of-stock attention items consistent: %s", (_name, adjusted) => {
    const live = withInventory(base, adjusted);
    expect(live.inventory).toMatchObject(summarizeInventory(adjusted));
    expect(live.inventory.alerts).toHaveLength(live.inventory.lowStock + live.inventory.outOfStock);
    expect(live.attention.filter((a) => a.reason === "out-of-stock")).toHaveLength(live.inventory.outOfStock);
    // Groups stay in ranked order: escalations, stock-outs, delayed dispatches, priority tickets.
    const rank = { escalation: 0, "out-of-stock": 1, "delayed-dispatch": 2, "priority-ticket": 3 } as const;
    const ranks = live.attention.map((a) => rank[a.reason]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it("reflects the concrete effect of a restock and a new stock-out", () => {
    const live = withInventory(base, adjust(["PRD-001", "received", "100"], ["PRD-002", "issued", "64"]));
    expect(live.inventory).toMatchObject({ totalProducts: 24, inStock: 18, lowStock: 4, outOfStock: 2 });
    expect(live.inventory.alerts.map((a) => a.productId)).toEqual(["PRD-010", "PRD-002", "PRD-014", "PRD-006", "PRD-003", "PRD-011"]);
    expect(live.attention.filter((a) => a.reason === "out-of-stock").map((a) => a.ref.id)).toEqual(["PRD-010", "PRD-002"]);
    expect(live.attention.map((a) => a.ref.id).slice(0, 5)).toEqual(["ESC-0031", "ESC-0032", "ESC-0033", "PRD-010", "PRD-002"]);
  });

  it("equals recalculation for 300 seeded random ledgers (deterministic)", () => {
    let seed = 20261201;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; // exact 32-bit LCG, so failures reproduce
      return Math.floor((seed / 2 ** 32) * n); // scale the high bits: an LCG's low bits cycle quickly
    };
    const types = ["received", "issued", "correction"] as const;
    let recorded = 0;
    for (let run = 0; run < 300; run++) {
      let ledger: StockAdjustmentLedger = [];
      for (let step = random(8); step >= 0; step--) {
        const productId = products[random(products.length)].id;
        const current = applyStockAdjustments(products, ledger).find((p) => p.id === productId)!.availableQty;
        const type = types[random(3)];
        const quantity = type === "issued" ? 1 + random(Math.max(current, 1)) : random(current + 80);
        const result = recordStockAdjustment(products, ledger, { productId, type, quantity: String(quantity), reason: "Random" });
        if (result.ok) ledger = result.ledger; // invalid drafts (e.g. a no-op correction) are simply not recorded
      }
      const adjusted = applyStockAdjustments(products, ledger);
      expect(adjusted.every((p) => Number.isInteger(p.availableQty) && p.availableQty >= 0)).toBe(true);
      expect(withInventory(base, adjusted), `run ${run}`).toEqual(summarizeDashboard({ ...records, products: adjusted }, asOf));
      recorded += ledger.length;
    }
    expect(recorded).toBeGreaterThan(1000); // the runs really exercised adjustments
  });

  it("never changes the summary it was given", () => {
    const snapshot = structuredClone(base);
    withInventory(base, adjust(["PRD-001", "received", "100"]));
    expect(base).toEqual(snapshot);
  });
});

describe("withDispatches: session-adjusted dispatches on the dashboard", async () => {
  const [base, { asOf }, products, dispatches, tickets, escalations, sessions, customers, members] = await Promise.all([
    getDashboardSummary(),
    getDataSnapshot(),
    listProducts(),
    listDispatches(),
    listTickets(),
    listEscalations(),
    listSessions(),
    listCustomers(),
    listTeamMembers(),
  ]);
  const records: DashboardRecords = { products, dispatches, tickets, escalations, sessions, customers };
  const context = { members, effectiveAt: asOf };

  /** Records each status change through the same validated path the UI uses. */
  const change = (...drafts: [string, Dispatch["status"]][]) => {
    let ledger: DispatchChangeLedger = [];
    for (const [dispatchId, target] of drafts) {
      const result = recordDispatchChange(dispatches, ledger, { dispatchId, target, reason: "Test reason" }, context);
      if (!result.ok) throw new Error(`${dispatchId}: ${JSON.stringify(result.errors)}`);
      ledger = result.ledger;
    }
    return applyDispatchChanges(dispatches, ledger);
  };
  const adjust = (...drafts: [string, StockAdjustmentDraft["type"], string][]) => {
    let ledger: StockAdjustmentLedger = [];
    for (const [productId, type, quantity] of drafts) {
      const result = recordStockAdjustment(products, ledger, { productId, type, quantity, reason: "Test" });
      if (!result.ok) throw new Error(`${productId}: ${JSON.stringify(result.errors)}`);
      ledger = result.ledger;
    }
    return applyStockAdjustments(products, ledger);
  };

  const scenarios: [string, Dispatch[]][] = [
    ["no changes", change()],
    ["DSP-1048 delivered", change(["DSP-1048", "delivered"])],
    ["delayed DSP-1047 delivered", change(["DSP-1047", "delivered"])],
    ["delayed DSP-1043 cancelled", change(["DSP-1043", "cancelled"])],
    ["delayed DSP-1043 packed (still delayed)", change(["DSP-1043", "packed"])],
    ["DSP-1044 through its whole lifecycle", change(["DSP-1044", "packed"], ["DSP-1044", "in-transit"], ["DSP-1044", "delivered"])],
    ["both delayed dispatches resolved (empty delayed group)", change(["DSP-1043", "cancelled"], ["DSP-1047", "delivered"])],
    [
      "every active dispatch delivered or cancelled",
      change(
        ["DSP-1043", "cancelled"], ["DSP-1044", "packed"], ["DSP-1044", "cancelled"], ["DSP-1045", "in-transit"], ["DSP-1045", "delivered"],
        ["DSP-1046", "in-transit"], ["DSP-1046", "delivered"], ["DSP-1047", "delivered"], ["DSP-1048", "delivered"], ["DSP-1049", "delivered"],
      ),
    ],
  ];

  it.each(scenarios)("equals recalculating the whole dashboard from the adjusted records: %s", (_name, changed) => {
    expect(withDispatches(base, changed, customers)).toEqual(summarizeDashboard({ ...records, dispatches: changed }, asOf));
  });

  it.each(scenarios)("leaves inventory and every non-dispatch section unchanged: %s", (_name, changed) => {
    const live = withDispatches(base, changed, customers);
    expect(live.asOf).toBe(base.asOf);
    expect(live.inventory).toBe(base.inventory); // the same object: stock is never touched by a status change
    expect(live.tickets).toBe(base.tickets);
    expect(live.escalations).toBe(base.escalations);
    expect(live.assistant).toBe(base.assistant);
    const others = (s: typeof base) => s.attention.filter((a) => a.reason !== "delayed-dispatch");
    expect(others(live)).toEqual(others(base));
  });

  it.each(scenarios)("keeps the delayed count and delayed attention items consistent and in ranked order: %s", (_name, changed) => {
    const live = withDispatches(base, changed, customers);
    expect(live.dispatches).toEqual(summarizeDispatches(changed, asOf));
    expect(live.attention.filter((a) => a.reason === "delayed-dispatch")).toHaveLength(live.dispatches.delayed);
    const rank = { escalation: 0, "out-of-stock": 1, "delayed-dispatch": 2, "priority-ticket": 3 } as const;
    const ranks = live.attention.map((a) => rank[a.reason]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it("reflects the concrete effect of cancelling DSP-1043 and delivering DSP-1048", () => {
    const live = withDispatches(base, change(["DSP-1043", "cancelled"], ["DSP-1048", "delivered"]), customers);
    expect(live.dispatches).toEqual({
      total: 14,
      active: 5,
      delayed: 1,
      dueToday: 3,
      deliveredToday: 3,
      activeByStatus: { scheduled: 1, packed: 2, "in-transit": 2 },
    });
    expect(live.attention.map((a) => a.ref.id)).toEqual(["ESC-0031", "ESC-0032", "ESC-0033", "PRD-010", "PRD-001", "DSP-1047", "TKT-2041", "TKT-2043", "TKT-2042"]);
    // Nothing auto-resolves: the escalation raised from DSP-1043 stays, with the same context.
    expect(live.attention[0]).toEqual(base.attention[0]);
  });

  const combined: [string, Product[], Dispatch[]][] = [
    ["stock only", adjust(["PRD-001", "received", "100"]), change()],
    ["dispatches only", adjust(), change(["DSP-1047", "delivered"])],
    ["both", adjust(["PRD-001", "received", "100"], ["PRD-002", "issued", "64"]), change(["DSP-1043", "cancelled"], ["DSP-1048", "delivered"])],
    ["neither", adjust(), change()],
  ];

  it.each(combined)("composes with withInventory in either order to equal full recalculation: %s", (_name, adjusted, changed) => {
    const expected = summarizeDashboard({ ...records, products: adjusted, dispatches: changed }, asOf);
    expect(withDispatches(withInventory(base, adjusted), changed, customers)).toEqual(expected);
    expect(withInventory(withDispatches(base, changed, customers), adjusted)).toEqual(expected);
  });

  it("equals recalculation for 300 seeded random combined ledgers (deterministic)", () => {
    let seed = 20261207;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; // exact 32-bit LCG, so failures reproduce
      return Math.floor((seed / 2 ** 32) * n);
    };
    const types = ["received", "issued", "correction"] as const;
    let stockEntries = 0;
    let dispatchEntries = 0;
    for (let run = 0; run < 300; run++) {
      let stock: StockAdjustmentLedger = [];
      let status: DispatchChangeLedger = [];
      // Interleave the two ledgers in random order: neither may depend on the other.
      for (let step = random(14); step >= 0; step--) {
        if (random(2) === 0) {
          const productId = products[random(products.length)].id;
          const current = applyStockAdjustments(products, stock).find((p) => p.id === productId)!.availableQty;
          const type = types[random(3)];
          const quantity = type === "issued" ? 1 + random(Math.max(current, 1)) : random(current + 80);
          const result = recordStockAdjustment(products, stock, { productId, type, quantity: String(quantity), reason: "Random" });
          if (result.ok) stock = result.ledger;
        } else {
          const movable = applyDispatchChanges(dispatches, status).filter((d) => DISPATCH_TRANSITIONS[d.status].length > 0);
          if (movable.length === 0) continue;
          const d = movable[random(movable.length)];
          const options = DISPATCH_TRANSITIONS[d.status];
          const result = recordDispatchChange(dispatches, status, { dispatchId: d.id, target: options[random(options.length)], reason: "Random" }, context);
          if (!result.ok) throw new Error(JSON.stringify(result.errors));
          status = result.ledger;
        }
      }
      const adjusted = applyStockAdjustments(products, stock);
      const changed = applyDispatchChanges(dispatches, status);
      const live = withDispatches(withInventory(base, adjusted), changed, customers);
      expect(live, `run ${run}`).toEqual(summarizeDashboard({ ...records, products: adjusted, dispatches: changed }, asOf));
      // Inventory figures depend on stock adjustments alone, dispatch figures on status changes alone.
      expect(live.inventory).toEqual(withInventory(base, adjusted).inventory);
      expect(live.dispatches).toEqual(withDispatches(base, changed, customers).dispatches);
      stockEntries += stock.length;
      dispatchEntries += status.length;
    }
    expect(stockEntries).toBeGreaterThan(500); // the runs really exercised both ledgers
    expect(dispatchEntries).toBeGreaterThan(500);
  });

  it("never changes the summary or the records it was given", () => {
    const summarySnapshot = structuredClone(base);
    const dispatchSnapshot = structuredClone(dispatches);
    withDispatches(base, change(["DSP-1043", "cancelled"]), customers);
    expect(base).toEqual(summarySnapshot);
    expect(dispatches).toEqual(dispatchSnapshot);
  });

  it("degrades delayed-dispatch context when customers are unavailable, like summarizeDashboard", () => {
    const changed = change(["DSP-1048", "delivered"]);
    const withoutCustomers = withDispatches(summarizeDashboard({ ...records, customers: [] }, asOf), changed, []);
    expect(withoutCustomers).toEqual(summarizeDashboard({ ...records, customers: [], dispatches: changed }, asOf));
    expect(withoutCustomers.attention.filter((a) => a.reason === "delayed-dispatch").map((a) => a.context)).toEqual([null, null]);
  });
});

describe("withTickets: session-adjusted tickets on the dashboard", async () => {
  const [base, { asOf }, products, dispatches, tickets, escalations, sessions, customers, members] = await Promise.all([
    getDashboardSummary(),
    getDataSnapshot(),
    listProducts(),
    listDispatches(),
    listTickets(),
    listEscalations(),
    listSessions(),
    listCustomers(),
    listTeamMembers(),
  ]);
  const records: DashboardRecords = { products, dispatches, tickets, escalations, sessions, customers };
  const ticketContext = { members, escalations, effectiveAt: asOf };
  const dispatchContext = { members, effectiveAt: asOf };

  type TicketStep = ["status", string, Ticket["status"]] | ["assign", string, string];
  /** Records each ticket update through the same validated path the UI uses. */
  const update = (...steps: TicketStep[]) => {
    let ledger: TicketUpdateLedger = [];
    for (const [kind, ticketId, value] of steps) {
      const result =
        kind === "status"
          ? recordTicketStatusChange(tickets, ledger, { ticketId, target: value, note: "Test note" }, ticketContext)
          : recordTicketAssignment(tickets, ledger, { ticketId, assigneeId: value, note: "" }, ticketContext);
      if (!result.ok) throw new Error(`${ticketId}: ${JSON.stringify(result.errors)}`);
      ledger = result.ledger;
    }
    return applyTicketUpdates(tickets, ledger);
  };
  const change = (...drafts: [string, Dispatch["status"]][]) => {
    let ledger: DispatchChangeLedger = [];
    for (const [dispatchId, target] of drafts) {
      const result = recordDispatchChange(dispatches, ledger, { dispatchId, target, reason: "Test reason" }, dispatchContext);
      if (!result.ok) throw new Error(`${dispatchId}: ${JSON.stringify(result.errors)}`);
      ledger = result.ledger;
    }
    return applyDispatchChanges(dispatches, ledger);
  };
  const adjust = (...drafts: [string, StockAdjustmentDraft["type"], string][]) => {
    let ledger: StockAdjustmentLedger = [];
    for (const [productId, type, quantity] of drafts) {
      const result = recordStockAdjustment(products, ledger, { productId, type, quantity, reason: "Test" });
      if (!result.ok) throw new Error(`${productId}: ${JSON.stringify(result.errors)}`);
      ledger = result.ledger;
    }
    return applyStockAdjustments(products, ledger);
  };

  const scenarios: [string, Ticket[]][] = [
    ["no updates", update()],
    ["urgent TKT-2041 started (still open, new status)", update(["status", "TKT-2041", "in-progress"])],
    ["unassigned TKT-2043 assigned", update(["assign", "TKT-2043", "TM-07"])],
    ["TKT-2043 assigned and resolved (leaves the attention list)", update(["assign", "TKT-2043", "TM-07"], ["status", "TKT-2043", "resolved"])],
    ["TKT-2042 resolved then closed", update(["status", "TKT-2042", "resolved"], ["status", "TKT-2042", "closed"])],
    ["low-priority TKT-2049 reopened", update(["status", "TKT-2049", "in-progress"])],
    ["TKT-2042 resolved and reopened", update(["status", "TKT-2042", "resolved"], ["status", "TKT-2042", "in-progress"])],
    [
      "every resolvable ticket resolved and closed",
      update(
        ["assign", "TKT-2043", "TM-07"], ["assign", "TKT-2045", "TM-06"],
        ...(["TKT-2042", "TKT-2043", "TKT-2044", "TKT-2045", "TKT-2046", "TKT-2048"] as const).flatMap((id): TicketStep[] => [
          ["status", id, "resolved"],
          ["status", id, "closed"],
        ]),
        ["status", "TKT-2049", "closed"], ["status", "TKT-2051", "closed"], ["status", "TKT-2052", "closed"],
      ),
    ],
  ];

  it.each(scenarios)("equals recalculating the whole dashboard from the updated records: %s", (_name, updated) => {
    expect(withTickets(base, updated, customers)).toEqual(summarizeDashboard({ ...records, tickets: updated }, asOf));
  });

  it.each(scenarios)("leaves inventory, dispatches, escalations and the assistant unchanged: %s", (_name, updated) => {
    const live = withTickets(base, updated, customers);
    expect(live.asOf).toBe(base.asOf);
    expect(live.inventory).toBe(base.inventory);
    expect(live.dispatches).toBe(base.dispatches);
    expect(live.escalations).toBe(base.escalations);
    expect(live.assistant).toBe(base.assistant);
    const others = (s: DashboardSummary) => s.attention.filter((a) => a.reason !== "priority-ticket");
    expect(others(live)).toEqual(others(base));
  });

  it.each(scenarios)("keeps the ticket counts and priority-ticket items consistent and in ranked order: %s", (_name, updated) => {
    const live = withTickets(base, updated, customers);
    expect(live.tickets).toEqual(summarizeTickets(updated));
    expect(live.attention.filter((a) => a.reason === "priority-ticket")).toHaveLength(live.tickets.highPriority);
    const rank = { escalation: 0, "out-of-stock": 1, "delayed-dispatch": 2, "priority-ticket": 3 } as const;
    const ranks = live.attention.map((a) => rank[a.reason]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it("reflects the concrete effect of assigning and resolving TKT-2043 and starting TKT-2041", () => {
    const live = withTickets(base, update(["assign", "TKT-2043", "TM-07"], ["status", "TKT-2043", "resolved"], ["status", "TKT-2041", "in-progress"]), customers);
    expect(base.tickets).toEqual({ total: 12, open: 8, highPriority: 3, unassigned: 2 });
    expect(live.tickets).toEqual({ total: 12, open: 7, highPriority: 2, unassigned: 1 });
    const priority = live.attention.filter((a) => a.reason === "priority-ticket");
    expect(priority.map((a) => [a.ref.id, a.status])).toEqual([
      ["TKT-2041", "in-progress"],
      ["TKT-2042", "in-progress"],
    ]);
    // Escalations are never changed by a ticket update: ESC-0032 (from TKT-2041) keeps its place and context.
    expect(live.attention.filter((a) => a.reason === "escalation")).toEqual(base.attention.filter((a) => a.reason === "escalation"));
    // The simulated resolution is the newest ticket event; the other activity groups are untouched.
    expect(live.activity.tickets[0]).toMatchObject({ kind: "ticket-resolved", ref: { kind: "ticket", id: "TKT-2043" }, at: base.asOf });
    expect(live.activity.dispatches).toEqual(base.activity.dispatches);
    expect(live.activity.escalations).toEqual(base.activity.escalations);
  });

  // Each ledger alone, and all three together, through every composition order.
  const combined: [string, Product[], Dispatch[], Ticket[]][] = [
    ["none", adjust(), change(), update()],
    ["stock only", adjust(["PRD-001", "received", "100"]), change(), update()],
    ["dispatches only", adjust(), change(["DSP-1047", "delivered"]), update()],
    ["tickets only", adjust(), change(), update(["assign", "TKT-2043", "TM-07"], ["status", "TKT-2043", "resolved"])],
    ["stock and tickets", adjust(["PRD-002", "issued", "64"]), change(), update(["status", "TKT-2042", "resolved"])],
    [
      "all three",
      adjust(["PRD-001", "received", "100"], ["PRD-002", "issued", "64"]),
      change(["DSP-1043", "cancelled"], ["DSP-1048", "delivered"]),
      update(["assign", "TKT-2043", "TM-07"], ["status", "TKT-2043", "resolved"], ["status", "TKT-2041", "in-progress"], ["status", "TKT-2049", "in-progress"]),
    ],
  ];
  type Compose = (summary: DashboardSummary, adjusted: Product[], changed: Dispatch[], updated: Ticket[]) => DashboardSummary;
  const S: Compose = (s, a) => withInventory(s, a);
  const D: Compose = (s, _a, c) => withDispatches(s, c, customers);
  const T: Compose = (s, _a, _c, u) => withTickets(s, u, customers);
  const ORDERS: [string, Compose[]][] = [
    ["stock → dispatch → ticket", [S, D, T]],
    ["stock → ticket → dispatch", [S, T, D]],
    ["dispatch → stock → ticket", [D, S, T]],
    ["dispatch → ticket → stock", [D, T, S]],
    ["ticket → stock → dispatch", [T, S, D]],
    ["ticket → dispatch → stock", [T, D, S]],
  ];
  const composeAll = (order: Compose[], adjusted: Product[], changed: Dispatch[], updated: Ticket[]) =>
    order.reduce((summary, step) => step(summary, adjusted, changed, updated), base);

  it.each(combined)("composes in all six orders to equal full recalculation: %s", (_name, adjusted, changed, updated) => {
    const expected = summarizeDashboard({ ...records, products: adjusted, dispatches: changed, tickets: updated }, asOf);
    for (const [label, order] of ORDERS) expect(composeAll(order, adjusted, changed, updated), label).toEqual(expected);
  });

  it("with an empty ticket ledger, reproduces the existing dashboard exactly", () => {
    expect(withTickets(base, update(), customers)).toEqual(base);
    const adjusted = adjust(["PRD-001", "received", "100"]);
    const changed = change(["DSP-1047", "delivered"]);
    expect(withTickets(withDispatches(withInventory(base, adjusted), changed, customers), tickets, customers)).toEqual(
      withDispatches(withInventory(base, adjusted), changed, customers),
    );
  });

  it("equals recalculation for 400 seeded random three-ledger sessions, in a random composition order (deterministic)", () => {
    let seed = 20261208;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; // exact 32-bit LCG, so failures reproduce
      return Math.floor((seed / 2 ** 32) * n);
    };
    const types = ["received", "issued", "correction"] as const;
    const handlers = members.filter(canHandleTickets).map((m) => m.id);
    const entries = { stock: 0, dispatch: 0, ticket: 0, status: 0, assignment: 0 };
    const ordersUsed = new Set<string>();
    for (let run = 0; run < 400; run++) {
      let stock: StockAdjustmentLedger = [];
      let status: DispatchChangeLedger = [];
      let ticket: TicketUpdateLedger = [];
      // Interleave the three ledgers in random order: none may depend on another.
      for (let step = random(20); step >= 0; step--) {
        const which = random(3);
        if (which === 0) {
          const productId = products[random(products.length)].id;
          const current = applyStockAdjustments(products, stock).find((p) => p.id === productId)!.availableQty;
          const type = types[random(3)];
          const quantity = type === "issued" ? 1 + random(Math.max(current, 1)) : random(current + 80);
          const result = recordStockAdjustment(products, stock, { productId, type, quantity: String(quantity), reason: "Random" });
          if (result.ok) stock = result.ledger;
        } else if (which === 1) {
          const movable = applyDispatchChanges(dispatches, status).filter((d) => DISPATCH_TRANSITIONS[d.status].length > 0);
          if (movable.length === 0) continue;
          const d = movable[random(movable.length)];
          const options = DISPATCH_TRANSITIONS[d.status];
          const result = recordDispatchChange(dispatches, status, { dispatchId: d.id, target: options[random(options.length)], reason: "Random" }, dispatchContext);
          if (result.ok) status = result.ledger;
        } else {
          const current = applyTicketUpdates(tickets, ticket);
          const t = current[random(current.length)];
          if (random(3) === 0) {
            const result = recordTicketAssignment(tickets, ticket, { ticketId: t.id, assigneeId: handlers[random(handlers.length)], note: "" }, ticketContext);
            if (result.ok) ticket = result.ledger; // e.g. the current owner, or a resolved ticket: not recorded
          } else {
            const options = TICKET_TRANSITIONS[t.status];
            if (options.length === 0) continue;
            const result = recordTicketStatusChange(tickets, ticket, { ticketId: t.id, target: options[random(options.length)], note: "Random" }, ticketContext);
            if (result.ok) ticket = result.ledger; // e.g. no owner yet, or an escalation awaiting a decision
          }
        }
      }
      const adjusted = applyStockAdjustments(products, stock);
      const changed = applyDispatchChanges(dispatches, status);
      const updated = applyTicketUpdates(tickets, ticket);
      const [label, order] = ORDERS[random(ORDERS.length)];
      ordersUsed.add(label);
      const live = composeAll(order, adjusted, changed, updated);
      expect(live, `run ${run} (${label})`).toEqual(summarizeDashboard({ ...records, products: adjusted, dispatches: changed, tickets: updated }, asOf));
      // Each section depends on its own ledger alone.
      expect(live.inventory).toEqual(withInventory(base, adjusted).inventory);
      expect(live.dispatches).toEqual(withDispatches(base, changed, customers).dispatches);
      expect(live.tickets).toEqual(withTickets(base, updated, customers).tickets);
      expect(live.escalations).toBe(base.escalations);
      entries.stock += stock.length;
      entries.dispatch += status.length;
      entries.ticket += ticket.length;
      for (const e of ticket) {
        if (e.kind === "status" || e.kind === "assignment") entries[e.kind]++;
      }
    }
    expect(ordersUsed.size).toBe(6);
    expect(entries.stock).toBeGreaterThan(500); // the runs really exercised all three ledgers…
    expect(entries.dispatch).toBeGreaterThan(500);
    expect(entries.ticket).toBeGreaterThan(500);
    expect(entries.status).toBeGreaterThan(200); // …and both kinds of ticket update
    expect(entries.assignment).toBeGreaterThan(200);
  });

  it("never changes the summary or the records it was given", () => {
    const snapshot = structuredClone({ base, tickets, escalations });
    withTickets(base, update(["status", "TKT-2042", "resolved"]), customers);
    expect({ base, tickets, escalations }).toEqual(snapshot);
  });

  it("degrades priority-ticket context when customers are unavailable, like summarizeDashboard", () => {
    const updated = update(["status", "TKT-2041", "in-progress"]);
    const withoutCustomers = withTickets(summarizeDashboard({ ...records, customers: [] }, asOf), updated, []);
    expect(withoutCustomers).toEqual(summarizeDashboard({ ...records, customers: [], tickets: updated }, asOf));
    expect(withoutCustomers.attention.filter((a) => a.reason === "priority-ticket").map((a) => a.context)).toEqual([null, null, null]);
  });
});

describe("withEscalations: session-adjusted escalations on the dashboard", async () => {
  const [base, { asOf }, products, dispatches, tickets, escalations, sessions, customers, members] = await Promise.all([
    getDashboardSummary(),
    getDataSnapshot(),
    listProducts(),
    listDispatches(),
    listTickets(),
    listEscalations(),
    listSessions(),
    listCustomers(),
    listTeamMembers(),
  ]);
  const records: DashboardRecords = { products, dispatches, tickets, escalations, sessions, customers };
  const supervisors = members.map(({ id, name, role }) => ({ id, name, role }));
  const decisionContext = { members: supervisors, actorId: "TM-01", effectiveAt: asOf };
  const ticketContext = { members, escalations, effectiveAt: asOf };
  const dispatchContext = { members, effectiveAt: asOf };
  const sources = { tickets, dispatches, customers };

  /** Records each decision through the same validated path the UI uses. */
  const decisionLedger = (...steps: [string, EscalationStatus][]) => {
    let ledger: EscalationDecisionLedger = [];
    for (const [escalationId, target] of steps) {
      const result = recordEscalationDecision(escalations, ledger, { escalationId, target, note: "Test decision" }, decisionContext);
      if (!result.ok) throw new Error(`${escalationId}: ${JSON.stringify(result.errors)}`);
      ledger = result.ledger;
    }
    return ledger;
  };
  const decide = (...steps: [string, EscalationStatus][]) => applyEscalationDecisions(escalations, decisionLedger(...steps));

  const scenarios: [string, Escalation[]][] = [
    ["no decisions", decide()],
    ["urgent ESC-0031 acknowledged (still awaiting, new status)", decide(["ESC-0031", "acknowledged"])],
    ["ESC-0031 resolved (leaves the attention list)", decide(["ESC-0031", "resolved"])],
    ["ESC-0032 dismissed", decide(["ESC-0032", "dismissed"])],
    ["ESC-0033 acknowledged then resolved", decide(["ESC-0033", "acknowledged"], ["ESC-0033", "resolved"])],
    ["every escalation decided", decide(["ESC-0031", "dismissed"], ["ESC-0032", "resolved"], ["ESC-0033", "resolved"])],
  ];

  it.each(scenarios)("equals recalculating the whole dashboard from the decided records: %s", (_name, decided) => {
    expect(withEscalations(base, decided, sources)).toEqual(summarizeDashboard({ ...records, escalations: decided }, asOf));
  });

  it.each(scenarios)("leaves inventory, dispatches, tickets and the assistant unchanged: %s", (_name, decided) => {
    const live = withEscalations(base, decided, sources);
    expect(live.asOf).toBe(base.asOf);
    expect(live.inventory).toBe(base.inventory);
    expect(live.dispatches).toBe(base.dispatches);
    expect(live.tickets).toBe(base.tickets);
    expect(live.assistant).toBe(base.assistant);
    const others = (s: DashboardSummary) => s.attention.filter((a) => a.reason !== "escalation");
    expect(others(live)).toEqual(others(base));
    expect(live.escalations).toEqual(summarizeEscalations(decided));
    expect(live.attention.filter((a) => a.reason === "escalation")).toHaveLength(live.escalations.unresolved);
  });

  it("reflects the concrete effect of resolving ESC-0031 and acknowledging ESC-0033", () => {
    const live = withEscalations(base, decide(["ESC-0031", "resolved"], ["ESC-0033", "acknowledged"]), sources);
    expect(base.escalations).toEqual({ total: 5, unresolved: 3, highPriority: 2 });
    expect(live.escalations).toEqual({ total: 5, unresolved: 2, highPriority: 1 });
    expect(live.attention.filter((a) => a.reason === "escalation").map((a) => [a.ref.id, a.status, a.context])).toEqual([
      ["ESC-0032", "acknowledged", "TKT-2041 · Bhosale Electrical Works, Pune"],
      ["ESC-0033", "acknowledged", base.attention.find((a) => a.ref.id === "ESC-0033")!.context],
    ]);
    // A decision never changes a ticket or dispatch: DSP-1043 stays delayed, TKT-2041 stays a priority ticket.
    expect(live.attention.filter((a) => a.reason !== "escalation")).toEqual(base.attention.filter((a) => a.reason !== "escalation"));
    expect(live.activity.escalations[0]).toMatchObject({ kind: "escalation-resolved", ref: { kind: "escalation", id: "ESC-0031" }, at: base.asOf });
    expect(live.activity.tickets).toEqual(base.activity.tickets);
  });

  it("with an empty decision ledger, reproduces the existing dashboard exactly", () => {
    expect(withEscalations(base, decide(), sources)).toEqual(base);
    expect(withEscalations(base, escalations, sources)).toEqual(base);
  });

  it("never changes the summary or the records it was given", () => {
    const snapshot = structuredClone({ base, tickets, dispatches, escalations });
    withEscalations(base, decide(["ESC-0031", "resolved"]), sources);
    expect({ base, tickets, dispatches, escalations }).toEqual(snapshot);
  });

  it("degrades escalation context when customers or source records are unavailable, like summarizeDashboard", () => {
    const decided = decide(["ESC-0031", "acknowledged"]);
    const noCustomers = withEscalations(summarizeDashboard({ ...records, customers: [] }, asOf), decided, { tickets, dispatches, customers: [] });
    expect(noCustomers).toEqual(summarizeDashboard({ ...records, customers: [], escalations: decided }, asOf));
    expect(noCustomers.attention.filter((a) => a.reason === "escalation").map((a) => a.context)).toEqual(["DSP-1043", "TKT-2041", "TKT-2047"]);
    const noSources = withEscalations(base, decided, { tickets: [], dispatches: [], customers });
    expect(noSources.attention.filter((a) => a.reason === "escalation").map((a) => a.context)).toEqual(["DSP-1043", "TKT-2041", "TKT-2047"]);
  });

  /* All four ledgers: every one of the 24 composition orders equals full recalculation. */

  const adjust = (...drafts: [string, StockAdjustmentDraft["type"], string][]) => {
    let ledger: StockAdjustmentLedger = [];
    for (const [productId, type, quantity] of drafts) {
      const result = recordStockAdjustment(products, ledger, { productId, type, quantity, reason: "Test" });
      if (!result.ok) throw new Error(`${productId}: ${JSON.stringify(result.errors)}`);
      ledger = result.ledger;
    }
    return applyStockAdjustments(products, ledger);
  };
  const change = (...drafts: [string, Dispatch["status"]][]) => {
    let ledger: DispatchChangeLedger = [];
    for (const [dispatchId, target] of drafts) {
      const result = recordDispatchChange(dispatches, ledger, { dispatchId, target, reason: "Test reason" }, dispatchContext);
      if (!result.ok) throw new Error(`${dispatchId}: ${JSON.stringify(result.errors)}`);
      ledger = result.ledger;
    }
    return applyDispatchChanges(dispatches, ledger);
  };
  /** Ticket updates validated against the escalations as decided in the same session (the session's read dependency). */
  const update = (decisions: EscalationDecisionLedger, ...steps: (["status", string, Ticket["status"]] | ["assign", string, string])[]) => {
    let ledger: TicketUpdateLedger = [];
    const context = withEscalationDecisions(ticketContext, decisions);
    for (const [kind, ticketId, value] of steps) {
      const result =
        kind === "status"
          ? recordTicketStatusChange(tickets, ledger, { ticketId, target: value, note: "Test note" }, context)
          : recordTicketAssignment(tickets, ledger, { ticketId, assigneeId: value, note: "" }, context);
      if (!result.ok) throw new Error(`${ticketId}: ${JSON.stringify(result.errors)}`);
      ledger = result.ledger;
    }
    return applyTicketUpdates(tickets, ledger);
  };

  type Session = { products: Product[]; dispatches: Dispatch[]; tickets: Ticket[]; escalations: Escalation[] };
  const esc0032 = decisionLedger(["ESC-0032", "resolved"]);
  const combined: [string, Session][] = [
    ["none", { products: adjust(), dispatches: change(), tickets: update([]), escalations: decide() }],
    ["decisions only", { products: adjust(), dispatches: change(), tickets: update([]), escalations: decide(["ESC-0031", "resolved"], ["ESC-0033", "acknowledged"]) }],
    [
      "ESC-0032 resolved, then TKT-2041 resolved (the read dependency)",
      { products: adjust(), dispatches: change(), tickets: update(esc0032, ["status", "TKT-2041", "resolved"]), escalations: applyEscalationDecisions(escalations, esc0032) },
    ],
    [
      "all four",
      {
        products: adjust(["PRD-001", "received", "100"], ["PRD-002", "issued", "64"]),
        dispatches: change(["DSP-1043", "cancelled"], ["DSP-1048", "delivered"]),
        tickets: update(esc0032, ["assign", "TKT-2043", "TM-07"], ["status", "TKT-2043", "resolved"], ["status", "TKT-2041", "resolved"]),
        escalations: applyEscalationDecisions(escalations, esc0032),
      },
    ],
  ];
  type Compose = (summary: DashboardSummary, s: Session) => DashboardSummary;
  const STEPS: Record<string, Compose> = {
    stock: (summary, s) => withInventory(summary, s.products),
    dispatch: (summary, s) => withDispatches(summary, s.dispatches, customers),
    ticket: (summary, s) => withTickets(summary, s.tickets, customers),
    escalation: (summary, s) => withEscalations(summary, s.escalations, sources),
  };
  const permutations = (items: string[]): string[][] =>
    items.length <= 1 ? [items] : items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
  const ORDERS = permutations(Object.keys(STEPS));
  const composeAll = (order: string[], s: Session) => order.reduce((summary, step) => STEPS[step](summary, s), base);
  const recalculate = (s: Session) => summarizeDashboard({ ...records, ...s }, asOf);

  it("has all 24 orders of the four ledgers", () => {
    expect(ORDERS).toHaveLength(24);
    expect(new Set(ORDERS.map((o) => o.join(" → "))).size).toBe(24);
  });

  it.each(combined)("composes in all 24 orders to equal full recalculation: %s", (_name, session) => {
    const expected = recalculate(session);
    for (const order of ORDERS) expect(composeAll(order, session), order.join(" → ")).toEqual(expected);
  });

  it("equals recalculation for 400 seeded random four-ledger sessions, in a random composition order (deterministic)", () => {
    let seed = 20261211;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; // exact 32-bit LCG, so failures reproduce
      return Math.floor((seed / 2 ** 32) * n);
    };
    const types = ["received", "issued", "correction"] as const;
    const handlers = members.filter(canHandleTickets).map((m) => m.id);
    const entries = { stock: 0, dispatch: 0, ticket: 0, escalation: 0 };
    const ordersUsed = new Set<string>();
    let escalatedResolved = 0;
    for (let run = 0; run < 400; run++) {
      let stock: StockAdjustmentLedger = [];
      let status: DispatchChangeLedger = [];
      let ticket: TicketUpdateLedger = [];
      let decisions: EscalationDecisionLedger = [];
      // Interleave the four ledgers in random order. Each is written only by its own record function;
      // ticket updates read the decisions recorded so far, as the session does at every confirmation.
      for (let step = random(24); step >= 0; step--) {
        const which = random(4);
        if (which === 0) {
          const productId = products[random(products.length)].id;
          const current = applyStockAdjustments(products, stock).find((p) => p.id === productId)!.availableQty;
          const type = types[random(3)];
          const quantity = type === "issued" ? 1 + random(Math.max(current, 1)) : random(current + 80);
          const result = recordStockAdjustment(products, stock, { productId, type, quantity: String(quantity), reason: "Random" });
          if (result.ok) stock = result.ledger;
        } else if (which === 1) {
          const movable = applyDispatchChanges(dispatches, status).filter((d) => DISPATCH_TRANSITIONS[d.status].length > 0);
          if (movable.length === 0) continue;
          const d = movable[random(movable.length)];
          const options = DISPATCH_TRANSITIONS[d.status];
          const result = recordDispatchChange(dispatches, status, { dispatchId: d.id, target: options[random(options.length)], reason: "Random" }, dispatchContext);
          if (result.ok) status = result.ledger;
        } else if (which === 2) {
          const current = applyTicketUpdates(tickets, ticket);
          const t = current[random(current.length)];
          const context = withEscalationDecisions(ticketContext, decisions);
          if (random(3) === 0) {
            const result = recordTicketAssignment(tickets, ticket, { ticketId: t.id, assigneeId: handlers[random(handlers.length)], note: "" }, context);
            if (result.ok) ticket = result.ledger;
          } else {
            const options = TICKET_TRANSITIONS[t.status];
            if (options.length === 0) continue;
            const result = recordTicketStatusChange(tickets, ticket, { ticketId: t.id, target: options[random(options.length)], note: "Random" }, context);
            if (result.ok) ticket = result.ledger; // e.g. no owner yet, or an escalation still awaiting a decision
          }
        } else {
          const open = applyEscalationDecisions(escalations, decisions).filter(isUnresolvedEscalation);
          if (open.length === 0) continue;
          const e = open[random(open.length)];
          const options = ESCALATION_TRANSITIONS[e.status];
          const result = recordEscalationDecision(escalations, decisions, { escalationId: e.id, target: options[random(options.length)], note: "Random" }, decisionContext);
          if (result.ok) decisions = result.ledger;
        }
      }
      const session: Session = {
        products: applyStockAdjustments(products, stock),
        dispatches: applyDispatchChanges(dispatches, status),
        tickets: applyTicketUpdates(tickets, ticket),
        escalations: applyEscalationDecisions(escalations, decisions),
      };
      const order = ORDERS[random(ORDERS.length)];
      ordersUsed.add(order.join(" → "));
      const live = composeAll(order, session);
      expect(live, `run ${run} (${order.join(" → ")})`).toEqual(recalculate(session));
      // Each section depends on its own ledger alone.
      expect(live.inventory).toEqual(withInventory(base, session.products).inventory);
      expect(live.dispatches).toEqual(withDispatches(base, session.dispatches, customers).dispatches);
      expect(live.tickets).toEqual(withTickets(base, session.tickets, customers).tickets);
      expect(live.escalations).toEqual(withEscalations(base, session.escalations, sources).escalations);
      entries.stock += stock.length;
      entries.dispatch += status.length;
      entries.ticket += ticket.length;
      entries.escalation += decisions.length;
      escalatedResolved += session.tickets.filter((t) => (t.id === "TKT-2041" || t.id === "TKT-2047") && t.resolvedAt !== null).length;
    }
    expect(ordersUsed.size).toBe(24);
    expect(entries.stock).toBeGreaterThan(500); // the runs really exercised all four ledgers…
    expect(entries.dispatch).toBeGreaterThan(500);
    expect(entries.ticket).toBeGreaterThan(500);
    expect(entries.escalation).toBeGreaterThan(400);
    expect(escalatedResolved).toBeGreaterThan(20); // …including tickets resolved after their escalation was decided
  });
});
