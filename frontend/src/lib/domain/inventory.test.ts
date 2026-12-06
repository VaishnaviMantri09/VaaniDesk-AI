import { describe, expect, it } from "vitest";

import { listProducts } from "@/lib/data/inventory";
import type { Customer } from "@/lib/domain/customers";
import type { Dispatch } from "@/lib/domain/dispatches";
import {
  adjustmentHistory,
  applyStockAdjustments,
  describeAdjustmentQuantity,
  describeProductActivity,
  filterProducts,
  getInventoryAlerts,
  getStockStatus,
  isFiltering,
  isProductId,
  MAX_ADJUSTMENT_QUANTITY,
  NO_PRODUCT_FILTER,
  parseQuantity,
  type Product,
  PRODUCT_CATEGORIES,
  PRODUCT_CATEGORY_LABELS,
  type ProductFilter,
  recordStockAdjustment,
  resultingQuantity,
  type StockAdjustmentDraft,
  type StockAdjustmentLedger,
  validateStockAdjustment,
} from "@/lib/domain/inventory";
import type { Ticket } from "@/lib/domain/tickets";

const NOW = "2026-12-01T11:30:00+05:30";

const product = (id: string, availableQty: number, reorderLevel: number, extra: Partial<Product> = {}): Product => ({
  id: id as Product["id"],
  sku: `SKU-${id}`,
  name: `Product ${id}`,
  category: "lighting",
  unit: "pcs",
  availableQty,
  reorderLevel,
  updatedAt: NOW,
  ...extra,
});

const draft = (productId: string, type: StockAdjustmentDraft["type"], quantity: string, reason = "Supplier delivery"): StockAdjustmentDraft => ({
  productId,
  type,
  quantity,
  reason,
});

/** Records drafts one after another, failing the test if any is rejected. */
function recordAll(products: readonly Product[], drafts: StockAdjustmentDraft[]): StockAdjustmentLedger {
  let ledger: StockAdjustmentLedger = [];
  for (const d of drafts) {
    const result = recordStockAdjustment(products, ledger, d);
    if (!result.ok) throw new Error(`Rejected ${JSON.stringify(d)}: ${JSON.stringify(result.errors)}`);
    ledger = result.ledger;
  }
  return ledger;
}

const sample = await listProducts();

describe("identifiers and labels", () => {
  it("names every category", () => {
    for (const category of PRODUCT_CATEGORIES) expect(PRODUCT_CATEGORY_LABELS[category]).toMatch(/^[A-Z]/);
  });

  it("recognises product-shaped IDs only", () => {
    expect(isProductId("PRD-001")).toBe(true);
    for (const value of ["", "PRD-", "DSP-1043", "prd-001", "PRD-001/../x", "PRD 001"]) expect(isProductId(value), value).toBe(false);
  });
});

describe("reorder alerts", () => {
  it("lists low and out-of-stock products: out of stock first, then lowest share of the reorder level, then SKU", () => {
    const alerts = getInventoryAlerts([
      product("A", 0, 10, { sku: "B-2" }),
      product("B", 0, 10, { sku: "A-1" }),
      product("C", 5, 10),
      product("D", 9, 10),
      product("E", 2, 10),
      product("F", 11, 10),
    ]);
    expect(alerts.map((a) => a.productId)).toEqual(["B", "A", "E", "C", "D"]);
    expect(alerts.map((a) => a.status)).toEqual(["out-of-stock", "out-of-stock", "low", "low", "low"]);
  });

  it("matches the designed sample picture (6 alerts)", () => {
    // Same order the Milestone 4 dashboard test locks: 12/25, 120/150, 18/20, 35/35.
    expect(getInventoryAlerts(sample).map((a) => a.productId)).toEqual(["PRD-010", "PRD-001", "PRD-014", "PRD-006", "PRD-003", "PRD-011"]);
  });
});

