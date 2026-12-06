import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { generateStaticParams } from "@/app/(app)/tickets/[ticketId]/page";
import { DashboardLive } from "@/components/dashboard/dashboard-live";
import { DispatchRelatedRecords } from "@/components/dispatches/dispatch-related";
import { LiveProductRelatedRecords, ProductRelatedRecords } from "@/components/inventory/product-related-records";
import { describeSimulatedChanges, SimulatedChangesNotice } from "@/components/simulation/simulated-changes-notice";
import { SimulationSessionProvider, useSimulationSession } from "@/components/simulation/simulation-session";
import { TicketDetail, TicketRelatedRecords } from "@/components/tickets/ticket-detail";
import { TicketEscalations, TicketOriginPanel } from "@/components/tickets/ticket-related";
import {
  describeTicketEffects,
  TicketAssignChooseStep,
  TicketAssignReviewStep,
  TicketStatusChooseStep,
  TicketStatusReviewStep,
  TicketUpdateDoneStep,
} from "@/components/tickets/ticket-update-dialog";
import { TicketWorkspace } from "@/components/tickets/ticket-workspace";
import { buildSimulatedActivity } from "@/lib/activity";
import { listCustomers } from "@/lib/data/customers";
import { getDispatchDetail, listDispatches } from "@/lib/data/dispatches";
import { getProductDetail, listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { listEscalations } from "@/lib/data/supervisor";
import { getTicketDetail, listTickets } from "@/lib/data/tickets";
import { getCurrentMember, getWorkspace, listTeamMembers } from "@/lib/data/workspace";
import { type DispatchChangeLedger, recordDispatchChange } from "@/lib/domain/dispatches";
import { recordStockAdjustment, type StockAdjustmentLedger } from "@/lib/domain/inventory";
import {
  applyTicketUpdates,
  isOverdueTicket,
  OVERDUE_TICKET_LABEL,
  recordTicketAssignment,
  recordTicketNote,
  recordTicketStatusChange,
  type Ticket,
  ticketOwnerCandidates,
  type TicketStatus,
  ticketStatusOptions,
  type TicketUpdateLedger,
  validateTicketAssignment,
  validateTicketStatusChange,
} from "@/lib/domain/tickets";
import { formatDateTime } from "@/lib/format";

const [{ asOf: NOW }, tickets, customers, products, team, allEscalations, dispatches] = await Promise.all([
  getDataSnapshot(),
  listTickets(),
  listCustomers(),
  listProducts(),
  listTeamMembers(),
  listEscalations(),
  listDispatches(),
]);
const members = team.map(({ id, name, role, languages }) => ({ id, name, role, languages }));
const escalations = allEscalations.map(({ id, source, status }) => ({ id, source, status }));
const CONTEXT = { members, escalations, effectiveAt: NOW };
const byId = (id: string) => tickets.find((t) => t.id === id)!;

type Step = ["status", string, TicketStatus, string?] | ["assign", string, string, string?];
function updatesOf(...steps: Step[]): TicketUpdateLedger {
  let ledger: TicketUpdateLedger = [];
  for (const [kind, ticketId, value, note = ""] of steps) {
    const result =
      kind === "status"
        ? recordTicketStatusChange(tickets, ledger, { ticketId, target: value, note }, CONTEXT)
        : recordTicketAssignment(tickets, ledger, { ticketId, assigneeId: value, note }, CONTEXT);
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    ledger = result.ledger;
  }
  return ledger;
}

type Ledgers = { ticket?: TicketUpdateLedger; dispatch?: DispatchChangeLedger; stock?: StockAdjustmentLedger };
const render = (node: ReactNode, { ticket = [], dispatch = [], stock = [] }: Ledgers = {}) =>
  renderToStaticMarkup(
    <SimulationSessionProvider initialTicketLedger={ticket} initialDispatchLedger={dispatch} initialStockLedger={stock}>
      {node}
    </SimulationSessionProvider>,
  );

const ids = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]+)"`, "g"))].map((m) => m[1]);
/** Text of a fragment as a reader meets it: tags become spaces, entities decoded, whitespace collapsed. */
const text = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .replace(/\( /g, "(")
    .replace(/ \)/g, ")")
    .replace(/ ([.,:])/g, "$1")
    .trim();
