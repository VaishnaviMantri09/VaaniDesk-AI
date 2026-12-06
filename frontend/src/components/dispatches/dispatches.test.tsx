import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { generateStaticParams } from "@/app/(app)/dispatches/[dispatchId]/page";
import { DashboardLive } from "@/components/dashboard/dashboard-live";
import { DispatchDetail } from "@/components/dispatches/dispatch-detail";
import { DispatchList } from "@/components/dispatches/dispatch-list";
import { DispatchRelatedRecords } from "@/components/dispatches/dispatch-related";
import { describeTimingEffects, StatusChooseStep, StatusDoneStep, StatusReviewStep } from "@/components/dispatches/dispatch-status-dialog";
import { DispatchWorkspace } from "@/components/dispatches/dispatch-workspace";
import { LiveProductRelatedRecords, ProductRelatedRecords } from "@/components/inventory/product-related-records";
import { CustomerCard } from "@/components/shared/customer-card";
import { SimulationSessionProvider, useDispatchChanges, useSimulationSession } from "@/components/simulation/simulation-session";
import { listCustomers } from "@/lib/data/customers";
import { getDispatchDetail, listDispatches } from "@/lib/data/dispatches";
import { getProductDetail, listProducts } from "@/lib/data/inventory";
import { getDataSnapshot } from "@/lib/data/sample";
import { getCurrentMember, getWorkspace, listTeamMembers } from "@/lib/data/workspace";
import { EMPTY_DISPATCH_DRAFT, validateNewDispatch } from "@/lib/domain/dispatch-create";
import { describeDispatches } from "@/lib/domain/dispatch-list";
import {
  applyDispatchChanges,
  dispatchActionOptions,
  type DispatchChangeLedger,
  type DispatchStatus,
  DISPATCH_TRANSITIONS,
  dispatchTiming,
  recordDispatchChange,
  validateDispatchChange,
} from "@/lib/domain/dispatches";
import { describeProductActivity, recordStockAdjustment, type StockAdjustmentLedger } from "@/lib/domain/inventory";

const [{ asOf: NOW }, dispatches, customers, products, team] = await Promise.all([
  getDataSnapshot(),
  listDispatches(),
  listCustomers(),
  listProducts(),
  listTeamMembers(),
]);
const members = team.map(({ id, name, role }) => ({ id, name, role }));
const CONTEXT = { members, effectiveAt: NOW };
const byId = (id: string) => dispatches.find((d) => d.id === id)!;

function changesOf(...drafts: [string, DispatchStatus, string?][]): DispatchChangeLedger {
  let ledger: DispatchChangeLedger = [];
  for (const [dispatchId, target, reason = ""] of drafts) {
    const result = recordDispatchChange(dispatches, ledger, { dispatchId, target, reason }, CONTEXT);
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    ledger = result.ledger;
  }
  return ledger;
}
function adjustmentsOf(...drafts: [string, "received" | "issued" | "correction", string][]): StockAdjustmentLedger {
  let ledger: StockAdjustmentLedger = [];
  for (const [productId, type, quantity] of drafts) {
    const result = recordStockAdjustment(products, ledger, { productId, type, quantity, reason: "Test" });
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    ledger = result.ledger;
  }
  return ledger;
}

const render = (node: ReactNode, dispatch: DispatchChangeLedger = [], stock: StockAdjustmentLedger = []) =>
  renderToStaticMarkup(
    <SimulationSessionProvider initialDispatchLedger={dispatch} initialStockLedger={stock}>
      {node}
    </SimulationSessionProvider>,
  );

const ids = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]+)"`, "g"))].map((m) => m[1]);
const count = (html: string, text: string) => html.split(text).length - 1;
/** Text of a fragment as a reader meets it: tags become spaces, entities decoded, whitespace collapsed. */
const text = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .replace(/\( /g, "(")
    .replace(/ \)/g, ")")
    .replace(/ ([.,:])/g, "$1")
    .trim();
