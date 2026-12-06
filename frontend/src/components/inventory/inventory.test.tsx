import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DashboardLive } from "@/components/dashboard/dashboard-live";
import { InventoryWorkspace } from "@/components/inventory/inventory-workspace";
import { ProductList } from "@/components/inventory/product-list";
import { ProductRelatedRecords } from "@/components/inventory/product-related-records";
import { ProductStockPanel } from "@/components/inventory/product-stock-panel";
import { AdjustmentDoneStep, AdjustmentEditStep, AdjustmentReviewStep } from "@/components/inventory/stock-adjustment-dialog";
import { StockAdjustmentsProvider, useStockAdjustments } from "@/components/inventory/stock-adjustments";
import { getProductDetail, listProducts } from "@/lib/data/inventory";
import { getCurrentMember, getWorkspace } from "@/lib/data/workspace";
import {
  recordStockAdjustment,
  type StockAdjustmentDraft,
  type StockAdjustmentLedger,
  validateStockAdjustment,
} from "@/lib/domain/inventory";

const products = await listProducts();
const byId = (id: string) => products.find((p) => p.id === id)!;

function ledgerOf(...drafts: [string, StockAdjustmentDraft["type"], string, string?][]): StockAdjustmentLedger {
  let ledger: StockAdjustmentLedger = [];
  for (const [productId, type, quantity, reason = "Test reason"] of drafts) {
    const result = recordStockAdjustment(products, ledger, { productId, type, quantity, reason });
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    ledger = result.ledger;
  }
  return ledger;
}

const render = (node: ReactNode, ledger: StockAdjustmentLedger = []) =>
  renderToStaticMarkup(<StockAdjustmentsProvider initialLedger={ledger}>{node}</StockAdjustmentsProvider>);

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
/** The opening tag of the first <button> whose text is `label`. */
const buttonTag = (html: string, label: string) => {
  const end = html.indexOf(`>${label}</button>`);
  return end < 0 ? undefined : html.slice(html.lastIndexOf("<button", end), end + 1);
};
/** Values of the stock filter pills, keyed by status. */
const stockCounts = (html: string) =>
  Object.fromEntries(
    [...html.matchAll(/data-stock-filter="([^"]+)"[^>]*><span>([^<]+)<\/span><span[^>]*>(\d+)<\/span>/g)].map((m) => [
      m[2],
      Number(m[3]),
    ]),
  );
const row = (html: string, id: string) => {
  const start = html.indexOf(`data-product-row="${id}"`);
  return html.slice(start, html.indexOf("</tr>", start));
};

/** Claims a simulated feature must never make. */
const FALSE_CLAIMS = [/successfully saved/i, /saved to (the )?warehouse/i, /\bsynced\b/i, /transaction (was )?(completed|posted)/i, /inventory system updated/i];