const slice = (html: string, attr: string, end = "</tr>") => {
  const start = html.indexOf(attr);
  if (start < 0) throw new Error(`missing ${attr}`);
  return html.slice(start, html.indexOf(end, start));
};
const tableOnly = (html: string) => slice(html, "data-ticket-table", "</table>");

/** Claims a simulated feature must never make. */
const FALSE_CLAIMS = [/successfully saved/i, /\bsynced\b/i, /customer (was )?notified/i, /message sent/i, /email sent/i, /escalation (was )?(resolved|closed) by/i];

const QUEUE = ["TKT-2041", "TKT-2043", "TKT-2042", "TKT-2047", "TKT-2048", "TKT-2044", "TKT-2046", "TKT-2045", "TKT-2052", "TKT-2050", "TKT-2051", "TKT-2049"];

describe("ticket pages", () => {
  it("prerenders a page for every sample ticket", async () => {
    expect((await generateStaticParams()).map((p) => p.ticketId)).toEqual(tickets.map((t) => t.id));
    expect(tickets).toHaveLength(12);
  });
});

describe("ticket workspace", () => {
  const workspace = (ledgers: Ledgers = {}) =>
    render(
      <TicketWorkspace tickets={tickets} customers={customers} products={products} members={members} escalations={allEscalations} asOf={NOW} />,
      ledgers,
    );
  const html = workspace();

  it("shows only the title action, one filter row and the list: no summary cards, pills or Operations tabs", () => {
    expect(html).not.toContain("data-summary-card");
    expect(html).not.toContain("data-filter-pill");
    expect(html).not.toContain("data-operations-tabs");
    expect(html).toContain('data-new-ticket=""');
    for (const [label, control] of [["Search tickets", "input"], ["Status", "select"], ["Priority", "select"], ["Owner", "select"]] as const) {
      const id = html.match(new RegExp(`<label for="([^"]+)"[^>]*>${label}</label>`))?.[1];
      expect(id, label).toBeDefined();
      expect(html).toMatch(new RegExp(`<${control}[^>]*id="${id}"`));
    }
    // Every status filter is still offered, with Open > 24h folded into the status menu.
    for (const option of ["All statuses", "Unresolved", "Open", "In progress", "Waiting on customer", "Resolved", "Closed", OVERDUE_TICKET_LABEL]) {
      expect(text(html)).toContain(option);
    }
    expect(html).toContain('<option value="overdue">');
    expect(html).not.toMatch(/>Clear<\/button>/);
  });

  it("lists every ticket in queue order in both the table and the cards, without group headings", () => {
    expect(ids(html, "data-ticket-row")).toEqual(QUEUE);
    expect(ids(html, "data-ticket-card")).toEqual(QUEUE);
    expect(html).not.toContain("data-ticket-group");
    expect(html).toMatch(/<p role="status" data-result-count="" class="sr-only">Showing 12 of 12 tickets<\/p>/);
  });

  it("links every ticket to its own page", () => {
    for (const id of QUEUE) expect(tableOnly(html)).toContain(`href="/tickets/${id}"`);
  });

  it("offers a single primary action per row: Assign for unassigned open tickets, Update for assigned non-closed tickets, none for closed", () => {
    const table = tableOnly(html);
    const status = [...table.matchAll(/data-ticket-action="status" data-ticket-id="([^"]+)"/g)].map((m) => m[1]);
    const assign = [...table.matchAll(/data-ticket-action="assign" data-ticket-id="([^"]+)"/g)].map((m) => m[1]);
    expect(assign).toEqual(["TKT-2043", "TKT-2045"]);
    expect(status).toEqual(QUEUE.filter((id) => id !== "TKT-2050" && id !== "TKT-2043" && id !== "TKT-2045"));
    expect(text(slice(table, 'data-ticket-row="TKT-2043"'))).toContain("Assign an owner to TKT-2043");
    expect(text(slice(table, 'data-ticket-row="TKT-2041"'))).toContain("Update status of TKT-2041");
  });

  it("shows ticket ID, customer, issue, priority, status (with Open > 24h) and owner in each row", () => {
    const row = text(slice(tableOnly(html), 'data-ticket-row="TKT-2041"'));
    expect(row).toContain("TKT-2041 Bhosale Electrical Works Copper wire order not delivered Urgent Open Sneha Kulkarni");
    expect(row).not.toContain("Escalated");
    expect(text(slice(tableOnly(html), 'data-ticket-row="TKT-2046"'))).toContain("Open > 24h");
    expect(text(slice(tableOnly(html), 'data-ticket-row="TKT-2047"'))).toContain("Open > 24h");
    expect(text(slice(tableOnly(html), 'data-ticket-row="TKT-2041"'))).not.toContain("Open > 24h");
    expect(text(slice(tableOnly(html), 'data-ticket-row="TKT-2043"'))).toContain("Unassigned");
  });

  it("reorders rows and shows the updated status and owner from this tab's updates", () => {
    const ledger = updatesOf(["assign", "TKT-2043", "TM-07", "Speaks Hindi"], ["status", "TKT-2043", "resolved", "Replaced both panels"], ["status", "TKT-2049", "in-progress", "Failed again"]);
    const live = workspace({ ticket: ledger });
    expect(ids(live, "data-ticket-row")).toEqual([
      "TKT-2041", "TKT-2042", "TKT-2047", "TKT-2048", "TKT-2044", "TKT-2049", "TKT-2046", "TKT-2045",
      "TKT-2043", "TKT-2052", "TKT-2050", "TKT-2051",
    ]);
    const row = text(slice(tableOnly(live), 'data-ticket-row="TKT-2043"'));
    expect(row).toContain("Resolved");
    expect(row).toContain("Anjali Verma");
    expect(live).not.toContain("Simulated · sample");
    expect(text(live)).toContain("3 simulated ticket updates in this tab.");
    expect(live).toContain('data-ticket-updates="3"');
    for (const claim of FALSE_CLAIMS) expect(text(live)).not.toMatch(claim);
  });
});

