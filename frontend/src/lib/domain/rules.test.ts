import { describe, expect, it } from "vitest";

import { summarizeSessions, type AssistantSession } from "@/lib/domain/assistant";
import { isHighPriority } from "@/lib/domain/common";
import {
  type Dispatch,
  isActiveDispatch,
  isDelayed,
  summarizeDispatches,
} from "@/lib/domain/dispatches";
import { getStockStatus, type Product, summarizeInventory } from "@/lib/domain/inventory";
import { type KnowledgeArticle, summarizeKnowledge } from "@/lib/domain/knowledge";
import { type Escalation, summarizeEscalations } from "@/lib/domain/supervisor";
import { isOpenTicket, summarizeTickets, type Ticket } from "@/lib/domain/tickets";
import { businessDay, isSameBusinessDay, toEpochMs } from "@/lib/domain/time";
import { canDeliver, canHandleTickets, canSupervise } from "@/lib/domain/workspace";

const NOW = "2026-12-01T11:30:00+05:30";

const product = (availableQty: number, reorderLevel: number): Product => ({
  id: "PRD-T01",
  sku: "T-1",
  name: "Test product",
  category: "lighting",
  unit: "pcs",
  availableQty,
  reorderLevel,
  updatedAt: NOW,
});

const dispatch = (overrides: Partial<Dispatch>): Dispatch => ({
  id: "DSP-T01",
  orderRef: "SO-T01",
  customerId: "CUS-T01",
  destination: { city: "Pune", state: "Maharashtra" },
  items: [{ productId: "PRD-T01", quantity: 1 }],
  status: "scheduled",
  assigneeId: null,
  createdAt: "2026-11-30T09:00:00+05:30",
  scheduledFor: "2026-12-01T09:00:00+05:30",
  expectedBy: "2026-12-01T18:00:00+05:30",
  dispatchedAt: null,
  deliveredAt: null,
  updatedAt: "2026-11-30T09:00:00+05:30",
  ...overrides,
});

const ticket = (overrides: Partial<Ticket>): Ticket => ({
  id: "TKT-T01",
  customerId: "CUS-T01",
  subject: "Test",
  summary: "Test",
  category: "general",
  priority: "low",
  status: "open",
  channel: "phone",
  language: "en-IN",
  assigneeId: "TM-T01",
  related: [],
  createdAt: NOW,
  updatedAt: NOW,
  resolvedAt: null,
  ...overrides,
});

const escalation = (overrides: Partial<Escalation>): Escalation => ({
  id: "ESC-T01",
  source: { kind: "ticket", id: "TKT-T01" },
  raisedBy: { kind: "assistant" },
  reason: "Test",
  priority: "low",
  supervisorId: "TM-T01",
  status: "pending",
  createdAt: NOW,
  updatedAt: NOW,
  closedAt: null,
  resolutionNote: null,
  ...overrides,
});

const session = (overrides: Partial<AssistantSession>): AssistantSession => ({
  id: "SES-T01",
  memberId: "TM-T01",
  title: "Test",
  language: "en-IN",
  channel: "voice",
  startedAt: "2026-12-01T09:00:00+05:30",
  endedAt: "2026-12-01T09:05:00+05:30",
  outcome: "resolved",
  messages: [],
  ...overrides,
});

describe("time", () => {
  it("rejects invalid timestamps instead of producing NaN", () => {
    expect(() => toEpochMs("not-a-date")).toThrow(RangeError);
  });

  it("uses the IST calendar day, whatever offset a timestamp is written in", () => {
    expect(businessDay("2026-11-30T18:29:59Z")).toBe("2026-11-30"); // 23:59:59 IST
    expect(businessDay("2026-11-30T18:30:00Z")).toBe("2026-12-01"); // 00:00:00 IST
    expect(businessDay("2026-12-01T23:59:00+05:30")).toBe("2026-12-01");
    expect(isSameBusinessDay("2026-12-01T00:01:00+05:30", NOW)).toBe(true);
    expect(isSameBusinessDay("2026-12-02T00:01:00+05:30", NOW)).toBe(false);
  });
});

describe("inventory rules", () => {
  it("derives stock status at the boundaries", () => {
    expect(getStockStatus(product(0, 10))).toBe("out-of-stock");
    expect(getStockStatus(product(1, 10))).toBe("low");
    expect(getStockStatus(product(10, 10))).toBe("low"); // at the reorder level
    expect(getStockStatus(product(11, 10))).toBe("in-stock");
  });

  it("summarises stock counts", () => {
    expect(summarizeInventory([product(0, 5), product(3, 5), product(5, 5), product(9, 5)])).toEqual({
      totalProducts: 4,
      inStock: 1,
      lowStock: 2,
      outOfStock: 1,
    });
  });
});

