import { describe, expect, it } from "vitest";

import { getSession, listSessions } from "@/lib/data/assistant";
import { getCustomer, listCustomers } from "@/lib/data/customers";
import { getDispatch, getDispatchDetail, listDispatches } from "@/lib/data/dispatches";
import { getProduct, getProductDetail, listProducts } from "@/lib/data/inventory";
import { getArticle, getArticleDetail, listArticles } from "@/lib/data/knowledge";
import { getDataSnapshot } from "@/lib/data/sample";
import { getEscalation, getEscalationDetail, listEscalations } from "@/lib/data/supervisor";
import { getTicket, getTicketDetail, listTickets } from "@/lib/data/tickets";
import { getCurrentMember, getTeamMember, getWorkspace, listTeamMembers } from "@/lib/data/workspace";
import { applyDispatchChanges, recordDispatchChange } from "@/lib/domain/dispatches";
import { applyStockAdjustments, recordStockAdjustment } from "@/lib/domain/inventory";
import { applyEscalationDecisions, recordEscalationDecision } from "@/lib/domain/supervisor";
import { applyTicketUpdates, recordTicketStatusChange } from "@/lib/domain/tickets";
import { assistantSessions } from "@/lib/mock/assistant-sessions";
import { SAMPLE_NOW } from "@/lib/mock/clock";
import { customers } from "@/lib/mock/customers";
import { dispatches } from "@/lib/mock/dispatches";
import { escalations } from "@/lib/mock/escalations";
import { knowledgeArticles } from "@/lib/mock/knowledge";
import { products } from "@/lib/mock/products";
import { tickets } from "@/lib/mock/tickets";
import { teamMembers, workspace } from "@/lib/mock/workspace";

type Resource = {
  name: string;
  source: readonly { id: string }[];
  list: () => Promise<{ id: string }[]>;
  get: (id: never) => Promise<{ id: string } | null>;
  unknownId: string;
};

const resources: Resource[] = [
  { name: "team members", source: teamMembers, list: listTeamMembers, get: getTeamMember, unknownId: "TM-99" },
  { name: "customers", source: customers, list: listCustomers, get: getCustomer, unknownId: "CUS-999" },
  { name: "products", source: products, list: listProducts, get: getProduct, unknownId: "PRD-999" },
  { name: "dispatches", source: dispatches, list: listDispatches, get: getDispatch, unknownId: "DSP-9999" },
  { name: "tickets", source: tickets, list: listTickets, get: getTicket, unknownId: "TKT-9999" },
  { name: "knowledge articles", source: knowledgeArticles, list: listArticles, get: getArticle, unknownId: "KB-999" },
  { name: "assistant sessions", source: assistantSessions, list: listSessions, get: getSession, unknownId: "SES-9999" },
  { name: "escalations", source: escalations, list: listEscalations, get: getEscalation, unknownId: "ESC-9999" },
];

/** Mutates every level of a value: top-level fields, nested objects and arrays. */
function vandalize(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(vandalize);
    value.push("vandalized");
  } else if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if (nested !== null && typeof nested === "object") vandalize(nested);
      else (value as Record<string, unknown>)[key] = "vandalized";
    }
  }
}

describe.each(resources)("$name", ({ source, list, get, unknownId }) => {
  it("lists every record with the source values", async () => {
    expect(await list()).toEqual(source);
  });

  it("returns a fresh copy on every call", async () => {
    const first = await list();
    expect(first).not.toBe(source);
    expect(first[0]).not.toBe(source[0]);
    expect(await list()).not.toBe(first);
  });

  it("is unaffected by callers mutating returned lists and records, at any depth", async () => {
    const snapshot = structuredClone(source);
    vandalize(await list());
    const one = await get(source[0].id as never);
    vandalize(one);
    expect(source).toEqual(snapshot);
    expect(await list()).toEqual(snapshot);
    expect(await get(source[0].id as never)).toEqual(snapshot[0]);
  });

  it("gets a record by ID and returns null for unknown IDs", async () => {
    for (const record of source) expect(await get(record.id as never)).toEqual(record);
    expect(await get(unknownId as never)).toBeNull();
  });

  it("returns JSON-compatible data (safe for client props and future API responses)", async () => {
    const data = await list();
    expect(JSON.parse(JSON.stringify(data))).toStrictEqual(data);
  });
});