describe("filterProducts", () => {
  const f = (patch: Partial<ProductFilter>) => filterProducts(sample, { ...NO_PRODUCT_FILTER, ...patch }).map((p) => p.id);

  it("returns every product, in order, when nothing is filtered", () => {
    expect(f({})).toEqual(sample.map((p) => p.id));
    expect(f({ query: "   " })).toEqual(sample.map((p) => p.id));
    expect(isFiltering(NO_PRODUCT_FILTER)).toBe(false);
    expect(isFiltering({ ...NO_PRODUCT_FILTER, query: "  " })).toBe(false);
  });

  it("searches name, SKU and category name, case-insensitively", () => {
    expect(f({ query: "exhaust" })).toEqual(["PRD-014"]);
    expect(f({ query: "sg-mcb" })).toEqual(["PRD-009", "PRD-010"]);
    expect(f({ query: "CU40" })).toEqual(["PRD-003"]);
    expect(f({ query: "switchgear" })).toEqual(["PRD-009", "PRD-010", "PRD-011", "PRD-012"]);
    expect(f({ query: "Conduits & fittings" })).toEqual(["PRD-017", "PRD-018", "PRD-019", "PRD-020"]);
  });

  it("requires every search term to match", () => {
    expect(f({ query: "copper  4 sq" })).toEqual(["PRD-003"]);
    expect(f({ query: "led 50" })).toEqual(["PRD-008"]);
    expect(f({ query: "copper fan" })).toEqual([]);
  });

  it("filters by category and by stock status, including the needs-attention group", () => {
    expect(f({ category: "fans" })).toEqual(["PRD-013", "PRD-014", "PRD-015", "PRD-016"]);
    expect(f({ stock: "out-of-stock" })).toEqual(["PRD-001", "PRD-010"]);
    expect(f({ stock: "low" })).toEqual(["PRD-003", "PRD-006", "PRD-011", "PRD-014"]);
    expect(f({ stock: "needs-attention" })).toEqual(["PRD-001", "PRD-003", "PRD-006", "PRD-010", "PRD-011", "PRD-014"]);
    expect(f({ stock: "in-stock" })).toHaveLength(18);
  });

  it("combines search, category and status, and returns nothing when they exclude each other", () => {
    expect(f({ query: "wire", category: "wires-cables", stock: "needs-attention" })).toEqual(["PRD-001", "PRD-003"]);
    expect(f({ category: "lighting", stock: "out-of-stock" })).toEqual([]);
    expect(isFiltering({ ...NO_PRODUCT_FILTER, stock: "low" })).toBe(true);
  });

  it("uses current (adjusted) stock and never mutates its input", () => {
    const before = structuredClone(sample);
    const restocked = applyStockAdjustments(sample, recordAll(sample, [draft("PRD-001", "received", "100")]));
    expect(filterProducts(restocked, { ...NO_PRODUCT_FILTER, stock: "out-of-stock" }).map((p) => p.id)).toEqual(["PRD-010"]);
    expect(sample).toEqual(before);
  });
});

describe("stock classification at the reorder boundary", () => {
  it("is low at the reorder level, in stock one above it, out of stock at zero", () => {
    expect(getStockStatus(product("A", 11, 10))).toBe("in-stock");
    expect(getStockStatus(product("A", 10, 10))).toBe("low");
    expect(getStockStatus(product("A", 1, 10))).toBe("low");
    expect(getStockStatus(product("A", 0, 10))).toBe("out-of-stock");
  });

  it("re-classifies after each kind of adjustment", () => {
    const p = [product("A", 10, 10)];
    const preview = (d: StockAdjustmentDraft) => {
      const v = validateStockAdjustment(p, d);
      if (!v.ok) throw new Error(JSON.stringify(v.errors));
      return [v.preview.statusBefore, v.preview.statusAfter, v.preview.resultingQty];
    };
    expect(preview(draft("A", "received", "1"))).toEqual(["low", "in-stock", 11]);
    expect(preview(draft("A", "issued", "9"))).toEqual(["low", "low", 1]);
    expect(preview(draft("A", "issued", "10"))).toEqual(["low", "out-of-stock", 0]);
    expect(preview(draft("A", "correction", "25"))).toEqual(["low", "in-stock", 25]);
    expect(preview(draft("A", "correction", "0"))).toEqual(["low", "out-of-stock", 0]);
  });
});

describe("resultingQuantity", () => {
  it("adds received stock, subtracts issued stock and sets a counted correction", () => {
    expect(resultingQuantity(18, "received", 50)).toBe(68);
    expect(resultingQuantity(18, "issued", 18)).toBe(0);
    expect(resultingQuantity(18, "correction", 3)).toBe(3);
    expect(resultingQuantity(0, "correction", 0)).toBe(0);
  });
});