const slice = (html: string, attr: string, end = "</tr>") => {
  const start = html.indexOf(attr);
  return html.slice(start, html.indexOf(end, start));
};

/** Claims a simulated feature must never make. */
const FALSE_CLAIMS = [/successfully saved/i, /\bsynced\b/i, /courier (was )?notified/i, /customer (was )?notified/i, /stock (was )?deducted/i, /sent to (the )?courier/i];

describe("dispatch workspace", () => {
  const workspace = (ledger: DispatchChangeLedger = [], stock: StockAdjustmentLedger = []) =>
    render(<DispatchWorkspace dispatches={dispatches} customers={customers} products={products} members={members} asOf={NOW} />, ledger, stock);
  const html = workspace();

  it("shows only the title action, one filter row and the list: no summary cards or Operations tabs", () => {
    expect(html).not.toContain("data-summary-card");
    expect(html).not.toContain("data-summary-grid");
    expect(html).not.toContain("data-operations-tabs");
    expect(html).not.toContain("data-filter-pill");
  });

  it("lists every dispatch once as a table row and once as a card, in sample order, each linking to its page", () => {
    expect(ids(html, "data-dispatch-row")).toEqual(dispatches.map((d) => d.id));
    expect(ids(html, "data-dispatch-card")).toEqual(dispatches.map((d) => d.id));
    for (const d of dispatches) expect(count(html, `href="/dispatches/${d.id}"`), d.id).toBe(2);
  });

  it("shows dispatch ID, customer, driver, status, and expected delivery with any delay", () => {
    const row = text(slice(html, 'data-dispatch-row="DSP-1043"'));
    expect(row).toContain("DSP-1043 Bhosale Electrical Works Ganesh Pawar Scheduled 30 Nov 2026, 18:00 IST Delayed · 17 h 30 min");
    expect(text(slice(html, 'data-dispatch-row="DSP-1038"'))).toContain("Unassigned");
    // Items, order references and cities live on the dispatch page, not in the list.
    expect(row).not.toContain("SO-0419");
    expect(row).not.toContain("Copper wire");
    expect(html).not.toContain("Simulated · sample");
  });

  it("offers a single contextual action only on active dispatches, naming the dispatch in its accessible name", () => {
    const active = dispatches.filter((d) => DISPATCH_TRANSITIONS[d.status].length > 0).map((d) => d.id);
    expect([...new Set(ids(html, "data-update-status"))]).toEqual(active);
    expect(ids(html, "data-update-status")).toHaveLength(active.length * 2);
    expect(text(slice(html, 'data-dispatch-row="DSP-1043"'))).toContain("Mark packed (DSP-1043)");
    expect(text(slice(html, 'data-dispatch-row="DSP-1045"'))).toContain("Dispatch (DSP-1045)");
    expect(text(slice(html, 'data-dispatch-row="DSP-1047"'))).toContain("Mark delivered (DSP-1047)");
  });

  it("labels the search field and the status and timing filters", () => {
    for (const [label, control] of [["Search dispatches", "input"], ["Status", "select"], ["Timing", "select"]] as const) {
      const id = html.match(new RegExp(`<label for="([^"]+)"[^>]*>${label}</label>`))?.[1];
      expect(id, label).toBeDefined();
      expect(html).toMatch(new RegExp(`<${control}[^>]*id="${id}"`));
    }
    expect(html).toContain('role="search"');
    for (const option of ["All statuses", "Active", "Scheduled", "Packed", "In transit", "Delivered", "Cancelled", "Delivered today"]) {
      expect(html).toContain(`>${option}</option>`);
    }
    expect(html).toContain('data-new-dispatch=""');
  });

  it("announces the result count to screen readers and shows Clear only once a filter is set", () => {
    expect(html).toMatch(/<p role="status" data-result-count="" class="sr-only">Showing 14 of 14 dispatches<\/p>/);
    expect(html).not.toMatch(/>Clear<\/button>/);
  });

  it("shows no simulated-changes notice until a status changes", () => {
    expect(html).not.toContain("data-simulated-notice");
    expect(html).not.toContain("Reset simulated changes");
  });

  it("has labelled sections, no positive tabindex and no false claims", () => {
    expect(html).toMatch(/<h2 id="dispatches-heading"[^>]*>Dispatches<\/h2>/);
    expect(html).not.toMatch(/tabindex="[1-9]/i);
    for (const claim of FALSE_CLAIMS) expect(html).not.toMatch(claim);
  });

  describe("with simulated status changes", () => {
    const changed = workspace(changesOf(["DSP-1048", "delivered"], ["DSP-1043", "cancelled", "Customer cancelled"]));

    it("shows the adjusted status, and drops Update on dispatches made final", () => {
      const row = text(slice(changed, 'data-dispatch-row="DSP-1043"'));
      expect(row).toContain("Cancelled");
      expect(row).not.toContain("Delayed ·");
      expect(text(slice(changed, 'data-dispatch-row="DSP-1048"'))).toContain("Delivered");
      expect(changed).not.toContain("Simulated · sample");
      expect([...new Set(ids(changed, "data-update-status"))]).toEqual(["DSP-1044", "DSP-1045", "DSP-1046", "DSP-1047", "DSP-1049"]);
    });

    it("counts the changes in the notice and offers the one reset", () => {
      expect(changed).toContain('data-simulated-notice="2"');
      expect(changed).toContain('data-dispatch-changes="2"');
      expect(changed).toContain('data-stock-adjustments="0"');
      expect(text(changed)).toContain("2 simulated dispatch status changes in this tab.");
      expect(text(changed)).toContain("no courier or customer was contacted");
      expect(changed).toContain("Reset simulated changes");
    });

    it("counts both ledgers separately when both hold changes", () => {
      const both = workspace(changesOf(["DSP-1044", "packed"]), adjustmentsOf(["PRD-001", "received", "10"], ["PRD-002", "issued", "4"]));
      expect(both).toContain('data-simulated-notice="3"');
      expect(text(both)).toContain("2 simulated stock adjustments and 1 simulated dispatch status change in this tab.");
    });
  });
});

describe("dispatch list empty state", () => {
  it("says nothing matches and offers to clear the filters", () => {
    const html = renderToStaticMarkup(<DispatchList rows={[]} onClearFilters={() => {}} action={() => null} />);
    expect(text(html)).toContain("No matching dispatches");
    expect(html).toMatch(/<button[^>]*>Clear filters<\/button>/);
    expect(html).not.toContain("<table");
  });

  it("renders placeholder names for missing related records rather than failing", () => {
    const rows = describeDispatches([byId("DSP-1043")], { customers: [], products: [], members: [] }, NOW);
    const html = renderToStaticMarkup(<DispatchList rows={rows} onClearFilters={() => {}} action={() => null} />);
    expect(text(html)).toContain("Unknown customer (CUS-002)");
    expect(text(html)).toContain("Unknown team member (TM-04)");
  });
});

describe("status dialog steps", () => {
  const noop = () => {};
  const choose = (id: string, target: DispatchStatus | null = null, errors = {}, reason = "") =>
    renderToStaticMarkup(
      <StatusChooseStep
        dispatch={byId(id)}
        assignee={members.find((m) => m.id === byId(id).assigneeId)?.name ?? null}
        options={dispatchActionOptions(byId(id), members)}
        asOf={NOW}
        draft={{ target, reason }}
        errors={errors}
        onChange={noop}
        onSubmit={noop}
        onCancel={noop}
      />,
    );

  it("choose: a labelled group of allowed changes, blocked ones listed with their reasons", () => {
    const html = choose("DSP-1043");
    expect(html).toMatch(/<legend[^>]*>New status<\/legend>/);
    expect(ids(html, "data-target")).toEqual(["packed", "cancelled"]);
    expect(count(html, 'type="radio"')).toBe(2);
    expect(ids(html, "data-blocked-action")).toEqual(["in-transit", "delivered"]);
    expect(text(html)).toContain("Mark as in transit: Mark it as packed first.");
    expect(text(html)).toContain("Mark as delivered: Pack it and mark it in transit first.");
    expect(text(html)).toContain("Current status Scheduled Delayed · 17 h 30 min");
    expect(text(html)).toContain("Delivery staff Ganesh Pawar");
    expect(html).toMatch(/<label for="[^"]+"[^>]*>Note \(optional\)<\/label>/);
    expect(html).not.toContain("aria-required");
    expect(html).toMatch(/<button type="submit"[^>]*>Review change<\/button>/);
    expect(text(html)).toContain("Simulated: you will review the change before anything is recorded");
  });

  it("choose: cancelling asks for a required reason", () => {
    const html = choose("DSP-1043", "cancelled");
    const id = html.match(/<label for="([^"]+)"[^>]*>Reason for cancelling<\/label>/)?.[1];
    expect(id).toBeDefined();
    expect(html).toMatch(new RegExp(`<textarea[^>]*id="${id}"[^>]*aria-required="true"`));
    expect(text(html)).toContain("Required. For example, the customer cancelled the order. Up to 200 characters.");
  });

  it("choose: shows each validation error next to its field and links it with aria-describedby", () => {
    const validation = validateDispatchChange(dispatches, { dispatchId: "DSP-1049", target: "cancelled", reason: " " }, CONTEXT);
    if (validation.ok) throw new Error("expected errors");
    const html = choose("DSP-1049", "cancelled", validation.errors, " ");
    for (const [field, message] of [
      ["target", "It has already left for delivery. Returns are not part of this sample workflow, so it cannot be cancelled."],
      ["reason", "Enter a reason for cancelling this dispatch."],
    ]) {
      const errorId = html.match(new RegExp(`<p id="([^"]+-${field}-error)"`))?.[1];
      expect(errorId, field).toBeDefined();
      expect(text(html)).toContain(`Error: ${message}`);
      expect(html).toMatch(new RegExp(`aria-describedby="[^"]*${errorId}[^"]*"`));
    }
    expect(count(html, 'aria-invalid="true"')).toBe(1); // the reason textarea
  });

  it("choose: a final dispatch offers no change, explains why and only closes", () => {
    const html = choose("DSP-1041");
    expect(html).toContain("data-no-actions");
    expect(text(html)).toContain("No status change is possible. Delivered dispatches are final.");
    expect(count(html, 'type="radio"')).toBe(0);
    expect(html).not.toContain("Review change");
    expect(html).toMatch(/<button[^>]*>Close<\/button>/);
  });

  it("review: shows the status change, the sample time, its effect, the note and that stock is untouched", () => {
    const validation = validateDispatchChange(dispatches, { dispatchId: "DSP-1048", target: "delivered", reason: "Signed by store manager" }, CONTEXT);
    if (!validation.ok) throw new Error("expected a preview");
    const html = renderToStaticMarkup(<StatusReviewStep preview={validation.preview} onBack={noop} onConfirm={noop} />);
    const t = text(html);
    expect(t).toContain("Review the simulated status change");
    expect(t).toContain("Dispatch DSP-1048 · SO-0426");
    expect(text(slice(html, "data-review-status", "</dd>"))).toContain("In transit → to Delivered");
    expect(t).toContain("Delivered at 1 Dec 2026, 11:30 IST (the sample data's current time, not your clock)");
    expect(text(slice(html, "data-review-effects", "</dd>"))).toBe(
      'data-review-effects=""> No longer an active dispatch. No longer counted as due today. Counted as delivered today.',
    );
    expect(t).toContain("Note Signed by store manager");
    expect(t).toContain("Stock Unchanged. Simulated dispatch changes never deduct, reserve or restore stock.");
    expect(t).toContain("This is a simulated status change.");
    expect(t).toContain("No courier, customer or warehouse is contacted, no stock is moved");
    expect(html).toMatch(/<button[^>]*>Confirm simulated change<\/button>/);
    expect(html).toMatch(/<button[^>]*>Back to edit<\/button>/);
  });

  it("review: names a cancellation reason and the delay it clears", () => {
    const validation = validateDispatchChange(dispatches, { dispatchId: "DSP-1043", target: "cancelled", reason: "Customer cancelled" }, CONTEXT);
    if (!validation.ok) throw new Error("expected a preview");
    const t = text(renderToStaticMarkup(<StatusReviewStep preview={validation.preview} onBack={noop} onConfirm={noop} />));
    expect(t).toContain("Cancelled at 1 Dec 2026, 11:30 IST");
    expect(t).toContain("No longer an active dispatch. No longer counted as delayed.");
    expect(t).toContain("Reason Customer cancelled");
  });

  it("review: describes stage changes that leave delay and due-today figures as they were", () => {
    const timing = (id: string, target: DispatchStatus) => {
      const v = validateDispatchChange(dispatches, { dispatchId: id, target, reason: "" }, CONTEXT);
      if (!v.ok) throw new Error("expected a preview");
      return describeTimingEffects(dispatchTiming(v.preview.dispatch, NOW), dispatchTiming(v.preview.result, NOW));
    };
    expect(timing("DSP-1043", "packed")).toEqual(["Still delayed: 17 h 30 min past the promised time."]);
    expect(timing("DSP-1045", "in-transit")).toEqual(["Still due today."]);
    expect(timing("DSP-1044", "packed")).toEqual(["Delay and due-today figures are unchanged."]);
  });

  it("done: a status message that states the new status and that nothing left this tab", () => {
    const [change] = changesOf(["DSP-1048", "delivered"]);
    const html = renderToStaticMarkup(<StatusDoneStep change={change} onDone={noop} />);
    expect(html).toContain('role="status"');
    const t = text(html);
    expect(t).toContain("Simulated status change recorded");
    expect(t).toContain("DSP-1048 now shows Delivered in this tab. It is entry #1 in this tab's simulated session activity.");
    expect(t).toContain("No courier, customer or warehouse was contacted, and no stock moved.");
    for (const claim of FALSE_CLAIMS) expect(html).not.toMatch(claim);
  });
});