describe("the shared simulated-changes notice", () => {
  it("names only the kinds present, as A, B and C", () => {
    expect(describeSimulatedChanges(0, 0, 0)).toBe("");
    expect(describeSimulatedChanges(2, 0)).toBe("2 simulated stock adjustments");
    expect(describeSimulatedChanges(2, 1)).toBe("2 simulated stock adjustments and 1 simulated dispatch status change");
    expect(describeSimulatedChanges(0, 0, 1)).toBe("1 simulated ticket update");
    expect(describeSimulatedChanges(0, 3, 2)).toBe("3 simulated dispatch status changes and 2 simulated ticket updates");
    expect(describeSimulatedChanges(1, 1, 1)).toBe("1 simulated stock adjustment, 1 simulated dispatch status change and 1 simulated ticket update");
  });

  it("counts the three ledgers separately and keeps the earlier wording while no ticket was updated", () => {
    const stock: StockAdjustmentLedger = (() => {
      const r = recordStockAdjustment(products, [], { productId: "PRD-001", type: "received", quantity: "10", reason: "Test" });
      if (!r.ok) throw new Error();
      return r.ledger;
    })();
    const withoutTickets = render(<SimulatedChangesNotice />, { stock });
    expect(text(withoutTickets)).toContain("no courier or customer was contacted: reloading");
    expect(withoutTickets).toContain('data-stock-adjustments="1" data-dispatch-changes="0" data-ticket-updates="0"');
    const all = render(<SimulatedChangesNotice />, { stock, ticket: updatesOf(["status", "TKT-2042", "waiting-on-customer"]) });
    expect(text(all)).toContain("1 simulated stock adjustment and 1 simulated ticket update in this tab.");
    expect(text(all)).toContain("no courier or customer was contacted or team member notified: reloading");
    expect(all).toContain('data-simulated-notice="2"');
  });

  it("renders nothing with all three ledgers empty, as before", () => {
    expect(render(<SimulatedChangesNotice />)).toBe("");
  });

  it("keeps the ledgers independent: a ticket update adds to the ticket count only", () => {
    let summary: ReturnType<typeof useSimulationSession> | null = null;
    function Probe() {
      summary = useSimulationSession();
      return null;
    }
    render(<Probe />, { ticket: updatesOf(["assign", "TKT-2045", "TM-06"], ["status", "TKT-2045", "in-progress"]) });
    expect(summary).toMatchObject({ stockAdjustments: 0, dispatchChanges: 0, ticketUpdates: 2 });
  });
});