describe("parseQuantity", () => {
  it("accepts whole numbers, with or without comma grouping, up to 1,00,000", () => {
    expect(parseQuantity("25")).toEqual({ ok: true, value: 25 });
    expect(parseQuantity("  7 ")).toEqual({ ok: true, value: 7 });
    expect(parseQuantity("0")).toEqual({ ok: true, value: 0 });
    expect(parseQuantity("1,000")).toEqual({ ok: true, value: 1000 });
    expect(parseQuantity("1,00,000")).toEqual({ ok: true, value: MAX_ADJUSTMENT_QUANTITY });
    expect(parseQuantity("100000")).toEqual({ ok: true, value: 100_000 });
  });

  it("rejects blanks, decimals, signs, exponents, separators in the wrong place and letters", () => {
    expect(parseQuantity("")).toEqual({ ok: false, code: "quantity-missing" });
    expect(parseQuantity("   ")).toEqual({ ok: false, code: "quantity-missing" });
    for (const input of ["2.5", "2.0", "-5", "+5", "1e3", "abc", "12a", "1 000", ",5", "5,", "1,,000", "०५", "Infinity", "NaN", "0x10"]) {
      expect(parseQuantity(input), input).toEqual({ ok: false, code: "quantity-not-whole" });
    }
  });

  it("rejects anything above the limit, including absurdly long numbers", () => {
    expect(parseQuantity("100001")).toEqual({ ok: false, code: "quantity-too-large" });
    expect(parseQuantity("1,00,001")).toEqual({ ok: false, code: "quantity-too-large" });
    expect(parseQuantity("9".repeat(400))).toEqual({ ok: false, code: "quantity-too-large" });
  });
});

describe("validateStockAdjustment", () => {
  const stock = [product("A", 18, 20, { unit: "coil" }), product("Z", 0, 10)];
  const codes = (d: StockAdjustmentDraft) => {
    const v = validateStockAdjustment(stock, d);
    return v.ok ? "ok" : Object.fromEntries(Object.entries(v.errors).map(([field, e]) => [field, e.code]));
  };

  it("previews a valid adjustment with before and after figures and a normalised reason", () => {
    const v = validateStockAdjustment(stock, draft("A", "received", "50", "  Supplier   delivery\n invoice 42 "));
    expect(v).toEqual({
      ok: true,
      preview: {
        product: stock[0],
        type: "received",
        quantity: 50,
        reason: "Supplier delivery invoice 42",
        previousQty: 18,
        resultingQty: 68,
        statusBefore: "low",
        statusAfter: "in-stock",
      },
    });
  });

  it("rejects unknown or malformed product IDs", () => {
    expect(codes(draft("PRD-999", "received", "5"))).toEqual({ product: "product-not-found" });
    expect(codes(draft("", "received", "5"))).toEqual({ product: "product-not-found" });
  });

  it("requires an adjustment type", () => {
    expect(codes(draft("A", null, "5"))).toEqual({ type: "type-missing" });
  });

  it("rejects zero for received and issued stock, but allows a counted zero", () => {
    expect(codes(draft("A", "received", "0"))).toEqual({ quantity: "quantity-zero" });
    expect(codes(draft("A", "issued", "0"))).toEqual({ quantity: "quantity-zero" });
    expect(codes(draft("A", "correction", "0"))).toBe("ok");
  });

  it("never lets stock go negative: issuing is capped at current stock", () => {
    expect(codes(draft("A", "issued", "18"))).toBe("ok");
    expect(codes(draft("A", "issued", "19"))).toEqual({ quantity: "quantity-exceeds-stock" });
    expect(codes(draft("Z", "issued", "1"))).toEqual({ quantity: "quantity-exceeds-stock" });
  });

  it("rejects a correction that matches current stock (no-op)", () => {
    expect(codes(draft("A", "correction", "18"))).toEqual({ quantity: "quantity-no-change" });
    expect(codes(draft("Z", "correction", "0"))).toEqual({ quantity: "quantity-no-change" });
    expect(codes(draft("A", "correction", "17"))).toBe("ok");
  });

  it("enforces the 1,00,000 limit for every type", () => {
    for (const type of ["received", "issued", "correction"] as const) {
      expect(codes(draft("A", type, "100001")), type).toEqual({ quantity: "quantity-too-large" });
    }
    expect(codes(draft("A", "received", "100000"))).toBe("ok");
  });

  it("requires a reason of 200 characters or fewer after trimming", () => {
    expect(codes(draft("A", "received", "5", ""))).toEqual({ reason: "reason-missing" });
    expect(codes(draft("A", "received", "5", "  \n\t "))).toEqual({ reason: "reason-missing" });
    expect(codes(draft("A", "received", "5", "x".repeat(200)))).toBe("ok");
    expect(codes(draft("A", "received", "5", ` ${"x".repeat(200)}   `))).toBe("ok");
    expect(codes(draft("A", "received", "5", "x".repeat(201)))).toEqual({ reason: "reason-too-long" });
  });

  it("reports every problem at once, each with a readable message", () => {
    const v = validateStockAdjustment(stock, draft("A", null, "2.5", " "));
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(Object.keys(v.errors).sort()).toEqual(["quantity", "reason", "type"]);
    expect(v.errors.type?.message).toBe("Choose an adjustment type.");
    expect(v.errors.quantity?.message).toBe("Enter a whole number, such as 25. Decimals, minus signs and letters are not accepted.");
    expect(v.errors.reason?.message).toBe("Enter a reason for this adjustment.");
  });

  it("explains limits in the product's unit with Indian digit grouping", () => {
    const message = (d: StockAdjustmentDraft) => {
      const v = validateStockAdjustment(stock, d);
      return v.ok ? null : v.errors.quantity?.message;
    };
    expect(message(draft("A", "issued", "19"))).toBe("Only 18 coil in stock. You can issue up to 18.");
    expect(message(draft("Z", "issued", "3"))).toBe("This product is out of stock, so nothing can be issued.");
    expect(message(draft("A", "correction", "18"))).toBe("Current stock is already 18 coil. Enter a different counted quantity, or cancel.");
    expect(message(draft("A", "received", "200000"))).toBe("Enter 1,00,000 or less.");
    expect(message(draft("A", "correction", ""))).toBe("Enter the quantity you counted.");
    expect(message(draft("A", "received", ""))).toBe("Enter a quantity.");
  });
});