describe("workspace and snapshot", () => {
  it("returns a copy of the workspace", async () => {
    const result = await getWorkspace();
    expect(result).toEqual(workspace);
    expect(result).not.toBe(workspace);
  });

  it("identifies the sample signed-in member as the owner", async () => {
    const member = await getCurrentMember();
    expect(member).toMatchObject({ id: "TM-01", name: "Priya Sharma", role: "owner", initials: "PS" });
    member.name = "vandalized";
    expect((await getCurrentMember()).name).toBe("Priya Sharma");
  });

  it("describes the data as a sample snapshot at the fixed clock", async () => {
    expect(await getDataSnapshot()).toEqual({ source: "sample", asOf: SAMPLE_NOW });
  });
});

describe("product detail", () => {
  it("returns null for unknown products", async () => {
    expect(await getProductDetail("PRD-999")).toBeNull();
  });

  it("pairs a product with the active dispatches and open tickets that involve it", async () => {
    const detail = await getProductDetail("PRD-001");
    expect(detail?.product).toEqual(products.find((p) => p.id === "PRD-001"));
    expect(detail?.activity.dispatches.map((d) => [d.dispatchId, d.status, d.quantity, d.delayed, d.customer])).toEqual([
      ["DSP-1043", "scheduled", 30, true, "Bhosale Electrical Works, Pune"],
    ]);
    expect(detail?.activity.tickets.map((t) => [t.ticketId, t.status, t.priority])).toEqual([["TKT-2041", "open", "urgent"]]);
  });

  it("leaves out delivered dispatches and resolved tickets", async () => {
    // PRD-005 is on DSP-1036 (delivered), DSP-1046 (packed) and DSP-1048 (in transit); TKT-2051 about it is resolved.
    const detail = await getProductDetail("PRD-005");
    // Soonest due first: DSP-1048 by 1 Dec 16:00, DSP-1046 by 2 Dec 13:00.
    expect(detail?.activity.dispatches.map((d) => [d.dispatchId, d.quantity, d.delayed])).toEqual([
      ["DSP-1048", 300, false],
      ["DSP-1046", 150, false],
    ]);
    expect(detail?.activity.tickets).toEqual([]);
  });

  it("returns empty lists for a product nothing refers to", async () => {
    expect((await getProductDetail("PRD-010"))?.activity).toEqual({ dispatches: [], tickets: [] });
  });

  it("returns a JSON-compatible copy that callers cannot use to change the sample records", async () => {
    const snapshot = structuredClone(products);
    const detail = await getProductDetail("PRD-001");
    expect(JSON.parse(JSON.stringify(detail))).toStrictEqual(detail);
    vandalize(detail);
    expect(products).toEqual(snapshot);
    expect((await getProductDetail("PRD-001"))?.product).toEqual(snapshot[0]);
  });
});