describe("inventory workspace", () => {
  const html = render(<InventoryWorkspace products={products} />);

  it("summarises stock counts directly on the one-click status filter pills", () => {
    expect(stockCounts(html)).toEqual({ All: 24, "In stock": 18, "Low stock": 4, "Out of stock": 2 });
  });

  it("lists every product once as a table row and once as a card, each linking to its detail page", () => {
    expect(ids(html, "data-product-row")).toEqual(products.map((p) => p.id));
    expect(ids(html, "data-product-card")).toEqual(products.map((p) => p.id));
    for (const p of products) expect(count(html, `href="/inventory/${p.id}"`), p.id).toBe(2);
  });

  it("focuses the list on product name, stock quantity, and stock status while keeping detail metadata on product pages", () => {
    const copper = row(html, "PRD-001");
    expect(text(copper)).toContain("Copper wire 1.5 sq mm FR, 90 m coil");
    expect(text(copper)).toContain("0 coil");
    expect(text(copper)).toContain("Out of stock");
    expect(text(row(html, "PRD-005"))).toContain("1,450 pcs"); // Indian digit grouping
    expect(text(row(html, "PRD-011"))).toContain("Low stock"); // exactly at its reorder level
    expect(html).not.toContain("Demo change · was");
  });

  it("offers an Adjust button per product whose accessible name names the product", () => {
    expect(ids(html, "data-adjust")).toHaveLength(products.length * 2);
    expect(text(row(html, "PRD-003"))).toContain("Adjust stock for Copper wire 4 sq mm FR, 90 m coil");
  });

  it("prioritises search alongside category filter and stock status filter buttons", () => {
    for (const [label, control] of [["Search products", "input"], ["Category", "select"]] as const) {
      const id = html.match(new RegExp(`<label for="([^"]+)"[^>]*>${label}</label>`))?.[1];
      expect(id, label).toBeDefined();
      expect(html).toMatch(new RegExp(`<${control}[^>]*id="${id}"`));
    }
    expect(html).toContain('role="search"');
    expect(count(html, "<option")).toBe(7);
    expect(html).toContain(">Wires &amp; cables</option>");
    expect(html).toContain('data-stock-filter="all"');
    expect(html).toContain('data-stock-filter="low"');
    expect(html).toContain('data-stock-filter="out-of-stock"');
  });

  it("announces the result count and hides Clear until a filter is active", () => {
    expect(html).toMatch(/<p role="status" data-result-count=""[^>]*>Showing 24 of 24 products<\/p>/);
    expect(buttonTag(html, "Clear")).toBeUndefined();
  });

  it("keeps the workspace clean until simulated changes exist, with no positive tabindex or false claims", () => {
    expect(html).not.toContain("data-simulated-notice");
    expect(html).not.toMatch(/tabindex="[1-9]/i);
    for (const claim of FALSE_CLAIMS) expect(html).not.toMatch(claim);
  });
});

describe("inventory workspace with simulated adjustments", () => {
  // PRD-003 low → in stock (+50); PRD-011 low → out of stock (counted 0).
  const ledger = ledgerOf(["PRD-003", "received", "50"], ["PRD-011", "correction", "0"]);
  const html = render(<InventoryWorkspace products={products} />, ledger);

  it("recomputes every stock status pill count from the adjusted stock", () => {
    expect(stockCounts(html)).toEqual({ All: 24, "In stock": 19, "Low stock": 2, "Out of stock": 3 });
  });

  it("shows the adjusted quantity and status, the original sample figure, and marks the change as demo", () => {
    const copper = text(row(html, "PRD-003"));
    expect(copper).toContain("68 coil");
    expect(copper).toContain("Demo change · was 18");
    expect(copper).toContain("In stock");
    expect(text(row(html, "PRD-011"))).toContain("Out of stock");
    expect(text(row(html, "PRD-002"))).not.toContain("Demo change");
  });

  it("states how many simulated adjustments apply and offers a reset", () => {
    expect(html).toContain('data-simulated-notice="2"');
    expect(text(html)).toContain("2 simulated stock adjustments in this tab."); // M6 (D2): counts name their kind
    expect(text(html)).toContain("Nothing was saved and no warehouse record was created");
    expect(html).toContain("Reset simulated changes"); // M6 (D2): one reset for both ledgers
  });
});

describe("product list empty state", () => {
  it("names the active filters and offers to clear them", () => {
    const html = renderToStaticMarkup(
      <ProductList
        products={[]}
        sampleQty={new Map()}
        filter={{ query: "  zzz  ", category: "lighting", stock: "low" }}
        onClearFilters={() => {}}
        action={() => null}
      />,
    );
    expect(html).toContain("data-product-empty");
    expect(text(html)).toContain("No matching products");
    expect(text(html)).toContain("Nothing found matching “zzz”, in Lighting, with status “Low stock”.");
    expect(html).toMatch(/<button[^>]*>Clear filters<\/button>/);
    expect(html).not.toContain("<table");
  });
});

describe("adjustment dialog steps", () => {
  const copper = byId("PRD-003");
  const noop = () => {};

  it("edit: a labelled type group, a numeric quantity field and a required reason", () => {
    const html = renderToStaticMarkup(
      <AdjustmentEditStep product={copper} draft={{ type: null, quantity: "", reason: "" }} errors={{}} onChange={noop} onSubmit={noop} onCancel={noop} />,
    );
    expect(html).toMatch(/<legend[^>]*>Adjustment type<\/legend>/);
    expect(count(html, 'type="radio"')).toBe(3);
    for (const label of ["Stock received", "Stock issued", "Manual correction"]) expect(html).toContain(label);
    const quantityId = html.match(/<label for="([^"]+)"[^>]*>Quantity<\/label>/)?.[1];
    expect(html).toMatch(new RegExp(`<input[^>]*id="${quantityId}"[^>]*inputMode="numeric"`));
    const reasonId = html.match(/<label for="([^"]+)"[^>]*>Reason<\/label>/)?.[1];
    expect(html).toMatch(new RegExp(`<textarea[^>]*id="${reasonId}"`));
    expect(text(html)).toContain("Current stock 18 coil");
    expect(text(html)).toContain("Reorder level 20 coil");
    expect(html).not.toContain('aria-invalid="');
    expect(html).toMatch(/<button type="submit"[^>]*>Review adjustment<\/button>/);
  });

  it("edit: names the quantity for the chosen type and states the issue limit", () => {
    const html = (type: StockAdjustmentDraft["type"]) =>
      renderToStaticMarkup(
        <AdjustmentEditStep product={copper} draft={{ type, quantity: "", reason: "" }} errors={{}} onChange={noop} onSubmit={noop} onCancel={noop} />,
      );
    expect(html("received")).toMatch(/>Quantity received<\/label>/);
    expect(html("issued")).toMatch(/>Quantity issued<\/label>/);
    expect(text(html("issued"))).toContain("Whole coil to remove, up to the 18 in stock.");
    expect(html("correction")).toMatch(/>Counted quantity<\/label>/);
  });

  it("edit: shows each validation error next to its field and links it with aria-describedby", () => {
    const validation = validateStockAdjustment(products, { productId: "PRD-003", type: null, quantity: "2.5", reason: "  " });
    if (validation.ok) throw new Error("expected errors");
    const html = renderToStaticMarkup(
      <AdjustmentEditStep product={copper} draft={{ type: null, quantity: "2.5", reason: "  " }} errors={validation.errors} onChange={noop} onSubmit={noop} onCancel={noop} />,
    );
    for (const [field, message] of [
      ["type", "Choose an adjustment type."],
      ["quantity", "Enter a whole number, such as 25. Decimals, minus signs and letters are not accepted."],
      ["reason", "Enter a reason for this adjustment."],
    ]) {
      const errorId = html.match(new RegExp(`<p id="([^"]+-${field}-error)"`))?.[1];
      expect(errorId, field).toBeDefined();
      expect(text(html)).toContain(`Error: ${message}`);
      expect(html).toMatch(new RegExp(`aria-describedby="[^"]*${errorId}[^"]*"`));
    }
    expect(count(html, 'aria-invalid="true"')).toBe(2); // quantity input and reason textarea
  });

  it("review: shows before and after stock and status, the reason and the simulation statement", () => {
    const validation = validateStockAdjustment(products, { productId: "PRD-003", type: "received", quantity: "50", reason: "Supplier delivery, invoice 42" });
    if (!validation.ok) throw new Error("expected a preview");
    const html = renderToStaticMarkup(<AdjustmentReviewStep preview={validation.preview} onBack={noop} onConfirm={noop} />);
    const t = text(html);
    expect(t).toContain("Review the simulated adjustment");
    expect(t).toContain("Adjustment Stock received");
    expect(t).toContain("Quantity +50 coil");
    expect(text(html.slice(html.indexOf("data-review-stock")))).toMatch(/^.*18 coil → to 68 coil/);
    expect(text(html.slice(html.indexOf("data-review-status")))).toMatch(/Low stock → to In stock/);
    expect(t).toContain("Reason Supplier delivery, invoice 42");
    expect(t).toContain("This is a simulated adjustment.");
    expect(t).toContain("No warehouse record or stock transaction is created");
    expect(t).toContain("reloading the page or opening a new tab clears it");
    expect(html).toMatch(/<button[^>]*>Confirm simulated adjustment<\/button>/);
    expect(html).toMatch(/<button[^>]*>Back to edit<\/button>/);
  });

  it("review: describes a counted correction and an unchanged status", () => {
    const counted = validateStockAdjustment(products, { productId: "PRD-011", type: "correction", quantity: "0", reason: "Count" });
    const minor = validateStockAdjustment(products, { productId: "PRD-002", type: "issued", quantity: "1", reason: "Sale" });
    if (!counted.ok || !minor.ok) throw new Error("expected previews");
    expect(text(renderToStaticMarkup(<AdjustmentReviewStep preview={counted.preview} onBack={noop} onConfirm={noop} />))).toContain(
      "Quantity Counted 0 pcs",
    );
    expect(text(renderToStaticMarkup(<AdjustmentReviewStep preview={minor.preview} onBack={noop} onConfirm={noop} />))).toContain(
      "In stock (unchanged)",
    );
  });

  it("done: a status message that states the new figure and that nothing was written anywhere", () => {
    const [adjustment] = ledgerOf(["PRD-003", "received", "50"]);
    const html = renderToStaticMarkup(<AdjustmentDoneStep product={copper} adjustment={adjustment} onDone={noop} />);
    expect(html).toContain('role="status"');
    const t = text(html);
    expect(t).toContain("Simulated adjustment recorded");
    expect(t).toContain("Copper wire 4 sq mm FR, 90 m coil now shows 68 coil (in stock) in this tab.");
    expect(t).toContain("entry #1 in this tab's simulated session activity");
    expect(t).toContain("No warehouse record or stock transaction was created.");
    for (const claim of FALSE_CLAIMS) expect(html).not.toMatch(claim);
  });
});