describe("status dialog steps", () => {
  const choose = (id: string, draft = { target: null as TicketStatus | null, note: "" }, errors = {}, from: readonly Ticket[] = tickets) => {
    const ticket = from.find((t) => t.id === id)!;
    return renderToStaticMarkup(
      <TicketStatusChooseStep
        ticket={ticket}
        owner={members.find((m) => m.id === ticket.assigneeId)?.name ?? "Not assigned"}
        escalations={escalations.filter((e) => e.source.kind === "ticket" && e.source.id === id && ["pending", "acknowledged"].includes(e.status))}
        options={ticketStatusOptions(ticket, CONTEXT)}
        draft={draft}
        errors={errors}
        onChange={() => { }}
        onSubmit={() => { }}
        onCancel={() => { }}
      />,
    );
  };

  it("offers only allowed changes and explains each blocked one, naming the escalation that blocks resolving", () => {
    const html = choose("TKT-2041");
    expect(ids(html, "data-target")).toEqual(["in-progress", "waiting-on-customer"]);
    expect(ids(html, "data-blocked-action")).toEqual(["resolved", "closed"]);
    expect(text(slice(html, 'data-blocked-action="resolved"', "</li>"))).toContain(
      "Resolve ticket: Escalation ESC-0032 (acknowledged) is still awaiting a supervisor decision. This ticket can be resolved once it has been decided. Escalations are not changed here.",
    );
    expect(text(html)).toContain("Current status Open Escalated · ESC-0032 Priority Urgent Owner Sneha Kulkarni");
  });

  it("explains that an unassigned ticket needs an owner before any status change", () => {
    const html = choose("TKT-2043");
    expect(ids(html, "data-target")).toEqual([]);
    expect(text(html)).toContain("No status change is possible right now. The reasons are listed below.");
    expect(text(slice(html, 'data-blocked-action="in-progress"', "</li>"))).toContain("Assign an owner before marking it in progress.");
    expect(html).not.toContain("data-note-field");
  });

  it("asks for a required resolution note or reopening reason, and an optional note otherwise", () => {
    const resolving = choose("TKT-2042", { target: "resolved", note: "" });
    expect(text(resolving)).toContain("Resolution note Required.");
    expect(resolving).toContain('aria-required="true"');
    const reopening = choose("TKT-2049", { target: "in-progress", note: "" });
    expect(ids(reopening, "data-target")).toEqual(["in-progress", "closed"]);
    expect(text(reopening)).toContain("Reopen ticket The issue came back or was not solved. A reason is required.");
    expect(text(reopening)).toContain("Reason for reopening Required.");
    const optional = choose("TKT-2042", { target: "waiting-on-customer", note: "" });
    expect(text(optional)).toContain("Note (optional)");
    expect(optional).not.toContain("aria-required");
  });

  it("shows validation errors on their fields", () => {
    const result = validateTicketStatusChange(tickets, { ticketId: "TKT-2042", target: "resolved", note: " " }, CONTEXT);
    if (result.ok) throw new Error("expected errors");
    const html = choose("TKT-2042", { target: "resolved", note: " " }, result.errors);
    expect(text(html)).toContain("Error: Enter a resolution note: what was done for the customer.");
    expect(html).toMatch(/<textarea[^>]*aria-invalid="true"[^>]*aria-describedby="[^"]*-hint [^"]*-error"/);
  });

  it("says a closed ticket is final", () => {
    expect(text(choose("TKT-2050"))).toContain("No status change is possible. Closed tickets are final.");
  });

  it("reviews a resolution: statuses, sample time, note, effects, unchanged owner and escalations", () => {
    const result = validateTicketStatusChange(tickets, { ticketId: "TKT-2042", target: "resolved", note: "Shared the new ETA" }, CONTEXT);
    if (!result.ok) throw new Error();
    const html = renderToStaticMarkup(<TicketStatusReviewStep preview={result.preview} owner="Anjali Verma" onBack={() => { }} onConfirm={() => { }} />);
    const t = text(html);
    expect(t).toContain("Status In progress → to Resolved");
    expect(t).toContain(`Resolved at ${formatDateTime(NOW)} (the sample data's current time, not your clock)`);
    expect(t).toContain("Resolution note Shared the new ETA");
    expect(t).toContain("No longer counted as unresolved");
    expect(t).toContain("Leaves the dashboard's high-priority ticket list.");
    expect(t).toContain("Owner Unchanged: Anjali Verma");
    expect(t).toContain("Escalations Unchanged. Ticket updates never change an escalation; a supervisor decides those.");
    expect(t).toContain("No customer is messaged and no team member is notified");
    for (const claim of FALSE_CLAIMS) expect(t).not.toMatch(claim);
  });

  it("reviews a reopening with its reason", () => {
    const result = validateTicketStatusChange(tickets, { ticketId: "TKT-2049", target: "in-progress", note: "Customer called again" }, CONTEXT);
    if (!result.ok) throw new Error();
    const t = text(renderToStaticMarkup(<TicketStatusReviewStep preview={result.preview} owner="Anjali Verma" onBack={() => { }} onConfirm={() => { }} />));
    expect(t).toContain("Status Resolved → to In progress Reopened at");
    expect(t).toContain("Reason for reopening Customer called again");
    expect(t).toContain("Counted as unresolved again");
    expect(t).toContain("Its resolution time is cleared.");
  });
});

