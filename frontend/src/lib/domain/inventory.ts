import {
  type DispatchId,
  type ISODateTime,
  type Priority,
  PRIORITY_RANK,
  type ProductId,
  type TicketId,
} from "@/lib/domain/common";
import { type Customer, customerLabel } from "@/lib/domain/customers";
import { type Dispatch, type DispatchStatus, isActiveDispatch, isDelayed } from "@/lib/domain/dispatches";
import { isOpenTicket, type Ticket, type TicketStatus } from "@/lib/domain/tickets";
import { toEpochMs } from "@/lib/domain/time";
import { formatQuantity } from "@/lib/format";

export const PRODUCT_CATEGORIES = [
  "wires-cables",
  "lighting",
  "switchgear",
  "fans",
  "conduits-fittings",
  "tools-fasteners",
] as const;
export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];

export const PRODUCT_CATEGORY_LABELS: Record<ProductCategory, string> = {
  "wires-cables": "Wires & cables",
  lighting: "Lighting",
  switchgear: "Switchgear",
  fans: "Fans",
  "conduits-fittings": "Conduits & fittings",
  "tools-fasteners": "Tools & fasteners",
};

export const STOCK_UNITS = ["pcs", "box", "coil", "pack"] as const;
export type StockUnit = (typeof STOCK_UNITS)[number];

export type Product = {
  id: ProductId;
  sku: string;
  name: string;
  category: ProductCategory;
  unit: StockUnit;
  /** Units available to sell, in `unit`. */
  availableQty: number;
  /** At or below this quantity the product needs reordering. */
  reorderLevel: number;
  updatedAt: ISODateTime;
};

/** True when `value` is shaped like a product ID ("PRD-…"). Says nothing about whether it exists. */
export function isProductId(value: string): value is ProductId {
  return /^PRD-[A-Za-z0-9-]+$/.test(value);
}

/** Derived from quantities, never stored, so it cannot disagree with the stock figures. */
export type StockStatus = "in-stock" | "low" | "out-of-stock";

export const STOCK_STATUS_LABELS: Record<StockStatus, string> = {
  "in-stock": "In stock",
  low: "Low stock",
  "out-of-stock": "Out of stock",
};

export function getStockStatus(product: Pick<Product, "availableQty" | "reorderLevel">): StockStatus {
  if (product.availableQty <= 0) return "out-of-stock";
  if (product.availableQty <= product.reorderLevel) return "low";
  return "in-stock";
}

export type InventorySummary = {
  totalProducts: number;
  /** Above the reorder level. */
  inStock: number;
  /** Above zero but at or below the reorder level. */
  lowStock: number;
  outOfStock: number;
};

export function summarizeInventory(products: readonly Product[]): InventorySummary {
  const statuses = products.map(getStockStatus);
  return {
    totalProducts: products.length,
    inStock: statuses.filter((s) => s === "in-stock").length,
    lowStock: statuses.filter((s) => s === "low").length,
    outOfStock: statuses.filter((s) => s === "out-of-stock").length,
  };
}

/* ─── Reorder alerts ─────────────────────────────────────────────────────────────────────────── */

export type InventoryAlert = {
  productId: Product["id"];
  sku: string;
  name: string;
  unit: StockUnit;
  availableQty: number;
  reorderLevel: number;
  status: "low" | "out-of-stock";
};

/**
 * Every product at or below its reorder level (low or out of stock): out of stock first, then the
 * lowest share of the reorder level; SKU breaks ties. The dashboard's inventory alerts and the
 * inventory page's "Needs attention" figure both come from here.
 */
export function getInventoryAlerts(products: readonly Product[]): InventoryAlert[] {
  return products
    .map((p) => ({ product: p, status: getStockStatus(p) }))
    .filter((entry): entry is { product: Product; status: InventoryAlert["status"] } => entry.status !== "in-stock")
    .sort(
      (a, b) =>
        Number(b.status === "out-of-stock") - Number(a.status === "out-of-stock") ||
        a.product.availableQty / a.product.reorderLevel - b.product.availableQty / b.product.reorderLevel ||
        a.product.sku.localeCompare(b.product.sku),
    )
    .map(({ product: p, status }) => ({
      productId: p.id,
      sku: p.sku,
      name: p.name,
      unit: p.unit,
      availableQty: p.availableQty,
      reorderLevel: p.reorderLevel,
      status,
    }));
}

/* ─── Search and filters ─────────────────────────────────────────────────────────────────────── */

export const STOCK_FILTERS = ["all", "needs-attention", "in-stock", "low", "out-of-stock"] as const;
export type StockFilter = (typeof STOCK_FILTERS)[number];

