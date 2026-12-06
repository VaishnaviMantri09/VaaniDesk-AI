import { describe, expect, it } from "vitest";

import { type ISODateTime, LANGUAGE_CODES, type RecordRef } from "@/lib/domain/common";
import { isOpenTicket } from "@/lib/domain/tickets";
import { isUnresolvedEscalation } from "@/lib/domain/supervisor";
import { toEpochMs } from "@/lib/domain/time";
import { canDeliver, canHandleTickets, canSupervise } from "@/lib/domain/workspace";
import { assistantSessions } from "@/lib/mock/assistant-sessions";
import { SAMPLE_NOW } from "@/lib/mock/clock";
import { customers } from "@/lib/mock/customers";
import { dispatches } from "@/lib/mock/dispatches";
import { escalations } from "@/lib/mock/escalations";
import { knowledgeArticles } from "@/lib/mock/knowledge";
import { products } from "@/lib/mock/products";
import { tickets } from "@/lib/mock/tickets";
import { CURRENT_MEMBER_ID, teamMembers, workspace } from "@/lib/mock/workspace";

/** IST timestamps only: "YYYY-MM-DDTHH:MM:SS+05:30". */
const IST_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30$/;
const DEVANAGARI = /[ऀ-ॿ]/;

const byId = <T extends { id: string }>(records: readonly T[]) => new Map(records.map((r) => [r.id, r]));
const membersById = byId(teamMembers);
const customersById = byId(customers);
const productsById = byId(products);
const dispatchesById = byId(dispatches);
const ticketsById = byId(tickets);
const articlesById = byId(knowledgeArticles);
const sessionsById = byId(assistantSessions);
const escalationsById = byId(escalations);

function resolve(ref: RecordRef) {
  switch (ref.kind) {
    case "product":
      return productsById.get(ref.id);
    case "dispatch":
      return dispatchesById.get(ref.id);
    case "ticket":
      return ticketsById.get(ref.id);
    case "knowledge":
      return articlesById.get(ref.id);
    case "assistant-session":
      return sessionsById.get(ref.id);
    case "escalation":
      return escalationsById.get(ref.id);
  }
}

const atOrBefore = (a: ISODateTime, b: ISODateTime) => toEpochMs(a) <= toEpochMs(b);
const allMessages = assistantSessions.flatMap((s) => s.messages);
const allActions = allMessages.flatMap((m) => (m.action ? [m.action] : []));

describe("dataset size", () => {
  it("has the designed number of records", () => {
    expect({
      teamMembers: teamMembers.length,
      customers: customers.length,
      products: products.length,
      dispatches: dispatches.length,
      tickets: tickets.length,
      knowledgeArticles: knowledgeArticles.length,
      assistantSessions: assistantSessions.length,
      escalations: escalations.length,
    }).toEqual({
      teamMembers: 8,
      customers: 10,
      products: 24,
      dispatches: 14,
      tickets: 12,
      knowledgeArticles: 8,
      assistantSessions: 6,
      escalations: 5,
    });
  });
});

describe("IDs", () => {
  const collections: [string, readonly { id: string }[], RegExp][] = [
    ["team members", teamMembers, /^TM-\d{2}$/],
    ["customers", customers, /^CUS-\d{3}$/],
    ["products", products, /^PRD-\d{3}$/],
    ["dispatches", dispatches, /^DSP-\d{4}$/],
    ["tickets", tickets, /^TKT-\d{4}$/],
    ["knowledge articles", knowledgeArticles, /^KB-\d{3}$/],
    ["assistant sessions", assistantSessions, /^SES-\d{4}$/],
    ["escalations", escalations, /^ESC-\d{4}$/],
  ];

  it.each(collections)("%s have unique, well-formed IDs", (_name, records, pattern) => {
    const ids = records.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(pattern);
  });

  it("has unique SKUs, order references and message IDs", () => {
    const skus = products.map((p) => p.sku);
    const orderRefs = dispatches.map((d) => d.orderRef);
    const messageIds = allMessages.map((m) => m.id);
    expect(new Set(skus).size).toBe(skus.length);
    expect(new Set(orderRefs).size).toBe(orderRefs.length);
    expect(new Set(messageIds).size).toBe(messageIds.length);
    for (const session of assistantSessions) {
      for (const message of session.messages) expect(message.id.startsWith(`${session.id}-`)).toBe(true);
    }
  });
});