describe("assignment dialog steps", () => {
  const choose = (id: string, from: readonly Ticket[] = tickets) => {
    const ticket = from.find((t) => t.id === id)!;
    return renderToStaticMarkup(
      <TicketAssignChooseStep
        ticket={ticket}
        owner="x"
        escalations={[]}
        candidates={ticketOwnerCandidates(ticket, members, from)}
        draft={{ assigneeId: null, note: "" }}
        errors={{}}
        onChange={() => { }}
        onSubmit={() => { }}
        onCancel={() => { }}
      />,
    );
  };

  it("offers every other member who can own tickets, with workload and the customer's language", () => {
    const html = choose("TKT-2041");
    expect(ids(html, "data-assignee")).toEqual(["TM-01", "TM-02", "TM-07"]);
    expect(text(slice(html, 'data-assignee="TM-07"', "</label>"))).toContain("Anjali Verma · Customer support 2 unresolved tickets · Does not speak Marathi");
    expect(text(html)).toContain("Current owner: Sneha Kulkarni (3 unresolved tickets).");
    expect(text(html)).toContain("A ticket is never left without an owner, and nobody is notified. The customer wrote in Marathi.");
  });

  it("offers all four to an unassigned ticket, and nobody can be unassigned", () => {
    const html = choose("TKT-2043");
    expect(ids(html, "data-assignee")).toEqual(["TM-01", "TM-02", "TM-06", "TM-07"]);
    expect(html).not.toContain("data-current-owner");
    expect(html).not.toMatch(/value="(none|unassigned|)"/);
  });

  it("refuses to reassign resolved and closed tickets", () => {
    expect(text(choose("TKT-2049"))).toContain("The owner cannot change. Resolved tickets cannot be reassigned. Reopen it first.");
    expect(text(choose("TKT-2050"))).toContain("Closed tickets are final and cannot be reassigned.");
    expect(choose("TKT-2050")).not.toContain("data-assignee");
  });

  it("reviews an assignment: owner from and to, unchanged status, effects", () => {
    const result = validateTicketAssignment(tickets, { ticketId: "TKT-2043", assigneeId: "TM-07", note: "Speaks Hindi" }, CONTEXT);
    if (!result.ok) throw new Error();
    const t = text(renderToStaticMarkup(<TicketAssignReviewStep preview={result.preview} members={members} onBack={() => { }} onConfirm={() => { }} />));
    expect(t).toContain("Owner Not assigned → to Anjali Verma");
    expect(t).toContain("Note Speaks Hindi");
    expect(t).toContain("No longer counted as unassigned.");
    expect(t).toContain("Status Unchanged: Open");
  });

  it("confirms what was recorded, for both kinds", () => {
    const [assign, status] = updatesOf(["assign", "TKT-2043", "TM-07"], ["status", "TKT-2043", "in-progress"]);
    const a = text(renderToStaticMarkup(<TicketUpdateDoneStep update={assign} members={members} onDone={() => { }} />));
    expect(a).toContain("Simulated assignment recorded TKT-2043 is now owned by Anjali Verma in this tab. It is entry #1");
    const s = text(renderToStaticMarkup(<TicketUpdateDoneStep update={status} members={members} onDone={() => { }} />));
    expect(s).toContain("Simulated status change recorded TKT-2043 now shows In progress in this tab. It is entry #2");
    expect(s).toContain("No customer was messaged and no team member was notified. Escalations, stock and dispatches are unchanged.");
  });
});

describe("describeTicketEffects", () => {
  const after = (ledger: TicketUpdateLedger, id: string) => applyTicketUpdates(tickets, ledger).find((t) => t.id === id)!;
  it("names the figures an update moves", () => {
    expect(describeTicketEffects(byId("TKT-2049"), after(updatesOf(["status", "TKT-2049", "closed"]), "TKT-2049"))).toEqual(["Its resolution time is kept."]);
    expect(describeTicketEffects(byId("TKT-2042"), after(updatesOf(["status", "TKT-2042", "waiting-on-customer"]), "TKT-2042"))).toEqual([
      "Unresolved, priority and unassigned figures are unchanged.",
    ]);
  });
});