describe("session ledger", () => {
  it("records confirmed adjustments in order with product, type, entered and resulting quantities and reason", () => {
    const ledger = recordAll(sample, [
      draft("PRD-003", "received", "50", "Supplier delivery"),
      draft("PRD-003", "issued", "8", "Counter sale"),
      draft("PRD-011", "correction", "0", "Stock count found none"),
    ]);
    expect(ledger).toEqual([
      { sequence: 1, productId: "PRD-003", type: "received", quantity: 50, previousQty: 18, resultingQty: 68, reason: "Supplier delivery", execution: "simulated" },
      { sequence: 2, productId: "PRD-003", type: "issued", quantity: 8, previousQty: 68, resultingQty: 60, reason: "Counter sale", execution: "simulated" },
      { sequence: 3, productId: "PRD-011", type: "correction", quantity: 0, previousQty: 35, resultingQty: 0, reason: "Stock count found none", execution: "simulated" },
    ]);
  });

  it("is append-only: recording returns a new ledger and leaves earlier entries untouched", () => {
    const first = recordAll(sample, [draft("PRD-005", "issued", "50")]);
    const snapshot = structuredClone(first);
    const next = recordStockAdjustment(sample, first, draft("PRD-005", "issued", "25"));
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    expect(next.ledger).not.toBe(first);
    expect(first).toEqual(snapshot);
    expect(next.ledger.slice(0, 1)).toEqual(snapshot);
    expect(next.adjustment).toBe(next.ledger[1]);
  });

  it("leaves the ledger unchanged when an adjustment is rejected", () => {
    const ledger = recordAll(sample, [draft("PRD-005", "issued", "50")]);
    const result = recordStockAdjustment(sample, ledger, draft("PRD-005", "issued", "abc"));
    expect(result).toEqual({ ok: false, errors: { quantity: expect.objectContaining({ code: "quantity-not-whole" }) } });
    expect(ledger).toHaveLength(1);
  });

  it("re-validates against adjusted stock: two issues can never take out more than was available", () => {
    // PRD-003 has 18 coil. Each issue of 10 is valid on its own; together they are not.
    const afterFirst = recordAll(sample, [draft("PRD-003", "issued", "10")]);
    const second = recordStockAdjustment(sample, afterFirst, draft("PRD-003", "issued", "10"));
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.errors.quantity).toEqual({ code: "quantity-exceeds-stock", message: "Only 8 coil in stock. You can issue up to 8." });
    expect(recordAll(sample, [draft("PRD-003", "issued", "10"), draft("PRD-003", "issued", "8")]).at(-1)?.resultingQty).toBe(0);
  });

  it("rejects a correction that would not change the adjusted stock (duplicate correction)", () => {
    const ledger = recordAll(sample, [draft("PRD-011", "correction", "30")]);
    const duplicate = recordStockAdjustment(sample, ledger, draft("PRD-011", "correction", "30"));
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.errors.quantity?.code).toBe("quantity-no-change");
  });

  it("rejects adjustments for products that do not exist", () => {
    expect(recordStockAdjustment(sample, [], draft("PRD-999", "received", "5")).ok).toBe(false);
  });

  it("numbers entries by confirmation order", () => {
    const ledger = recordAll(sample, [draft("PRD-001", "received", "5"), draft("PRD-002", "received", "5"), draft("PRD-001", "issued", "5")]);
    expect(ledger.map((e) => e.sequence)).toEqual([1, 2, 3]);
  });
});