describe("dispatch detail", async () => {
  const detail = (await getDispatchDetail("DSP-1043"))!;
  const page = (ledger: DispatchChangeLedger = [], stock: StockAdjustmentLedger = [], d = detail) =>
    render(<DispatchDetail dispatch={d.dispatch} products={d.products} members={d.assignee ? [d.assignee] : []} asOf={NOW} />, ledger, stock);

  it("shows the status, delay and the lifecycle with the current stage marked", () => {
    const html = page();
    expect(html).toContain('data-current-status="scheduled"');
    expect(text(slice(html, "data-current-status", "</p>"))).toContain("Scheduled Delayed · 17 h 30 min");
    expect(text(html)).toContain("Promised by 30 Nov 2026, 18:00 IST");
    expect(html).toMatch(/<ol aria-label="Lifecycle"/);
    expect([...html.matchAll(/data-stage="([^"]+)" data-state="([^"]+)"/g)].map((m) => [m[1], m[2]])).toEqual([
      ["scheduled", "current"],
      ["packed", "upcoming"],
      ["in-transit", "upcoming"],
      ["delivered", "upcoming"],
    ]);
    expect(count(html, 'aria-current="step"')).toBe(1);
    expect(html).toMatch(/data-stage="scheduled"[^>]*aria-current="step"/);
    expect(text(html)).toContain("Scheduled (current stage)");
    expect(text(html)).toContain("Dispatched at Not yet dispatched");
    expect(text(html)).toContain("Delivery staff Ganesh Pawar");
  });

  it("offers Update status, leaving the allowed changes and their reasons to the dialog", () => {
    const html = page();
    expect(ids(html, "data-update-status")).toEqual(["DSP-1043"]);
    expect(html).not.toContain("data-next-step");
    expect(html).not.toContain("data-status-statement");
  });

  it("shows each line with the product's current stock and status, linked to its page (D8)", () => {
    const html = page();
    expect(ids(html, "data-dispatch-line")).toEqual(["PRD-001", "PRD-002"]);
    const copper = text(slice(html, 'data-dispatch-line="PRD-001"', "</li>"));
    expect(copper).toContain("Copper wire 1.5 sq mm FR, 90 m coil WC-CU15-90 30 coil on this dispatch");
    expect(copper).toContain("In stock now: 0 coil Out of stock");
    expect(html).toContain('href="/inventory/PRD-001"');
  });

  it("shows session-adjusted stock on the lines and never blocks on it", () => {
    const html = page([], adjustmentsOf(["PRD-001", "received", "100"]));
    expect(text(slice(html, 'data-dispatch-line="PRD-001"', "</li>"))).toContain("In stock now: 100 coil In stock");
    expect(html).not.toContain("Simulated · sample");
    expect(ids(html, "data-update-status")).toEqual(["DSP-1043"]); // Out-of-stock lines never block a change either
  });

  it("applies session changes: cancelled shows no lifecycle and no Update button", () => {
    const ledger = changesOf(["DSP-1044", "packed"], ["DSP-1043", "packed", "Packed by Sunil"], ["DSP-1043", "cancelled", "Customer cancelled"]);
    const html = page(ledger);
    expect(html).toContain('data-current-status="cancelled"');
    expect(html).not.toContain("data-lifecycle");
    expect(html).not.toContain("data-update-status");
    expect(text(html)).toContain("Last updated 1 Dec 2026, 11:30 IST");
    expect(text(html)).not.toContain("(simulated, sample time)");
    expect(html).toContain('data-dispatch-history=""');
    expect(text(slice(html, 'data-dispatch-history=""', "</section>"))).toContain("Customer cancelled");
    expect(html).not.toContain("data-session-activity");
  });

  it("marks lifecycle progress and simulated timestamps after delivery", async () => {
    const d = (await getDispatchDetail("DSP-1048"))!;
    const html = page(changesOf(["DSP-1048", "delivered"]), [], d);
    expect([...html.matchAll(/data-stage="([^"]+)" data-state="([^"]+)"/g)].map((m) => m[2])).toEqual(["done", "done", "done", "current"]);
    expect(text(html)).toContain("Delivered at 1 Dec 2026, 11:30 IST");
    expect(text(html)).toContain("Dispatched at 1 Dec 2026, 06:20 IST"); // the sample time, unchanged
  });

  it("handles the cancelled sample dispatch with no assignee", async () => {
    const d = (await getDispatchDetail("DSP-1038"))!;
    const html = page([], [], d);
    expect(html).toContain('data-current-status="cancelled"');
    expect(html).not.toContain("data-lifecycle");
    expect(text(html)).toContain("Delivery staff Not assigned");
    expect(html).not.toContain("data-update-status");
    expect(html).not.toContain("data-session-activity");
  });

  it("shows the customer and the related ticket and escalation, linked to their modules", () => {
    const html = render(
      <>
        <CustomerCard customer={detail.customer} customerId={detail.dispatch.customerId} headingId="dispatch-customer-heading" />
        <DispatchRelatedRecords tickets={detail.tickets} escalations={detail.escalations} />
      </>,
    );
    expect(text(html)).toContain("Name Bhosale Electrical Works Type Contractor Location Pune, Maharashtra Contact Sachin Bhosale Preferred language Marathi");
    expect(html).toMatch(/data-related-escalation="ESC-0031"><a [^>]*href="\/supervisor\/ESC-0031"/); // M8 (D1): the escalation's own page
    expect(html).toMatch(/data-related-ticket="TKT-2041"><a [^>]*href="\/tickets\/TKT-2041"/); // M7: the ticket's own page
    expect(text(renderToStaticMarkup(<CustomerCard customer={null} customerId="CUS-404" headingId="x" />))).toContain("The customer record (CUS-404) is not available.");
  });
});