describe("ticket detail", async () => {
  const detail = (await getTicketDetail("TKT-2041"))!;
  const page = (ledgers: Ledgers = {}, d = detail) =>
    render(
      <TicketDetail
        ticket={d.ticket}
        tickets={tickets}
        members={members}
        escalations={d.escalations}
        dispatches={d.dispatches}
        products={d.products}
        asOf={NOW}
      />,
      ledgers,
    );

  it("shows status, priority, the escalation that blocks resolving, and the owner", () => {
    const t = text(page());
    expect(t).toContain("Status Open Urgent");
    expect(t).toContain("Resolving is blocked until ESC-0032 is decided. Open ESC-0032");
    expect(page()).toMatch(/data-escalation-link="ESC-0032"/);
    expect(t).toContain("Owner Sneha Kulkarni Category Delivery Channel WhatsApp Customer's language Marathi");
    expect(t).toContain("Resolved at Not resolved");
    // The allowed changes and their reasons are in the update dialog, not repeated on the page.
    expect(page()).not.toContain("data-next-step");
    expect(page()).not.toContain("data-status-statement");
    expect(page()).not.toContain("data-session-activity");
    expect(page()).not.toContain("data-sample-note");
    expect(t).toContain("Customer's report Contractor reports that order SO-0419");
    expect(page()).toMatch(/data-ticket-action="status" data-ticket-id="TKT-2041"/);
    expect(page()).toMatch(/data-ticket-action="assign" data-ticket-id="TKT-2041"/);
  });

  it("applies this tab's updates to the ticket status and owner", () => {
    const ledger = updatesOf(["status", "TKT-2041", "in-progress", "Called the site"], ["assign", "TKT-2041", "TM-02", "Needs a manager"], ["status", "TKT-2042", "resolved", "x"]);
    const html = page({ ticket: ledger });
    const t = text(html);
    expect(t).toContain("Status In progress Urgent");
    expect(t).toContain("Owner Rahul Deshmukh");
    expect(t).toContain("Activity (2)");
    expect(html).not.toContain("data-session-activity");
  });

  it("has no actions once closed", async () => {
    const closed = (await getTicketDetail("TKT-2050"))!;
    const html = page({}, closed);
    expect(html).not.toContain("data-ticket-action");
    expect(html).toContain('data-current-status="closed"');
    expect(html).not.toContain("data-ticket-note-form");
  });

  it("keeps the status action but not the owner action on a ticket resolved in this tab", () => {
    const d = { ...detail, ticket: byId("TKT-2042"), escalations: [] };
    const html = page({ ticket: updatesOf(["status", "TKT-2042", "resolved", "Done"]) }, d);
    expect(html).toContain('data-ticket-action="status" data-ticket-id="TKT-2042"');
    expect(html).not.toContain('data-ticket-action="assign"');
    expect(text(html)).toContain("Resolved at 1 Dec 2026, 11:30 IST");
    expect(text(html)).not.toContain("(simulated, sample time)");
  });

  it("shows related dispatches and products as they stand in this tab", () => {
    const base = render(<TicketRelatedRecords dispatches={detail.dispatches} products={detail.products} asOf={NOW} />);
    expect(ids(base, "data-related-dispatch")).toEqual(["DSP-1043"]);
    expect(ids(base, "data-related-product")).toEqual(["PRD-001"]);
    expect(text(slice(base, 'data-related-dispatch="DSP-1043"', "</li>"))).toContain("Scheduled Delayed");
    const dispatch = recordDispatchChange(dispatches, [], { dispatchId: "DSP-1043", target: "cancelled", reason: "Customer cancelled" }, { members, effectiveAt: NOW });
    const stock = recordStockAdjustment(products, [], { productId: "PRD-001", type: "received", quantity: "50", reason: "Restock" });
    if (!dispatch.ok || !stock.ok) throw new Error();
    const live = render(<TicketRelatedRecords dispatches={detail.dispatches} products={detail.products} asOf={NOW} />, { dispatch: dispatch.ledger, stock: stock.ledger });
    expect(text(slice(live, 'data-related-dispatch="DSP-1043"', "</li>"))).toContain("Cancelled");
    expect(text(slice(live, 'data-related-dispatch="DSP-1043"', "</li>"))).not.toContain("Delayed");
    expect(text(slice(live, 'data-related-product="PRD-001"', "</li>"))).toContain("In stock now: 50 coil");
    expect(live).not.toContain("Simulated · sample");
  });

  it("lists the ticket's escalations with their real status, and the assistant conversation a ticket was drafted in", async () => {
    const t = text(render(<TicketEscalations escalations={detail.escalations} />)); // M8: follows the session, so inside the provider
    expect(t).toContain("ESC-0032 Escalation");
    expect(t).toContain("Acknowledged");
    const resolved = (await getTicketDetail("TKT-2051"))!;
    const r = text(render(<TicketEscalations escalations={resolved.escalations} />));
    expect(r).toContain("ESC-0029");
    expect(r).not.toContain("Acknowledged");
    const voice = (await getTicketDetail("TKT-2048"))!;
    const o = renderToStaticMarkup(<TicketOriginPanel origin={voice.origin!} />);
    expect(o).toContain('data-related-session="SES-0103"');
    expect(o).toContain('href="/assistant"');
  });
});