describe("applyStockAdjustments", () => {
  it("applies the ledger in order and changes only the adjusted products", () => {
    const ledger = recordAll(sample, [draft("PRD-001", "received", "100"), draft("PRD-001", "issued", "30"), draft("PRD-012", "correction", "19")]);
    const adjusted = applyStockAdjustments(sample, ledger);
    expect(adjusted.find((p) => p.id === "PRD-001")?.availableQty).toBe(70);
    expect(adjusted.find((p) => p.id === "PRD-012")?.availableQty).toBe(19);
    const untouched = (list: Product[]) => list.filter((p) => p.id !== "PRD-001" && p.id !== "PRD-012");
    expect(untouched(adjusted)).toEqual(untouched(sample));
    // Every other field of an adjusted product stays as recorded in the sample data.
    expect({ ...adjusted.find((p) => p.id === "PRD-001"), availableQty: 0 }).toEqual(sample.find((p) => p.id === "PRD-001"));
  });

  it("agrees with the resulting quantity stored on each ledger entry", () => {
    const ledger = recordAll(sample, [draft("PRD-006", "received", "40"), draft("PRD-006", "issued", "160"), draft("PRD-006", "correction", "12")]);
    for (let i = 1; i <= ledger.length; i++) {
      const entry = ledger[i - 1];
      expect(applyStockAdjustments(sample, ledger.slice(0, i)).find((p) => p.id === entry.productId)?.availableQty).toBe(entry.resultingQty);
    }
  });

  it("never mutates the products or the ledger, and returns JSON-compatible records", () => {
    const products = structuredClone(sample);
    const ledger = recordAll(products, [draft("PRD-001", "received", "10")]);
    const ledgerCopy = structuredClone(ledger);
    const adjusted = applyStockAdjustments(products, ledger);
    expect(adjusted).not.toBe(products);
    expect(products).toEqual(sample);
    expect(ledger).toEqual(ledgerCopy);
    expect(JSON.parse(JSON.stringify(adjusted))).toStrictEqual(adjusted);
  });

  it("returns an equal list for an empty ledger", () => {
    expect(applyStockAdjustments(sample, [])).toEqual(sample);
  });

  it("skips entries for products not in the list, so a page can pass a subset", () => {
    const ledger = recordAll(sample, [draft("PRD-001", "received", "10"), draft("PRD-002", "issued", "4")]);
    const only = applyStockAdjustments(sample.filter((p) => p.id === "PRD-002"), ledger);
    expect(only.map((p) => [p.id, p.availableQty])).toEqual([["PRD-002", 60]]);
  });

  it("refuses a ledger that would make stock negative (never produced by recordStockAdjustment)", () => {
    const forged: StockAdjustmentLedger = [
      { sequence: 1, productId: "PRD-003", type: "issued", quantity: 19, previousQty: 18, resultingQty: -1, reason: "x", execution: "simulated" },
    ];
    expect(() => applyStockAdjustments(sample, forged)).toThrow(RangeError);
  });
});