describe("product page active dispatches (D6)", async () => {
  const detail = (await getProductDetail("PRD-005"))!;
  const live = (ledger: DispatchChangeLedger) =>
    render(
      <LiveProductRelatedRecords
        productId="PRD-005"
        activity={detail.activity}
        dispatchRecords={detail.dispatchRecords}
        ticketRecords={detail.ticketRecords}
        unit="pcs"
        asOf={NOW}
      />,
      ledger,
    );

  it("renders exactly the server-computed activity when there are no status changes", () => {
    expect(live([])).toBe(renderToStaticMarkup(<ProductRelatedRecords activity={detail.activity} unit="pcs" />));
  });

  it("drops a dispatch once it is delivered or cancelled in this tab, and links each to its page", () => {
    expect(ids(live([]), "data-related-dispatch")).toEqual(["DSP-1048", "DSP-1046"]);
    const html = live(changesOf(["DSP-1048", "delivered"]));
    expect(ids(html, "data-related-dispatch")).toEqual(["DSP-1046"]);
    expect(html).toMatch(/<a [^>]*href="\/dispatches\/DSP-1046"/);
    expect(ids(live(changesOf(["DSP-1046", "cancelled", "Site closed"], ["DSP-1048", "delivered"])), "data-related-dispatch")).toEqual([]);
  });

  it("shows a stage change made in this tab", () => {
    expect(text(slice(live(changesOf(["DSP-1046", "in-transit"])), 'data-related-dispatch="DSP-1046"', "</li>"))).toContain("In transit");
  });

  it("equals recalculating activity from every adjusted dispatch, for every product and 200 seeded random ledgers", async () => {
    let seed = 20261208;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const details = await Promise.all(products.map((p) => getProductDetail(p.id)));
    for (let run = 0; run < 200; run++) {
      let ledger: DispatchChangeLedger = [];
      for (let step = random(8); step >= 0; step--) {
        const movable = applyDispatchChanges(dispatches, ledger).filter((d) => DISPATCH_TRANSITIONS[d.status].length > 0);
        if (movable.length === 0) break;
        const d = movable[random(movable.length)];
        const options = DISPATCH_TRANSITIONS[d.status];
        const result = recordDispatchChange(dispatches, ledger, { dispatchId: d.id, target: options[random(options.length)], reason: "Random" }, CONTEXT);
        if (result.ok) ledger = result.ledger;
      }
      const all = applyDispatchChanges(dispatches, ledger);
      for (const pd of details) {
        const { product, dispatchRecords } = pd!;
        const fromRecords = describeProductActivity(product.id, { dispatches: applyDispatchChanges(dispatchRecords.dispatches, ledger), tickets: [], customers: dispatchRecords.customers }, NOW);
        const fromAll = describeProductActivity(product.id, { dispatches: all, tickets: [], customers }, NOW);
        expect(fromRecords.dispatches, `run ${run} ${product.id}`).toEqual(fromAll.dispatches);
      }
    }
  });
});