describe("session consistency across tickets, dashboard, product and dispatch pages", async () => {
  const [workspace, member, productDetail, dispatchDetail] = await Promise.all([
    getWorkspace(),
    getCurrentMember(),
    getProductDetail("PRD-007"),
    getDispatchDetail("DSP-1037"),
  ]);
  const productNames = Object.fromEntries(products.map((p) => [p.id, p.name]));
  const view = { workspace, member, productNames, initialActivity: [] as const };
  const dashboard = (ledgers: Ledgers = {}) => render(<DashboardLive {...view} />, ledgers);
  const product = (ledgers: Ledgers = {}) =>
    render(
      <LiveProductRelatedRecords
        productId="PRD-007"
        activity={productDetail!.activity}
        dispatchRecords={productDetail!.dispatchRecords}
        ticketRecords={productDetail!.ticketRecords}
        unit={productDetail!.product.unit}
        asOf={NOW}
      />,
      ledgers,
    );
  const dispatchPage = (ledgers: Ledgers = {}) => render(<DispatchRelatedRecords tickets={dispatchDetail!.tickets} escalations={dispatchDetail!.escalations} />, ledgers);
  const workspacePage = (ledgers: Ledgers = {}) =>
    render(<TicketWorkspace tickets={tickets} customers={customers} products={products} members={members} escalations={allEscalations} asOf={NOW} />, ledgers);

  it("with an empty ticket ledger, renders cleanly without a simulated-changes notice", () => {
    expect(dashboard()).not.toContain("data-simulated-notice");
    expect(product()).toBe(renderToStaticMarkup(<ProductRelatedRecords activity={productDetail!.activity} unit={productDetail!.product.unit} />));
  });

  it("assigning and resolving TKT-2043 shows the same state everywhere", () => {
    const ticket = updatesOf(["assign", "TKT-2043", "TM-07"], ["status", "TKT-2043", "resolved", "Replaced both panels"]);
    // Tickets module.
    expect(text(slice(tableOnly(workspacePage({ ticket })), 'data-ticket-row="TKT-2043"'))).toContain("Resolved");
    // Dashboard notice + simulated activity feed reflect the ticket updates.
    const dash = dashboard({ ticket });
    expect(text(dash)).toContain("2 simulated ticket updates in this tab.");
    const activity = buildSimulatedActivity({ stockLedger: [], ticketUpdates: ticket });
    expect(activity.some((a) => a.title === "Ticket TKT-2043 updated" && a.href === "/tickets/TKT-2043")).toBe(true);
    // Product page (PRD-007): TKT-2043 is no longer an open ticket about it; TKT-2046 still is.
    expect(ids(product({ ticket }), "data-related-ticket")).toEqual(["TKT-2046"]);
    // Dispatch page (DSP-1037): the related ticket shows its new status.
    expect(text(slice(dispatchPage({ ticket }), 'data-related-ticket="TKT-2043"', "</li>"))).toContain("Resolved");
  });

  it("reopening TKT-2051 puts it back in product related records and simulated activity", async () => {
    const ticket = updatesOf(["status", "TKT-2051", "in-progress", "Replacement failed too"]);
    const prd005 = (await getProductDetail("PRD-005"))!;
    const html = render(
      <LiveProductRelatedRecords productId="PRD-005" activity={prd005.activity} dispatchRecords={prd005.dispatchRecords} ticketRecords={prd005.ticketRecords} unit="pcs" asOf={NOW} />,
      { ticket },
    );
    expect(ids(html, "data-related-ticket")).toEqual(["TKT-2051"]);
    expect(html).toContain('href="/tickets/TKT-2051"');
    expect(text(dashboard({ ticket }))).toContain("1 simulated ticket update in this tab.");
    expect(buildSimulatedActivity({ stockLedger: [], ticketUpdates: ticket }).some((a) => a.title === "Ticket TKT-2051 updated")).toBe(true);
  });

  it("composes with stock and dispatch changes on the dashboard", () => {
    const ticket = updatesOf(["status", "TKT-2042", "resolved", "ETA shared"]);
    const dispatch = recordDispatchChange(dispatches, [], { dispatchId: "DSP-1047", target: "delivered", reason: "" }, { members, effectiveAt: NOW });
    const stock = recordStockAdjustment(products, [], { productId: "PRD-001", type: "received", quantity: "100", reason: "Restock" });
    if (!dispatch.ok || !stock.ok) throw new Error();
    const ledgers = { ticket, dispatch: dispatch.ledger, stock: stock.ledger };
    const html = dashboard(ledgers);
    expect(text(html)).toContain("1 simulated stock adjustment, 1 simulated dispatch status change and 1 simulated ticket update in this tab.");
  });
});