export const STOCK_FILTER_LABELS: Record<StockFilter, string> = {
  all: "All stock levels",
  "needs-attention": "Needs attention (low or out)",
  "in-stock": STOCK_STATUS_LABELS["in-stock"],
  low: STOCK_STATUS_LABELS.low,
  "out-of-stock": STOCK_STATUS_LABELS["out-of-stock"],
};

export type ProductFilter = {
  /** Free text, matched against name, SKU and category name. */
  query: string;
  category: ProductCategory | "all";
  stock: StockFilter;
};

export const NO_PRODUCT_FILTER: ProductFilter = { query: "", category: "all", stock: "all" };

/** Lower-cased, whitespace-separated search terms; empty for a blank query. */
export function searchTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function isFiltering(filter: ProductFilter): boolean {
  return searchTerms(filter.query).length > 0 || filter.category !== "all" || filter.stock !== "all";
}

function matchesStock(product: Product, stock: StockFilter): boolean {
  if (stock === "all") return true;
  const status = getStockStatus(product);
  return stock === "needs-attention" ? status !== "in-stock" : status === stock;
}

/**
 * Products matching every part of the filter, in their original order. The query matches when
 * every term appears (case-insensitively) in the product's name, SKU or category name.
 */
export function filterProducts(products: readonly Product[], filter: ProductFilter): Product[] {
  const terms = searchTerms(filter.query);
  return products.filter((p) => {
    if (filter.category !== "all" && p.category !== filter.category) return false;
    if (!matchesStock(p, filter.stock)) return false;
    const haystack = `${p.name} ${p.sku} ${PRODUCT_CATEGORY_LABELS[p.category]}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/* ─── Simulated stock adjustments ────────────────────────────────────────────────────────────── */

export const ADJUSTMENT_TYPES = ["received", "issued", "correction"] as const;
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

export const ADJUSTMENT_TYPE_LABELS: Record<AdjustmentType, string> = {
  received: "Stock received",
  issued: "Stock issued",
  correction: "Manual correction",
};

/** Largest quantity one adjustment may move or set (1,00,000). Catches mistyped extra digits. */
export const MAX_ADJUSTMENT_QUANTITY = 100_000;
export const MAX_ADJUSTMENT_REASON_LENGTH = 200;

/** An adjustment exactly as entered in the form, before validation. */
export type StockAdjustmentDraft = {
  /** Any string: an unknown or malformed ID is reported as a validation error. */
  productId: string;
  type: AdjustmentType | null;
  /** As typed. Parsed by parseQuantity. */
  quantity: string;
  reason: string;
};

/**
 * One confirmed simulated adjustment. It exists only in the browser tab's session ledger: nothing
 * is written to the sample records or anywhere else, and `execution` can only be "simulated".
 */
export type StockAdjustment = {
  /** Order of confirmation in this session: 1, 2, 3… Never reused until the ledger is reset. */
  sequence: number;
  productId: ProductId;
  type: AdjustmentType;
  /** As entered: units received or issued, or the counted quantity for a manual correction. */
  quantity: number;
  previousQty: number;
  resultingQty: number;
  /** Normalised (trimmed, single spaces). */
  reason: string;
  execution: "simulated";
};

/** Confirmed adjustments in confirmation order. Append-only: entries are never changed or removed. */
export type StockAdjustmentLedger = readonly StockAdjustment[];

export type AdjustmentField = "product" | "type" | "quantity" | "reason";

export type AdjustmentErrorCode =
  | "product-not-found"
  | "type-missing"
  | "quantity-missing"
  | "quantity-not-whole"
  | "quantity-too-large"
  | "quantity-zero"
  | "quantity-exceeds-stock"
  | "quantity-no-change"
  | "reason-missing"
  | "reason-too-long";

export type AdjustmentErrors = Partial<Record<AdjustmentField, { code: AdjustmentErrorCode; message: string }>>;

/** A valid adjustment, ready to confirm: what it would do to the product's stock. */
export type AdjustmentPreview = {
  /** The product as it stands now (after earlier session adjustments). */
  product: Product;
  type: AdjustmentType;
  quantity: number;
  reason: string;
  previousQty: number;
  resultingQty: number;
  statusBefore: StockStatus;
  statusAfter: StockStatus;
};

export type AdjustmentValidation = { ok: true; preview: AdjustmentPreview } | { ok: false; errors: AdjustmentErrors };

/** Stock after an adjustment: received adds, issued subtracts, a correction sets the counted quantity. */
export function resultingQuantity(currentQty: number, type: AdjustmentType, quantity: number): number {
  switch (type) {
    case "received":
      return currentQty + quantity;
    case "issued":
      return currentQty - quantity;
    case "correction":
      return quantity;
  }
}

export type ParsedQuantity =
  | { ok: true; value: number }
  | { ok: false; code: "quantity-missing" | "quantity-not-whole" | "quantity-too-large" };

/**
 * Parses a typed quantity. Accepts digits, optionally grouped with commas ("1,00,000", "100,000").
 * Rejects signs, decimals, exponents, spaces inside the number, letters and anything above
 * MAX_ADJUSTMENT_QUANTITY.
 */
export function parseQuantity(input: string): ParsedQuantity {
  const text = input.trim();
  if (text === "") return { ok: false, code: "quantity-missing" };
  if (!/^\d+(,\d+)*$/.test(text)) return { ok: false, code: "quantity-not-whole" };
  const value = Number(text.replace(/,/g, ""));
  if (value > MAX_ADJUSTMENT_QUANTITY) return { ok: false, code: "quantity-too-large" };
  return { ok: true, value };
}

/** Trimmed, with every run of whitespace (including line breaks) collapsed to one space. */
export function normalizeReason(reason: string): string {
  return reason.trim().replace(/\s+/g, " ");
}

/**
 * Checks a draft against the products as they stand now (pass the session-adjusted list). Returns
 * a preview of the change, or every problem at once, each with a message for its form field.
 */
export function validateStockAdjustment(products: readonly Product[], draft: StockAdjustmentDraft): AdjustmentValidation {
  const errors: AdjustmentErrors = {};
  const product = products.find((p) => p.id === draft.productId) ?? null;
  const { type } = draft;

  if (!product) {
    errors.product = { code: "product-not-found", message: "This product is not in the sample catalogue, so it cannot be adjusted." };
  }
  if (type === null) {
    errors.type = { code: "type-missing", message: "Choose an adjustment type." };
  }

  const parsed = parseQuantity(draft.quantity);
  if (!parsed.ok) {
    errors.quantity = {
      code: parsed.code,
      message:
        parsed.code === "quantity-missing"
          ? type === "correction"
            ? "Enter the quantity you counted."
            : "Enter a quantity."
          : parsed.code === "quantity-not-whole"
            ? "Enter a whole number, such as 25. Decimals, minus signs and letters are not accepted."
            : `Enter ${formatQuantity(MAX_ADJUSTMENT_QUANTITY)} or less.`,
    };
  } else if (product && type) {
    const qty = parsed.value;
    const stock = `${formatQuantity(product.availableQty)} ${product.unit}`;
    if (type !== "correction" && qty === 0) {
      errors.quantity = { code: "quantity-zero", message: "Enter a quantity of at least 1." };
    } else if (type === "issued" && qty > product.availableQty) {
      errors.quantity = {
        code: "quantity-exceeds-stock",
        message:
          product.availableQty === 0
            ? "This product is out of stock, so nothing can be issued."
            : `Only ${stock} in stock. You can issue up to ${formatQuantity(product.availableQty)}.`,
      };
    } else if (type === "correction" && qty === product.availableQty) {
      errors.quantity = {
        code: "quantity-no-change",
        message: `Current stock is already ${stock}. Enter a different counted quantity, or cancel.`,
      };
    }
  }

  const reason = normalizeReason(draft.reason);
  if (reason === "") {
    errors.reason = { code: "reason-missing", message: "Enter a reason for this adjustment." };
  } else if (reason.length > MAX_ADJUSTMENT_REASON_LENGTH) {
    errors.reason = {
      code: "reason-too-long",
      message: `Shorten the reason to ${MAX_ADJUSTMENT_REASON_LENGTH} characters or fewer (it has ${reason.length}).`,
    };
  }

  if (!product || type === null || !parsed.ok || Object.keys(errors).length > 0) return { ok: false, errors };

  const resultingQty = resultingQuantity(product.availableQty, type, parsed.value);
  return {
    ok: true,
    preview: {
      product,
      type,
      quantity: parsed.value,
      reason,
      previousQty: product.availableQty,
      resultingQty,
      statusBefore: getStockStatus(product),
      statusAfter: getStockStatus({ availableQty: resultingQty, reorderLevel: product.reorderLevel }),
    },
  };
}

/**
 * The products with the session's adjustments applied, in ledger order. Pure: returns a new array
 * and never changes `products` or the ledger. Entries for products not in `products` are skipped,
 * so a page may pass just the products it shows. Throws if an entry would take stock below zero,
 * which recordStockAdjustment never allows.
 */
export function applyStockAdjustments(products: readonly Product[], ledger: StockAdjustmentLedger): Product[] {
  const stock = new Map(products.map((p) => [p.id, p.availableQty]));
  for (const entry of ledger) {
    const current = stock.get(entry.productId);
    if (current === undefined) continue;
    const next = resultingQuantity(current, entry.type, entry.quantity);
    if (next < 0) {
      throw new RangeError(`Adjustment #${entry.sequence} would take ${entry.productId} below zero.`);
    }
    stock.set(entry.productId, next);
  }
  return products.map((p) => {
    const qty = stock.get(p.id) ?? p.availableQty;
    return qty === p.availableQty ? p : { ...p, availableQty: qty };
  });
}