describe("dashboard with simulated dispatch changes", async () => {
  const [workspace, member] = await Promise.all([getWorkspace(), getCurrentMember()]);
  const productNames = Object.fromEntries(products.map((p) => [p.id, p.name]));
  const view = { workspace, member, productNames, initialActivity: [] as const };
  const live = (ledger: DispatchChangeLedger, stock: StockAdjustmentLedger = []) =>
    render(<DashboardLive {...view} />, ledger, stock);

  it("renders cleanly without a simulated-changes notice when both ledgers are empty", () => {
    expect(live([])).not.toContain("data-simulated-notice");
  });

  it("shows the simulated-changes notice once a dispatch changes", () => {
    const ledger = changesOf(["DSP-1043", "cancelled", "Customer cancelled"], ["DSP-1048", "delivered"]);
    const html = live(ledger);
    expect(text(html)).toContain("2 simulated dispatch status changes in this tab.");
  });

  it("reports both ledgers together in the simulated-changes notice", () => {
    const status = changesOf(["DSP-1047", "delivered"]);
    const stock = adjustmentsOf(["PRD-001", "received", "100"]);
    const html = live(status, stock);
    expect(text(html)).toContain("1 simulated stock adjustment and 1 simulated dispatch status change in this tab.");
  });
});

describe("simulation session", () => {
  it("hooks must be used inside the provider", () => {
    for (const hook of [useDispatchChanges, useSimulationSession]) {
      function Consumer() {
        hook();
        return null;
      }
      expect(() => renderToStaticMarkup(<Consumer />)).toThrow(/SimulationSessionProvider/);
    }
  });

  it("keeps the two ledgers independent: counts are reported separately", () => {
    function Counts() {
      const { stockAdjustments, dispatchChanges } = useSimulationSession();
      return <p>{`${stockAdjustments}/${dispatchChanges}`}</p>;
    }
    expect(render(<Counts />, changesOf(["DSP-1044", "packed"]), [])).toBe("<p>0/1</p>");
    expect(render(<Counts />, [], adjustmentsOf(["PRD-001", "received", "1"]))).toBe("<p>1/0</p>");
  });
});