describe("timestamps", () => {
  const past: [string, ISODateTime][] = [
    ...products.map((p): [string, ISODateTime] => [`${p.id}.updatedAt`, p.updatedAt]),
    ...dispatches.flatMap((d) =>
      [
        ["createdAt", d.createdAt],
        ["dispatchedAt", d.dispatchedAt],
        ["deliveredAt", d.deliveredAt],
        ["updatedAt", d.updatedAt],
      ]
        .filter((entry): entry is [string, string] => entry[1] !== null)
        .map(([field, value]): [string, ISODateTime] => [`${d.id}.${field}`, value]),
    ),
    ...tickets.flatMap((t): [string, ISODateTime][] => [
      [`${t.id}.createdAt`, t.createdAt],
      [`${t.id}.updatedAt`, t.updatedAt],
      ...(t.resolvedAt ? ([[`${t.id}.resolvedAt`, t.resolvedAt]] as [string, ISODateTime][]) : []),
    ]),
    ...knowledgeArticles.map((a): [string, ISODateTime] => [`${a.id}.updatedAt`, a.updatedAt]),
    ...assistantSessions.flatMap((s): [string, ISODateTime][] => [
      [`${s.id}.startedAt`, s.startedAt],
      [`${s.id}.endedAt`, s.endedAt],
      ...s.messages.map((m): [string, ISODateTime] => [`${m.id}.at`, m.at]),
    ]),
    ...escalations.flatMap((e): [string, ISODateTime][] => [
      [`${e.id}.createdAt`, e.createdAt],
      [`${e.id}.updatedAt`, e.updatedAt],
      ...(e.closedAt ? ([[`${e.id}.closedAt`, e.closedAt]] as [string, ISODateTime][]) : []),
    ]),
  ];
  const planned: [string, ISODateTime][] = dispatches.flatMap((d): [string, ISODateTime][] => [
    [`${d.id}.scheduledFor`, d.scheduledFor],
    [`${d.id}.expectedBy`, d.expectedBy],
  ]);

  it("are valid IST timestamps", () => {
    expect(SAMPLE_NOW).toMatch(IST_TIMESTAMP);
    for (const [field, value] of [...past, ...planned]) {
      expect(value, field).toMatch(IST_TIMESTAMP);
      expect(() => toEpochMs(value), field).not.toThrow();
    }
  });

  it("never place recorded events after the sample clock", () => {
    for (const [field, value] of past) expect(atOrBefore(value, SAMPLE_NOW), field).toBe(true);
  });

  it("are ordered within each record", () => {
    for (const d of dispatches) {
      expect(atOrBefore(d.createdAt, d.scheduledFor), d.id).toBe(true);
      expect(atOrBefore(d.scheduledFor, d.expectedBy), d.id).toBe(true);
      expect(atOrBefore(d.createdAt, d.updatedAt), d.id).toBe(true);
      if (d.dispatchedAt) expect(atOrBefore(d.createdAt, d.dispatchedAt) && atOrBefore(d.dispatchedAt, d.updatedAt), d.id).toBe(true);
      if (d.deliveredAt) {
        expect(d.dispatchedAt, d.id).not.toBeNull();
        expect(atOrBefore(d.dispatchedAt!, d.deliveredAt) && atOrBefore(d.deliveredAt, d.updatedAt), d.id).toBe(true);
      }
    }
    for (const t of tickets) {
      expect(atOrBefore(t.createdAt, t.updatedAt), t.id).toBe(true);
      if (t.resolvedAt) expect(atOrBefore(t.createdAt, t.resolvedAt) && atOrBefore(t.resolvedAt, t.updatedAt), t.id).toBe(true);
    }
    for (const e of escalations) {
      expect(atOrBefore(e.createdAt, e.updatedAt), e.id).toBe(true);
      if (e.closedAt) expect(atOrBefore(e.createdAt, e.closedAt) && atOrBefore(e.closedAt, e.updatedAt), e.id).toBe(true);
    }
    for (const s of assistantSessions) {
      expect(atOrBefore(s.startedAt, s.endedAt), s.id).toBe(true);
      let previous = s.startedAt;
      for (const m of s.messages) {
        expect(atOrBefore(previous, m.at), m.id).toBe(true);
        previous = m.at;
      }
      expect(atOrBefore(previous, s.endedAt), s.id).toBe(true);
    }
  });
});