describe("simulated adjustments never reach the data layer", () => {
  it("leaves listProducts and getProduct returning the sample figures after adjustments are applied", async () => {
    const listed = await listProducts();
    const result = recordStockAdjustment(listed, [], { productId: "PRD-001", type: "received", quantity: "100", reason: "Test" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const adjusted = applyStockAdjustments(listed, result.ledger);
    expect(adjusted.find((p) => p.id === "PRD-001")?.availableQty).toBe(100);
    expect(await listProducts()).toEqual(products);
    expect((await getProduct("PRD-001"))?.availableQty).toBe(0);
  });
});

describe("dispatch detail", () => {
  it("returns null for unknown dispatches", async () => {
    expect(await getDispatchDetail("DSP-9999")).toBeNull();
  });

  it("pairs a dispatch with its customer, line products, assignee and the records that refer to it", async () => {
    const detail = await getDispatchDetail("DSP-1043");
    expect(detail?.dispatch).toEqual(dispatches.find((d) => d.id === "DSP-1043"));
    expect(detail?.customer).toEqual(customers.find((c) => c.id === "CUS-002"));
    expect(detail?.products).toEqual(["PRD-001", "PRD-002"].map((id) => products.find((p) => p.id === id))); // line order
    expect(detail?.assignee).toMatchObject({ id: "TM-04", name: "Ganesh Pawar", role: "delivery" });
    expect(detail?.tickets.map((t) => t.id)).toEqual(["TKT-2041"]);
    expect(detail?.escalations.map((e) => e.id)).toEqual(["ESC-0031"]);
  });

  it("handles a cancelled dispatch with no assignee", async () => {
    const detail = await getDispatchDetail("DSP-1038");
    expect(detail?.dispatch.status).toBe("cancelled");
    expect(detail?.assignee).toBeNull();
    expect(detail?.tickets.map((t) => t.id)).toEqual(["TKT-2049"]);
    expect(detail?.escalations).toEqual([]);
  });

  it("finds every ticket that refers to a dispatch", async () => {
    expect((await getDispatchDetail("DSP-1037"))?.tickets.map((t) => t.id)).toEqual(["TKT-2043", "TKT-2050"]);
    expect((await getDispatchDetail("DSP-1049"))?.tickets).toEqual([]);
  });

  it("returns a JSON-compatible copy that callers cannot use to change the sample records", async () => {
    const snapshot = structuredClone({ dispatches, customers, products, teamMembers, tickets, escalations });
    const detail = await getDispatchDetail("DSP-1043");
    expect(JSON.parse(JSON.stringify(detail))).toStrictEqual(detail);
    vandalize(detail);
    expect({ dispatches, customers, products, teamMembers, tickets, escalations }).toEqual(snapshot);
    expect((await getDispatchDetail("DSP-1043"))?.dispatch).toEqual(snapshot.dispatches.find((d) => d.id === "DSP-1043"));
  });
});

describe("product detail: dispatch records for session-adjusted active dispatches", () => {
  it("includes every dispatch that carries the product, in any status, with their customers", async () => {
    const detail = await getProductDetail("PRD-005");
    expect(detail?.dispatchRecords.dispatches.map((d) => [d.id, d.status])).toEqual([
      ["DSP-1036", "delivered"],
      ["DSP-1046", "packed"],
      ["DSP-1048", "in-transit"],
    ]);
    expect(detail?.dispatchRecords.customers.map((c) => c.id).sort()).toEqual(["CUS-003", "CUS-006", "CUS-009"]);
    expect((await getProductDetail("PRD-010"))?.dispatchRecords).toEqual({ dispatches: [], customers: [] });
  });
});

describe("simulated status changes never reach the data layer", () => {
  it("leaves listDispatches and getDispatch returning the sample records after changes are applied", async () => {
    const listed = await listDispatches();
    const result = recordDispatchChange(listed, [], { dispatchId: "DSP-1048", target: "delivered", reason: "" }, {
      members: await listTeamMembers(),
      effectiveAt: SAMPLE_NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(applyDispatchChanges(listed, result.ledger).find((d) => d.id === "DSP-1048")?.status).toBe("delivered");
    expect(await listDispatches()).toEqual(dispatches);
    expect((await getDispatch("DSP-1048"))?.status).toBe("in-transit");
    expect((await getDispatchDetail("DSP-1048"))?.dispatch.status).toBe("in-transit");
  });
});

describe("ticket detail", () => {
  it("returns null for unknown tickets", async () => {
    expect(await getTicketDetail("TKT-9999")).toBeNull();
  });

  it("pairs a ticket with its customer, related dispatches and products, and its escalations", async () => {
    const detail = await getTicketDetail("TKT-2041");
    expect(detail?.ticket).toEqual(tickets.find((t) => t.id === "TKT-2041"));
    expect(detail?.customer).toEqual(customers.find((c) => c.id === "CUS-002"));
    expect(detail?.dispatches).toEqual([dispatches.find((d) => d.id === "DSP-1043")]);
    expect(detail?.products).toEqual([products.find((p) => p.id === "PRD-001")]);
    expect(detail?.escalations.map((e) => [e.id, e.status])).toEqual([["ESC-0032", "acknowledged"]]);
    expect(detail?.origin).toBeNull();
  });

  it("keeps the ticket's related order and every escalation status", async () => {
    const detail = await getTicketDetail("TKT-2043");
    expect([...(detail?.dispatches ?? []), ...(detail?.products ?? [])].map((r) => r.id)).toEqual(["DSP-1037", "PRD-007"]);
    expect(detail?.escalations).toEqual([]);
    expect((await getTicketDetail("TKT-2051"))?.escalations.map((e) => [e.id, e.status])).toEqual([["ESC-0029", "resolved"]]);
  });

  it("names the assistant conversation a voice-assistant ticket was drafted in", async () => {
    const detail = await getTicketDetail("TKT-2048");
    expect(detail?.ticket.channel).toBe("voice-assistant");
    expect(detail?.origin).toMatchObject({ sessionId: "SES-0103", summary: expect.stringContaining("TKT-2048") });
    for (const t of tickets.filter((t) => t.channel !== "voice-assistant")) expect((await getTicketDetail(t.id))?.origin, t.id).toBeNull();
  });

  it("returns a JSON-compatible copy that callers cannot use to change the sample records", async () => {
    const snapshot = structuredClone({ tickets, customers, dispatches, products, escalations, assistantSessions });
    const detail = await getTicketDetail("TKT-2048");
    expect(JSON.parse(JSON.stringify(detail))).toStrictEqual(detail);
    vandalize(detail);
    expect({ tickets, customers, dispatches, products, escalations, assistantSessions }).toEqual(snapshot);
  });
});

describe("product detail: ticket records for session-adjusted tickets", () => {
  it("includes every ticket that mentions the product, in any status, with their customers", async () => {
    const detail = await getProductDetail("PRD-005");
    expect(detail?.ticketRecords.tickets.map((t) => [t.id, t.status])).toEqual([["TKT-2051", "resolved"]]);
    expect(detail?.ticketRecords.customers.map((c) => c.id)).toEqual([tickets.find((t) => t.id === "TKT-2051")!.customerId]);
    expect((await getProductDetail("PRD-007"))?.ticketRecords.tickets.map((t) => t.id)).toEqual(["TKT-2043", "TKT-2046"]);
    expect((await getProductDetail("PRD-010"))?.ticketRecords).toEqual({ tickets: [], customers: [] });
  });
});

describe("simulated ticket updates never reach the data layer", () => {
  it("leaves listTickets, getTicket and getTicketDetail returning the sample records after updates are applied", async () => {
    const listed = await listTickets();
    const result = recordTicketStatusChange(listed, [], { ticketId: "TKT-2042", target: "resolved", note: "Shared the ETA" }, {
      members: await listTeamMembers(),
      escalations: await listEscalations(),
      effectiveAt: SAMPLE_NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(applyTicketUpdates(listed, result.ledger).find((t) => t.id === "TKT-2042")?.status).toBe("resolved");
    expect(await listTickets()).toEqual(tickets);
    expect((await getTicket("TKT-2042"))?.status).toBe("in-progress");
    expect((await getTicketDetail("TKT-2042"))?.ticket.status).toBe("in-progress");
    expect(await listEscalations()).toEqual(escalations);
  });
});

describe("escalation detail", () => {
  it("returns null for unknown escalations", async () => {
    expect(await getEscalationDetail("ESC-9999")).toBeNull();
  });

  it("pairs a ticket escalation with its ticket, the ticket's customer and every escalation from the ticket", async () => {
    const detail = await getEscalationDetail("ESC-0032");
    expect(detail?.escalation).toEqual(escalations.find((e) => e.id === "ESC-0032"));
    expect(detail?.source).toEqual({
      kind: "ticket",
      id: "TKT-2041",
      ticket: tickets.find((t) => t.id === "TKT-2041"),
      customer: customers.find((c) => c.id === "CUS-002"),
    });
    expect(detail?.siblings.map((e) => e.id)).toEqual(["ESC-0032"]);
    expect((await getEscalationDetail("ESC-0029"))?.source).toMatchObject({ kind: "ticket", id: "TKT-2051", ticket: { status: "resolved" } });
  });

  it("pairs a dispatch escalation with its dispatch and customer", async () => {
    const detail = await getEscalationDetail("ESC-0031");
    expect(detail?.source).toEqual({
      kind: "dispatch",
      id: "DSP-1043",
      dispatch: dispatches.find((d) => d.id === "DSP-1043"),
      customer: customers.find((c) => c.id === "CUS-002"),
    });
    expect(detail?.siblings.map((e) => e.id)).toEqual(["ESC-0031"]);
  });

  it("pairs a conversation escalation with the conversation's summary only", async () => {
    const detail = await getEscalationDetail("ESC-0030");
    const session = assistantSessions.find((s) => s.id === "SES-0102")!;
    expect(detail?.source).toEqual({
      kind: "assistant-session",
      id: "SES-0102",
      session: { id: session.id, title: session.title, language: session.language, startedAt: session.startedAt, memberId: session.memberId, outcome: session.outcome },
    });
  });

  it("returns a JSON-compatible copy that callers cannot use to change the sample records", async () => {
    const snapshot = structuredClone({ escalations, tickets, dispatches, customers, assistantSessions });
    for (const id of ["ESC-0029", "ESC-0030", "ESC-0031", "ESC-0032", "ESC-0033"] as const) {
      const detail = await getEscalationDetail(id);
      expect(JSON.parse(JSON.stringify(detail))).toStrictEqual(detail);
      vandalize(detail);
    }
    expect({ escalations, tickets, dispatches, customers, assistantSessions }).toEqual(snapshot);
  });
});

describe("simulated escalation decisions never reach the data layer", () => {
  it("leaves listEscalations, getEscalation and getEscalationDetail returning the sample records after decisions are applied", async () => {
    const listed = await listEscalations();
    const team = (await listTeamMembers()).map(({ id, name, role }) => ({ id, name, role }));
    const result = recordEscalationDecision(listed, [], { escalationId: "ESC-0032", target: "resolved", note: "Redelivered" }, {
      members: team,
      actorId: "TM-01",
      effectiveAt: SAMPLE_NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(applyEscalationDecisions(listed, result.ledger).find((e) => e.id === "ESC-0032")?.status).toBe("resolved");
    expect(await listEscalations()).toEqual(escalations);
    expect((await getEscalation("ESC-0032"))?.status).toBe("acknowledged");
    expect((await getEscalationDetail("ESC-0032"))?.escalation.status).toBe("acknowledged");
    expect(await listTickets()).toEqual(tickets);
  });
});

describe("knowledge article detail", () => {
  const ALL = ["KB-001", "KB-002", "KB-003", "KB-004", "KB-005", "KB-006", "KB-007", "KB-008"] as const;

  it("returns null for unknown articles", async () => {
    expect(await getArticleDetail("KB-999")).toBeNull();
    expect(await getArticleDetail("KB-")).toBeNull();
  });

  it("pairs every article with its owner and the other SOPs in its category, in reading order", async () => {
    const details = await Promise.all(ALL.map((id) => getArticleDetail(id)));
    expect(details.map((d) => d?.article)).toEqual(ALL.map((id) => knowledgeArticles.find((a) => a.id === id)));
    expect(Object.fromEntries(details.map((d) => [d!.article.id, [d!.owner?.name, d!.owner?.role]]))).toEqual({
      "KB-001": ["Rahul Deshmukh", "operations-manager"],
      "KB-002": ["Rahul Deshmukh", "operations-manager"],
      "KB-003": ["Priya Sharma", "owner"],
      "KB-004": ["Sunil Jadhav", "warehouse"],
      "KB-005": ["Priya Sharma", "owner"],
      "KB-006": ["Rahul Deshmukh", "operations-manager"],
      "KB-007": ["Sunil Jadhav", "warehouse"],
      "KB-008": ["Priya Sharma", "owner"],
    });
    expect(Object.fromEntries(details.map((d) => [d!.article.id, d!.sameCategory.map((a) => a.id)]))).toEqual({
      "KB-001": ["KB-002"],
      "KB-002": ["KB-001"],
      "KB-003": [],
      "KB-004": [],
      "KB-005": ["KB-008"],
      "KB-006": [],
      "KB-007": [],
      "KB-008": ["KB-005"],
    });
    const kb005 = knowledgeArticles.find((a) => a.id === "KB-005")!;
    expect((await getArticleDetail("KB-008"))?.sameCategory).toEqual([{ id: kb005.id, title: kb005.title, summary: kb005.summary }]);
  });

  it("lists the recorded conversation that cites KB-003, and none for the other articles", async () => {
    const kb003 = await getArticleDetail("KB-003");
    expect(kb003?.citations.map((c) => [c.sessionId, c.messageId, c.actionKind, c.language])).toEqual([["SES-0105", "SES-0105-2", "knowledge-answer", "hi-IN"]]);
    for (const id of ALL.filter((x) => x !== "KB-003")) expect((await getArticleDetail(id))?.citations, id).toEqual([]);
  });

  it("returns a JSON-compatible copy that callers cannot use to change the sample records", async () => {
    const snapshot = structuredClone({ knowledgeArticles, assistantSessions, teamMembers });
    for (const id of ALL) {
      const detail = await getArticleDetail(id);
      expect(JSON.parse(JSON.stringify(detail))).toStrictEqual(detail);
      vandalize(detail);
    }
    expect({ knowledgeArticles, assistantSessions, teamMembers }).toEqual(snapshot);
    expect(await getArticleDetail("KB-003")).toMatchObject({ article: knowledgeArticles[2], owner: { id: "TM-01" } });
  });
});