describe("dispatch rules", () => {
  it("treats scheduled, packed and in-transit as active", () => {
    expect(isActiveDispatch({ status: "scheduled" })).toBe(true);
    expect(isActiveDispatch({ status: "packed" })).toBe(true);
    expect(isActiveDispatch({ status: "in-transit" })).toBe(true);
    expect(isActiveDispatch({ status: "delivered" })).toBe(false);
    expect(isActiveDispatch({ status: "cancelled" })).toBe(false);
  });

  it("flags delay only for active dispatches strictly past their expected time", () => {
    expect(isDelayed(dispatch({ expectedBy: "2026-12-01T11:29:00+05:30" }), NOW)).toBe(true);
    expect(isDelayed(dispatch({ expectedBy: NOW }), NOW)).toBe(false);
    expect(
      isDelayed(dispatch({ status: "delivered", expectedBy: "2026-11-01T10:00:00+05:30" }), NOW),
    ).toBe(false);
  });

  it("counts due-today and delivered-today by IST calendar day", () => {
    const summary = summarizeDispatches(
      [
        dispatch({ expectedBy: "2026-12-01T23:59:00+05:30" }), // due today
        dispatch({ expectedBy: "2026-11-30T19:00:00Z" }), // 00:30 IST today: due today and delayed
        dispatch({ expectedBy: "2026-12-02T00:01:00+05:30" }), // tomorrow
        dispatch({
          status: "delivered",
          dispatchedAt: "2026-12-01T08:00:00+05:30",
          deliveredAt: "2026-12-01T10:00:00+05:30",
        }),
        dispatch({
          status: "delivered",
          dispatchedAt: "2026-11-30T08:00:00+05:30",
          deliveredAt: "2026-11-30T23:59:00+05:30",
        }),
        dispatch({ status: "cancelled" }),
      ],
      NOW,
    );
    expect(summary).toEqual({
      total: 6,
      active: 3,
      delayed: 1,
      dueToday: 2,
      deliveredToday: 1,
      activeByStatus: { scheduled: 3, packed: 0, "in-transit": 0 },
    });
  });
});

describe("ticket rules", () => {
  it("treats open, in-progress and waiting-on-customer as open", () => {
    expect(isOpenTicket({ status: "waiting-on-customer" })).toBe(true);
    expect(isOpenTicket({ status: "resolved" })).toBe(false);
    expect(isOpenTicket({ status: "closed" })).toBe(false);
  });

  it("counts high priority and unassigned among open tickets only", () => {
    const summary = summarizeTickets([
      ticket({ priority: "urgent" }),
      ticket({ priority: "high", assigneeId: null }),
      ticket({ priority: "medium", status: "in-progress", assigneeId: null }),
      ticket({ priority: "urgent", status: "resolved", resolvedAt: NOW, assigneeId: null }),
    ]);
    expect(summary).toEqual({ total: 4, open: 3, highPriority: 2, unassigned: 2 });
  });
});

describe("escalation rules", () => {
  it("counts pending and acknowledged as unresolved", () => {
    const summary = summarizeEscalations([
      escalation({ priority: "urgent" }),
      escalation({ status: "acknowledged", priority: "medium" }),
      escalation({ status: "resolved", priority: "urgent", closedAt: NOW, resolutionNote: "Done" }),
      escalation({ status: "dismissed", priority: "high", closedAt: NOW, resolutionNote: "No action" }),
    ]);
    expect(summary).toEqual({ total: 4, unresolved: 2, highPriority: 1 });
  });
});

describe("assistant rules", () => {
  it("summarises today's sessions and orders languages by use", () => {
    const summary = summarizeSessions(
      [
        session({ language: "mr-IN", outcome: "escalated" }),
        session({ language: "mr-IN" }),
        session({ language: "hi-IN" }),
        session({ language: "en-IN" }),
        session({ language: "en-IN", outcome: "escalated", startedAt: "2026-11-30T10:00:00+05:30" }),
      ],
      NOW,
    );
    expect(summary).toEqual({
      totalSessions: 5,
      languages: 3,
      escalated: 2,
      sessionsToday: 4,
      escalatedToday: 1,
      languagesToday: [
        { language: "mr-IN", sessions: 2 },
        { language: "en-IN", sessions: 1 },
        { language: "hi-IN", sessions: 1 },
      ],
    });
  });
});

describe("knowledge rules", () => {
  it("counts articles and distinct categories", () => {
    const article = (category: KnowledgeArticle["category"]): KnowledgeArticle => ({
      id: "KB-T01",
      title: "T",
      category,
      summary: "T",
      sections: [],
      tags: [],
      language: "en-IN",
      ownerId: "TM-T01",
      updatedAt: NOW,
    });
    expect(summarizeKnowledge([article("dispatch"), article("dispatch"), article("billing")])).toEqual({
      totalArticles: 3,
      categories: 2,
    });
  });
});

describe("roles and priority", () => {
  it("limits supervision, ticket handling and delivery to the right roles", () => {
    expect(canSupervise({ role: "owner" })).toBe(true);
    expect(canSupervise({ role: "operations-manager" })).toBe(true);
    expect(canSupervise({ role: "support" })).toBe(false);
    expect(canHandleTickets({ role: "support" })).toBe(true);
    expect(canHandleTickets({ role: "warehouse" })).toBe(false);
    expect(canDeliver({ role: "delivery" })).toBe(true);
    expect(canDeliver({ role: "warehouse" })).toBe(false);
  });

  it("treats high and urgent as high priority", () => {
    expect(isHighPriority("urgent")).toBe(true);
    expect(isHighPriority("high")).toBe(true);
    expect(isHighPriority("medium")).toBe(false);
  });
});