describe("dispatch routes", () => {
  it("prerender a page for every sample dispatch", async () => {
    expect(await generateStaticParams()).toEqual(dispatches.map((d) => ({ dispatchId: d.id })));
  });
});

describe("create dispatch validation (Scope A)", () => {
  const ctx = { customers, products, members, asOf: NOW };

  it("reports missing customer, destination, and product lines", () => {
    const result = validateNewDispatch(EMPTY_DISPATCH_DRAFT, ctx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.customer).toMatch(/Choose a customer/);
    expect(result.errors.items).toMatch(/Choose a valid product/);
  });

  it("validates order ref format, duplicate products, delivery role, and valid draft", () => {
    const valid = validateNewDispatch(
      {
        ...EMPTY_DISPATCH_DRAFT,
        customerId: "CUS-002",
        orderRef: "SO-5100",
        destinationCity: "Pune",
        destinationState: "Maharashtra",
        items: [{ productId: "PRD-002", quantity: "15" }],
        assigneeId: "TM-04",
      },
      ctx,
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.dispatch.customerId).toBe("CUS-002");
      expect(valid.dispatch.orderRef).toBe("SO-5100");
      expect(valid.dispatch.items).toEqual([{ productId: "PRD-002", quantity: 15 }]);
      expect(valid.dispatch.assigneeId).toBe("TM-04");
    }

    const badRef = validateNewDispatch(
      { ...EMPTY_DISPATCH_DRAFT, customerId: "CUS-002", orderRef: "ORD-1", items: [{ productId: "PRD-002", quantity: "5" }] },
      ctx,
    );
    expect(badRef.ok ? null : badRef.errors.orderRef).toMatch(/SO-/);

    const dup = validateNewDispatch(
      {
        ...EMPTY_DISPATCH_DRAFT,
        customerId: "CUS-002",
        items: [
          { productId: "PRD-002", quantity: "5" },
          { productId: "PRD-002", quantity: "3" },
        ],
      },
      ctx,
    );
    expect(dup.ok ? null : dup.errors.items).toMatch(/only be listed once/);

    const nonDriver = validateNewDispatch(
      {
        ...EMPTY_DISPATCH_DRAFT,
        customerId: "CUS-002",
        items: [{ productId: "PRD-002", quantity: "5" }],
        assigneeId: "TM-06",
      },
      ctx,
    );
    expect(nonDriver.ok ? null : nonDriver.errors.assignee).toMatch(/delivery team member/);
  });
});