describe("product detail", () => {
  const copper = byId("PRD-003");

  it("shows the sample stock, status, reorder level and an Adjust stock entry point", () => {
    const html = render(<ProductStockPanel product={copper} />);
    expect(html).toMatch(/data-available=""[^>]*>18</);
    expect(text(html)).toContain("Low stock");
    expect(text(html)).toContain("Reorder level 20 coil");
    expect(text(html)).toContain("Adjust stock for Copper wire 4 sq mm FR, 90 m coil");
    expect(html).not.toContain("data-session-activity");
    expect(html).not.toContain("data-simulated-notice"); // nothing to report yet
  });

  it("applies this product's simulated adjustments and shows the sample figure and notice", () => {
    const ledger = ledgerOf(
      ["PRD-003", "received", "50", "Supplier delivery"],
      ["PRD-005", "issued", "10", "Other product"],
      ["PRD-003", "issued", "8", "Counter sale"],
      ["PRD-003", "correction", "55", "Shelf count"],
    );
    const html = render(<ProductStockPanel product={copper} />, ledger);
    expect(html).toMatch(/data-available=""[^>]*>55</);
    expect(text(html)).toContain("Sample figure: 18 coil");
    expect(html).not.toContain("data-session-activity");
    expect(html).toContain('data-simulated-notice="4"');
  });

  it("links related dispatches and tickets to their modules, and flags delays", async () => {
    const detail = (await getProductDetail("PRD-001"))!;
    const html = renderToStaticMarkup(<ProductRelatedRecords activity={detail.activity} unit="coil" />);
    expect(ids(html, "data-related-dispatch")).toEqual(["DSP-1043"]);
    expect(ids(html, "data-related-ticket")).toEqual(["TKT-2041"]);
    expect(html).toMatch(/<a [^>]*href="\/dispatches\/DSP-1043"[^>]*>[\s\S]*DSP-1043/); // M6 (D5): the dispatch's own page
    expect(html).toMatch(/<a [^>]*href="\/tickets\/TKT-2041"[^>]*>[\s\S]*TKT-2041/); // M7: the ticket's own page
    expect(text(html)).toContain("30 coil to Pune");
    expect(text(html)).toContain("Delayed");
    expect(text(html)).toContain("Urgent priority");
  });

  it("explains when nothing refers to the product", async () => {
    const detail = (await getProductDetail("PRD-010"))!;
    const html = renderToStaticMarkup(<ProductRelatedRecords activity={detail.activity} unit="pcs" />);
    expect(text(html)).toContain("No active dispatches include this product.");
    expect(text(html)).toContain("No open support tickets mention this product.");
  });
});