describe("Scope B: 24-hour overdue rule and internal session notes", () => {
  it("marks an unresolved ticket overdue strictly when open for more than 24 hours", () => {
    // Exactly 24 hours old is NOT overdue; 24h 1m IS overdue; resolved/closed is never overdue.
    const exact24h = { status: "open" as const, createdAt: "2026-11-30T11:30:00+05:30" };
    const over24h = { status: "in-progress" as const, createdAt: "2026-11-30T11:29:00+05:30" };
    const resolvedOld = { status: "resolved" as const, createdAt: "2026-11-28T11:00:00+05:30" };
    expect(isOverdueTicket(exact24h, NOW)).toBe(false);
    expect(isOverdueTicket(over24h, NOW)).toBe(true);
    expect(isOverdueTicket(resolvedOld, NOW)).toBe(false);
    expect(tickets.filter((t) => isOverdueTicket(t, NOW)).map((t) => t.id)).toEqual(["TKT-2046", "TKT-2047"]);
  });

  it("validates and records internal notes in the session ledger without changing status or owner", () => {
    const empty = recordTicketNote(tickets, [], { ticketId: "TKT-2041", note: "   " }, { effectiveAt: NOW });
    expect(empty.ok).toBe(false);
    const closed = recordTicketNote(tickets, [], { ticketId: "TKT-2050", note: "Too late" }, { effectiveAt: NOW });
    expect(closed.ok).toBe(false);

    const added = recordTicketNote(tickets, [], { ticketId: "TKT-2041", note: "  Called  site  supervisor " }, { effectiveAt: NOW });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.update).toMatchObject({ kind: "note", ticketId: "TKT-2041", note: "Called site supervisor", execution: "simulated" });
    const updated = applyTicketUpdates(tickets, added.ledger).find((t) => t.id === "TKT-2041")!;
    expect(updated.status).toBe("open");
    expect(updated.assigneeId).toBe("TM-06");
  });

  it("renders internal notes in the ticket detail activity panel with honest session-only wording", async () => {
    const detail = (await getTicketDetail("TKT-2041"))!;
    const added = recordTicketNote(tickets, [], { ticketId: "TKT-2041", note: "Checked dispatch ETA with Ganesh" }, { effectiveAt: NOW });
    if (!added.ok) throw new Error();
    const html = render(
      <TicketDetail
        ticket={detail.ticket}
        tickets={tickets}
        members={members}
        escalations={detail.escalations}
        dispatches={detail.dispatches}
        products={detail.products}
        asOf={NOW}
      />,
      { ticket: added.ledger },
    );
    expect(html).toContain('data-ticket-activity=""');
    expect(html).toContain('data-ticket-note-form=""');
    expect(text(html)).toContain("Checked dispatch ETA with Ganesh");
    expect(text(html)).toContain("Activity (1)");
    for (const claim of FALSE_CLAIMS) expect(text(html)).not.toMatch(claim);
  });
});