export type RecordAdjustmentResult =
  | { ok: true; ledger: StockAdjustmentLedger; adjustment: StockAdjustment }
  | { ok: false; errors: AdjustmentErrors };

/**
 * Re-validates a draft against stock as it stands after every adjustment already in the ledger,
 * then returns a new ledger with it appended. Existing entries are never changed, reordered or
 * removed, so two issues can never together take out more than was in stock.
 */
export function recordStockAdjustment(
  products: readonly Product[],
  ledger: StockAdjustmentLedger,
  draft: StockAdjustmentDraft,
): RecordAdjustmentResult {
  const validation = validateStockAdjustment(applyStockAdjustments(products, ledger), draft);
  if (!validation.ok) return validation;
  const { preview } = validation;
  const adjustment: StockAdjustment = {
    sequence: ledger.length + 1,
    productId: preview.product.id,
    type: preview.type,
    quantity: preview.quantity,
    previousQty: preview.previousQty,
    resultingQty: preview.resultingQty,
    reason: preview.reason,
    execution: "simulated",
  };
  return { ok: true, ledger: [...ledger, adjustment], adjustment };
}

/** One product's session adjustments, newest first. */
export function adjustmentHistory(ledger: StockAdjustmentLedger, productId: ProductId): StockAdjustment[] {
  return ledger.filter((entry) => entry.productId === productId).reverse();
}