describe("statuses agree with timestamps", () => {
  it("dispatch lifecycle", () => {
    for (const d of dispatches) {
      if (d.status === "scheduled" || d.status === "packed" || d.status === "cancelled") {
        expect([d.dispatchedAt, d.deliveredAt], d.id).toEqual([null, null]);
      }
      if (d.status === "in-transit") {
        expect(d.dispatchedAt, d.id).not.toBeNull();
        expect(d.deliveredAt, d.id).toBeNull();
      }
      if (d.status === "delivered") expect(d.deliveredAt, d.id).not.toBeNull();
      if (d.status === "in-transit" || d.status === "delivered") expect(d.assigneeId, d.id).not.toBeNull();
    }
  });

  it("ticket resolution", () => {
    for (const t of tickets) expect(t.resolvedAt === null, t.id).toBe(isOpenTicket(t));
  });

  it("escalation closure", () => {
    for (const e of escalations) {
      const open = isUnresolvedEscalation(e);
      expect(e.closedAt === null, e.id).toBe(open);
      expect(e.resolutionNote === null, e.id).toBe(open);
    }
  });
});

describe("relationships", () => {
  it("the current member and every team member belong to the workspace's languages", () => {
    expect(membersById.has(CURRENT_MEMBER_ID)).toBe(true);
    for (const m of teamMembers) for (const l of m.languages) expect(workspace.languages).toContain(l);
  });

  it("dispatches point to real customers, products and delivery staff", () => {
    for (const d of dispatches) {
      const customer = customersById.get(d.customerId);
      expect(customer, d.id).toBeDefined();
      expect(d.destination, d.id).toEqual({ city: customer!.city, state: customer!.state });
      expect(d.items.length, d.id).toBeGreaterThan(0);
      expect(new Set(d.items.map((i) => i.productId)).size, `${d.id} repeats a product`).toBe(d.items.length);
      for (const item of d.items) {
        expect(productsById.has(item.productId), `${d.id} → ${item.productId}`).toBe(true);
        expect(Number.isInteger(item.quantity) && item.quantity > 0, `${d.id} quantity`).toBe(true);
      }
      if (d.assigneeId !== null) {
        const member = membersById.get(d.assigneeId);
        expect(member && canDeliver(member), `${d.id} → ${d.assigneeId}`).toBe(true);
      }
    }
  });

  it("tickets point to real customers, staff who handle tickets, and that customer's records", () => {
    for (const t of tickets) {
      expect(customersById.has(t.customerId), t.id).toBe(true);
      if (t.assigneeId !== null) {
        const member = membersById.get(t.assigneeId);
        expect(member && canHandleTickets(member), `${t.id} → ${t.assigneeId}`).toBe(true);
      }
      for (const ref of t.related) {
        expect(["product", "dispatch"], `${t.id} related kind`).toContain(ref.kind);
        const record = resolve(ref);
        expect(record, `${t.id} → ${ref.id}`).toBeDefined();
        if (ref.kind === "dispatch") {
          const dispatch = dispatchesById.get(ref.id)!;
          expect(dispatch.customerId, `${t.id} → ${ref.id} customer`).toBe(t.customerId);
          expect(atOrBefore(dispatch.createdAt, t.updatedAt), `${t.id} → ${ref.id} timing`).toBe(true);
        }
      }
    }
  });

  it("tickets logged through the voice assistant come from a recorded ticket draft", () => {
    const drafted = new Set(
      allActions.filter((a) => a.kind === "ticket-draft").flatMap((a) => a.refs.map((r) => r.id)),
    );
    for (const t of tickets.filter((t) => t.channel === "voice-assistant")) expect(drafted.has(t.id), t.id).toBe(true);
  });

  it("knowledge articles have real owners", () => {
    for (const a of knowledgeArticles) expect(membersById.has(a.ownerId), a.id).toBe(true);
  });

  it("assistant sessions point to real members and every action reference resolves", () => {
    for (const s of assistantSessions) {
      expect(membersById.has(s.memberId), s.id).toBe(true);
      for (const m of s.messages) {
        for (const ref of m.action?.refs ?? []) expect(resolve(ref), `${m.id} → ${ref.id}`).toBeDefined();
      }
    }
  });

  it("escalated sessions contain an escalation action raised by the assistant", () => {
    for (const s of assistantSessions) {
      const escalationActions = s.messages.filter((m) => m.action?.kind === "escalation");
      expect(escalationActions.length > 0, s.id).toBe(s.outcome === "escalated");
      for (const m of escalationActions) {
        for (const ref of m.action!.refs) {
          expect(ref.kind, m.id).toBe("escalation");
          const escalation = escalationsById.get(ref.id as `ESC-${string}`)!;
          expect(escalation.raisedBy, m.id).toEqual({ kind: "assistant" });
          expect(atOrBefore(m.at, escalation.createdAt), `${m.id} precedes ${ref.id}`).toBe(true);
        }
      }
    }
  });

  it("escalations point to real sources, raisers and supervisors", () => {
    for (const e of escalations) {
      const source = resolve(e.source);
      expect(source, `${e.id} → ${e.source.id}`).toBeDefined();
      const sourceCreated = "startedAt" in source! ? source.startedAt : (source as { createdAt: ISODateTime }).createdAt;
      expect(atOrBefore(sourceCreated, e.createdAt), `${e.id} after its source`).toBe(true);
      const supervisor = membersById.get(e.supervisorId);
      expect(supervisor && canSupervise(supervisor), `${e.id} → ${e.supervisorId}`).toBe(true);
      if (e.raisedBy.kind === "member") expect(membersById.has(e.raisedBy.id), e.id).toBe(true);
    }
  });
});