describe("adjustment history", () => {
  it("lists one product's session adjustments, newest first", () => {
    const ledger = recordAll(sample, [draft("PRD-003", "received", "5"), draft("PRD-004", "received", "5"), draft("PRD-003", "issued", "2")]);
    expect(adjustmentHistory(ledger, "PRD-003").map((e) => e.sequence)).toEqual([3, 1]);
    expect(adjustmentHistory(ledger, "PRD-010")).toEqual([]);
    expect(ledger.map((e) => e.sequence)).toEqual([1, 2, 3]); // the ledger itself is not reordered
  });

  it("describes each change for display", () => {
    expect(describeAdjustmentQuantity({ type: "received", quantity: 1500 })).toBe("+1,500");
    expect(describeAdjustmentQuantity({ type: "issued", quantity: 8 })).toBe("−8");
    expect(describeAdjustmentQuantity({ type: "correction", quantity: 0 })).toBe("set to 0");
  });
});

describe("describeProductActivity", () => {
  const customers: Customer[] = [
    { id: "CUS-1", name: "Acme Electricals", contactName: "A. Contact", type: "retailer", city: "Pune", state: "Maharashtra", preferredLanguage: "mr-IN" },
  ];
  const dispatch = (id: string, status: Dispatch["status"], expectedBy: string, items: Dispatch["items"]): Dispatch => ({
    id: id as Dispatch["id"],
    orderRef: `SO-${id}`,
    customerId: "CUS-1",
    destination: { city: "Nashik", state: "Maharashtra" },
    items,
    status,
    assigneeId: null,
    createdAt: "2026-11-25T10:00:00+05:30",
    scheduledFor: "2026-11-26T10:00:00+05:30",
    expectedBy,
    dispatchedAt: null,
    deliveredAt: null,
    updatedAt: "2026-11-25T10:00:00+05:30",
  });
  const ticket = (id: string, status: Ticket["status"], priority: Ticket["priority"], createdAt: string, related: Ticket["related"]): Ticket => ({
    id: id as Ticket["id"],
    customerId: "CUS-9",
    subject: `Subject ${id}`,
    summary: "Summary",
    category: "product-quality",
    priority,
    status,
    channel: "phone",
    language: "en-IN",
    assigneeId: null,
    related,
    createdAt,
    updatedAt: createdAt,
    resolvedAt: null,
  });

  const activity = describeProductActivity(
    "PRD-A" as Product["id"],
    {
      customers,
      dispatches: [
        dispatch("DSP-3", "in-transit", "2026-12-02T10:00:00+05:30", [{ productId: "PRD-A" as Product["id"], quantity: 5 }]),
        dispatch("DSP-1", "scheduled", "2026-11-30T10:00:00+05:30", [{ productId: "PRD-A" as Product["id"], quantity: 7 }]),
        dispatch("DSP-2", "delivered", "2026-11-29T10:00:00+05:30", [{ productId: "PRD-A" as Product["id"], quantity: 9 }]),
        dispatch("DSP-4", "packed", "2026-12-01T10:00:00+05:30", [{ productId: "PRD-B" as Product["id"], quantity: 9 }]),
      ],
      tickets: [
        ticket("TKT-1", "open", "medium", "2026-11-28T10:00:00+05:30", [{ kind: "product", id: "PRD-A" as Product["id"] }]),
        ticket("TKT-2", "resolved", "urgent", "2026-11-27T10:00:00+05:30", [{ kind: "product", id: "PRD-A" as Product["id"] }]),
        ticket("TKT-3", "in-progress", "high", "2026-11-30T10:00:00+05:30", [{ kind: "dispatch", id: "DSP-1" }, { kind: "product", id: "PRD-A" as Product["id"] }]),
        ticket("TKT-4", "open", "urgent", "2026-11-26T10:00:00+05:30", [{ kind: "product", id: "PRD-B" as Product["id"] }]),
      ],
    },
    NOW,
  );

  it("lists active dispatches carrying the product, soonest due first, flagging delays", () => {
    expect(activity.dispatches).toEqual([
      { dispatchId: "DSP-1", orderRef: "SO-DSP-1", status: "scheduled", quantity: 7, customer: "Acme Electricals, Pune", destination: "Nashik", expectedBy: "2026-11-30T10:00:00+05:30", delayed: true },
      { dispatchId: "DSP-3", orderRef: "SO-DSP-3", status: "in-transit", quantity: 5, customer: "Acme Electricals, Pune", destination: "Nashik", expectedBy: "2026-12-02T10:00:00+05:30", delayed: false },
    ]);
  });

  it("lists open tickets referencing the product, highest priority first; unknown customers are null", () => {
    expect(activity.tickets.map((t) => [t.ticketId, t.priority, t.customer])).toEqual([
      ["TKT-3", "high", null],
      ["TKT-1", "medium", null],
    ]);
  });
});
