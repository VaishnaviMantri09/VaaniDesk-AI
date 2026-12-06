import type { ISODateTime, ProductId } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import {
  type Dispatch,
  DISPATCH_STATUS_LABELS,
  DISPATCH_STATUSES,
  type DispatchMember,
  type DispatchStatus,
  type DispatchTiming,
  dispatchTiming,
} from "@/lib/domain/dispatches";
import { type Product, searchTerms, type StockUnit } from "@/lib/domain/inventory";

/*
 * The dispatch list's view model: each dispatch with its customer, products and delivery staff
 * resolved to names, plus search and filters. Kept apart from dispatches.ts because it reads
 * product records, and inventory.ts already depends on dispatches.ts.
 */

export type DispatchLine = {
  productId: ProductId;
  /** The product name, or "Unknown product (PRD-…)" when the record is unavailable. */
  name: string;
  sku: string | null;
  quantity: number;
  unit: StockUnit | null;
};

export type DispatchRow = {
  dispatch: Dispatch;
  /** The customer's name, or "Unknown customer (CUS-…)" when the record is unavailable. */
  customer: string;
  lines: DispatchLine[];
  /** Delivery staff name; "Unknown team member (TM-…)" when unavailable; null when unassigned. */
  assignee: string | null;
  timing: DispatchTiming;
};

export type DispatchListRecords = {
  customers: readonly Pick<Customer, "id" | "name">[];
  products: readonly Pick<Product, "id" | "sku" | "name" | "unit">[];
  members: readonly Pick<DispatchMember, "id" | "name">[];
};

/**
 * Every dispatch as a list row, in the order given. Missing related records degrade to labelled
 * placeholders instead of failing, so one broken reference never hides a dispatch.
 */
export function describeDispatches(dispatches: readonly Dispatch[], records: DispatchListRecords, now: ISODateTime): DispatchRow[] {
  const customers = new Map(records.customers.map((c) => [c.id, c]));
  const products = new Map(records.products.map((p) => [p.id, p]));
  const members = new Map(records.members.map((m) => [m.id, m]));
  return dispatches.map((d) => ({
    dispatch: d,
    customer: customers.get(d.customerId)?.name ?? `Unknown customer (${d.customerId})`,
    lines: d.items.map((item): DispatchLine => {
      const product = products.get(item.productId);
      return {
        productId: item.productId,
        name: product?.name ?? `Unknown product (${item.productId})`,
        sku: product?.sku ?? null,
        quantity: item.quantity,
        unit: product?.unit ?? null,
      };
    }),
    assignee: d.assigneeId === null ? null : (members.get(d.assigneeId)?.name ?? `Unknown team member (${d.assigneeId})`),
    timing: dispatchTiming(d, now),
  }));
}

/* ─── Search and filters ─────────────────────────────────────────────────────────────────────── */

export const DISPATCH_STATUS_FILTERS = ["all", "active", ...DISPATCH_STATUSES] as const;
export type DispatchStatusFilter = (typeof DISPATCH_STATUS_FILTERS)[number];

export const DISPATCH_STATUS_FILTER_LABELS: Record<DispatchStatusFilter, string> = {
  all: "All statuses",
  active: "Active (scheduled, packed or in transit)",
  ...DISPATCH_STATUS_LABELS,
};

export const DISPATCH_TIMING_FILTERS = ["any", "delayed", "due-today", "delivered-today"] as const;
export type DispatchTimingFilter = (typeof DISPATCH_TIMING_FILTERS)[number];

export const DISPATCH_TIMING_FILTER_LABELS: Record<DispatchTimingFilter, string> = {
  any: "Any timing",
  delayed: "Delayed",
  "due-today": "Due today",
  "delivered-today": "Delivered today",
};

export type DispatchFilter = {
  /** Free text, matched against dispatch ID, order reference, customer, city, product names and SKUs. */
  query: string;
  status: DispatchStatusFilter;
  timing: DispatchTimingFilter;
};

export const NO_DISPATCH_FILTER: DispatchFilter = { query: "", status: "all", timing: "any" };

export function isDispatchFiltering(filter: DispatchFilter): boolean {
  return searchTerms(filter.query).length > 0 || filter.status !== "all" || filter.timing !== "any";
}

function matchesStatus(status: DispatchStatus, timing: DispatchTiming, filter: DispatchStatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "active") return timing.active;
  return status === filter;
}

function matchesTiming(timing: DispatchTiming, filter: DispatchTimingFilter): boolean {
  switch (filter) {
    case "any":
      return true;
    case "delayed":
      return timing.delayed;
    case "due-today":
      return timing.dueToday;
    case "delivered-today":
      return timing.deliveredToday;
  }
}

/**
 * Rows matching every part of the filter, in their original order. The query matches when every
 * term appears (case-insensitively) somewhere in the row's searchable text.
 */
export function filterDispatchRows(rows: readonly DispatchRow[], filter: DispatchFilter): DispatchRow[] {
  const terms = searchTerms(filter.query);
  return rows.filter((row) => {
    const { dispatch: d, timing } = row;
    if (!matchesStatus(d.status, timing, filter.status) || !matchesTiming(timing, filter.timing)) return false;
    const haystack = [
      d.id,
      d.orderRef,
      row.customer,
      d.destination.city,
      ...row.lines.flatMap((line) => [line.name, line.sku ?? ""]),
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}
