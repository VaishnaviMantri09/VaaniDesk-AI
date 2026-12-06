import "server-only";

import { listCustomers } from "@/lib/data/customers";
import { listDispatches } from "@/lib/data/dispatches";
import { copy, findCopy, getDataSnapshot } from "@/lib/data/sample";
import { listTickets } from "@/lib/data/tickets";
import type { ProductId } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import type { Dispatch } from "@/lib/domain/dispatches";
import { describeProductActivity, type Product, type ProductActivity } from "@/lib/domain/inventory";
import type { Ticket } from "@/lib/domain/tickets";
import { products } from "@/lib/mock/products";

/*
 * Read-only, like every data-access function. Simulated stock adjustments, dispatch status changes
 * and ticket updates never reach this layer: they live in the browser tab's session ledgers and are
 * applied on top of these records there.
 */

export async function listProducts(): Promise<Product[]> {
  return copy(products);
}

export async function getProduct(id: ProductId): Promise<Product | null> {
  return findCopy(products, id);
}

export type ProductDetail = {
  product: Product;
  /** Active dispatches and open tickets that involve the product, as of the sample data. */
  activity: ProductActivity;
  /**
   * The sample dispatches that carry the product (any status) and their customers. The browser
   * re-derives `activity.dispatches` from these after applying the tab's simulated status changes.
   */
  dispatchRecords: { dispatches: Dispatch[]; customers: Customer[] };
  /**
   * The sample tickets that mention the product (any status, since a session can reopen a resolved
   * one) and their customers. The browser re-derives `activity.tickets` from these after applying
   * the tab's simulated ticket updates.
   */
  ticketRecords: { tickets: Ticket[]; customers: Customer[] };
};

/** A product with the records that currently involve it; null for an unknown ID. */
export async function getProductDetail(id: ProductId): Promise<ProductDetail | null> {
  const [product, snapshot, dispatches, tickets, customers] = await Promise.all([
    getProduct(id),
    getDataSnapshot(),
    listDispatches(),
    listTickets(),
    listCustomers(),
  ]);
  if (!product) return null;
  const carrying = dispatches.filter((d) => d.items.some((item) => item.productId === product.id));
  const customerIds = new Set(carrying.map((d) => d.customerId));
  const mentioning = tickets.filter((t) => t.related.some((ref) => ref.kind === "product" && ref.id === product.id));
  const ticketCustomerIds = new Set(mentioning.map((t) => t.customerId));
  return {
    product,
    activity: describeProductActivity(product.id, { dispatches, tickets, customers }, snapshot.asOf),
    dispatchRecords: { dispatches: carrying, customers: customers.filter((c) => customerIds.has(c.id)) },
    ticketRecords: { tickets: mentioning, customers: customers.filter((c) => ticketCustomerIds.has(c.id)) },
  };
}