/** How an adjustment changed stock, for display: "+50", "−10", "set to 0". */
export function describeAdjustmentQuantity(adjustment: Pick<StockAdjustment, "type" | "quantity">): string {
  const qty = formatQuantity(adjustment.quantity);
  if (adjustment.type === "received") return `+${qty}`;
  if (adjustment.type === "issued") return `−${qty}`;
  return `set to ${qty}`;
}

/* ─── Related records ────────────────────────────────────────────────────────────────────────── */

export type ProductDispatchLine = {
  dispatchId: DispatchId;
  orderRef: Dispatch["orderRef"];
  status: DispatchStatus;
  /** Units of this product on the dispatch. */
  quantity: number;
  /** Customer name and city; null when the customer record is unavailable. */
  customer: string | null;
  destination: string;
  expectedBy: ISODateTime;
  delayed: boolean;
};

export type ProductTicketLine = {
  ticketId: TicketId;
  subject: string;
  status: TicketStatus;
  priority: Priority;
  customer: string | null;
  createdAt: ISODateTime;
};

export type ProductActivity = {
  /** Active dispatches (scheduled, packed, in transit) that include the product, soonest due first. */
  dispatches: ProductDispatchLine[];
  /** Open tickets that reference the product: highest priority first, then oldest. */
  tickets: ProductTicketLine[];
};

/** The operational records that currently involve a product. Derived from the relationships the records store. */
export function describeProductActivity(
  productId: ProductId,
  records: { dispatches: readonly Dispatch[]; tickets: readonly Ticket[]; customers: readonly Customer[] },
  now: ISODateTime,
): ProductActivity {
  const customers = new Map(records.customers.map((c) => [c.id, c]));
  const customerName = (id: Customer["id"]) => {
    const customer = customers.get(id);
    return customer ? customerLabel(customer) : null;
  };

  const dispatches = records.dispatches
    .filter(isActiveDispatch)
    .flatMap((d) => {
      const item = d.items.find((i) => i.productId === productId);
      return item ? [{ dispatch: d, quantity: item.quantity }] : [];
    })
    .sort((a, b) => toEpochMs(a.dispatch.expectedBy) - toEpochMs(b.dispatch.expectedBy) || a.dispatch.id.localeCompare(b.dispatch.id))
    .map(
      ({ dispatch: d, quantity }): ProductDispatchLine => ({
        dispatchId: d.id,
        orderRef: d.orderRef,
        status: d.status,
        quantity,
        customer: customerName(d.customerId),
        destination: d.destination.city,
        expectedBy: d.expectedBy,
        delayed: isDelayed(d, now),
      }),
    );

  const tickets = records.tickets
    .filter((t) => isOpenTicket(t) && t.related.some((ref) => ref.kind === "product" && ref.id === productId))
    .sort(
      (a, b) =>
        PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] || toEpochMs(a.createdAt) - toEpochMs(b.createdAt),
    )
    .map(
      (t): ProductTicketLine => ({
        ticketId: t.id,
        subject: t.subject,
        status: t.status,
        priority: t.priority,
        customer: customerName(t.customerId),
        createdAt: t.createdAt,
      }),
    );

  return { dispatches, tickets };
}