describe("dashboard with simulated adjustments", async () => {
  const [workspace, member] = await Promise.all([getWorkspace(), getCurrentMember()]);
  const productNames = Object.fromEntries(products.map((p) => [p.id, p.name]));
  const view = { workspace, member, productNames, initialActivity: [] as const };
  const live = (ledger: StockAdjustmentLedger) => render(<DashboardLive {...view} />, ledger);

  it("renders cleanly without a simulated-changes notice when there are no adjustments", () => {
    expect(live([])).not.toContain("data-simulated-notice");
  });

  it("shows the simulated-adjustments notice and lists the in-tab stock adjustments in Recent activity", () => {
    const ledger = ledgerOf(["PRD-001", "received", "100"], ["PRD-002", "issued", "64"], ["PRD-003", "received", "10"]);
    const html = live(ledger);
    expect(html).toContain('data-simulated-notice="3"');
    expect(text(html)).toContain("3 simulated stock adjustments in this tab.");
    expect(html).toContain("Copper wire 4 sq mm FR, 90 m coil");
    expect(html).toContain("This browser tab only (demo)");
  });
});

describe("stock adjustments context", () => {
  it("must be used inside its provider", () => {
    function Consumer() {
      useStockAdjustments();
      return null;
    }
    expect(() => renderToStaticMarkup(<Consumer />)).toThrow(/StockAdjustmentsProvider/);
  });
});

describe("product page data", () => {
  it("has the sample stock for every product (adjustments are applied only in the browser)", async () => {
    for (const p of products) expect((await getProductDetail(p.id))?.product).toEqual(p);
  });
});