describe("quantities", () => {
  it("stock figures are non-negative integers with a positive reorder level", () => {
    for (const p of products) {
      expect(Number.isInteger(p.availableQty) && p.availableQty >= 0, p.id).toBe(true);
      expect(Number.isInteger(p.reorderLevel) && p.reorderLevel > 0, p.id).toBe(true);
    }
  });
});

describe("languages", () => {
  it("only uses supported languages", () => {
    const used = [
      ...customers.map((c) => c.preferredLanguage),
      ...tickets.map((t) => t.language),
      ...knowledgeArticles.map((a) => a.language),
      ...assistantSessions.map((s) => s.language),
      ...allMessages.map((m) => m.language),
    ];
    for (const language of used) {
      expect(LANGUAGE_CODES).toContain(language);
      expect(workspace.languages).toContain(language);
    }
  });

  it("non-English messages are in Devanagari with an English translation", () => {
    for (const s of assistantSessions) {
      expect(s.messages[0]?.language, `${s.id} primary language`).toBe(s.language);
      for (const m of s.messages) {
        const english = m.language === "en-IN";
        expect(m.translation === null, m.id).toBe(english);
        expect(DEVANAGARI.test(m.text), m.id).toBe(!english);
      }
    }
  });
});

describe("honest simulation", () => {
  it("marks every assistant action as simulated", () => {
    expect(allActions.length).toBeGreaterThan(0);
    for (const action of allActions) expect(action.execution).toBe("simulated");
  });
});

describe("fictional data hygiene", () => {
  const everything = JSON.stringify({
    workspace,
    teamMembers,
    customers,
    products,
    dispatches,
    tickets,
    knowledgeArticles,
    assistantSessions,
    escalations,
  });

  it.each([
    ["email addresses", /[\w.+-]+@[\w-]+\.[\w.]+/],
    ["Indian mobile numbers", /(?<!\d)(?:\+91[\s-]?)?[6-9]\d{9}(?!\d)/],
    ["GST numbers", /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/],
    ["PIN codes", /(?<![\d-])\d{6}(?![\d-])/],
    ["URLs", /https?:\/\//],
  ])("contains no %s", (_label, pattern) => {
    expect(everything).not.toMatch(pattern);
  });
});
