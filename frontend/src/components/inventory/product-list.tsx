import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronRight, PackageSearch } from "lucide-react";

import { StockStatusBadge } from "@/components/inventory/stock-status-badge";
import { Button } from "@/components/ui/button";
import type { ProductId } from "@/lib/domain/common";
import {
  getStockStatus,
  type Product,
  PRODUCT_CATEGORY_LABELS,
  type ProductFilter,
  searchTerms,
  STOCK_FILTER_LABELS,
} from "@/lib/domain/inventory";
import { formatQuantity } from "@/lib/format";
import { productHref } from "@/lib/navigation";

type ProductListProps = {
  /** Products to show, already filtered and with session adjustments applied. */
  products: readonly Product[];
  /** Sample (unadjusted) quantities by ID, for products changed by a simulated adjustment. */
  sampleQty: ReadonlyMap<ProductId, number>;
  filter: ProductFilter;
  onClearFilters: () => void;
  /** The row action (the Adjust button). */
  action: (product: Product) => ReactNode;
};

/**
 * Simplified product list: displays product name, stock quantity, and stock status clearly.
 * Less frequently used fields (SKU, category, reorder level, history) live on each product's detail page.
 */
export function ProductList({ products, sampleQty, filter, onClearFilters, action }: ProductListProps) {
  if (products.length === 0) return <EmptyState filter={filter} onClearFilters={onClearFilters} />;

  return (
    <div className="@container">
      {/* Desktop / tablet table */}
      <div className="hidden overflow-hidden rounded-xl border bg-card shadow-xs @xl:block">
        <table className="w-full text-sm" data-product-table="">
          <caption className="sr-only">Products with stock quantity and status</caption>
          <thead className="border-b bg-muted/40 text-left text-xs font-medium text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Product
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                Stock
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Status
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {products.map((p) => (
              <tr key={p.id} data-product-row={p.id} className="align-middle transition-colors hover:bg-muted/25">
                <th scope="row" className="px-4 py-3.5 text-left font-normal">
                  <Link
                    href={productHref(p.id)}
                    className="group inline-flex items-center gap-1 rounded-sm font-medium text-pretty text-foreground hover:text-primary hover:underline hover:underline-offset-4"
                  >
                    <span>{p.name}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                    />
                  </Link>
                </th>
                <td className="px-4 py-3.5 text-right whitespace-nowrap tabular-nums">
                  <Available product={p} sampleQty={sampleQty.get(p.id)} />
                </td>
                <td className="px-4 py-3.5">
                  <StockStatusBadge status={getStockStatus(p)} />
                </td>
                <td className="px-4 py-3.5 text-right">{action(p)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <ul className="space-y-2.5 @xl:hidden" data-product-cards="">
        {products.map((p) => (
          <li key={p.id} data-product-card={p.id} className="rounded-xl border bg-card p-4 shadow-xs">
            <div className="flex items-start justify-between gap-3">
              <Link
                href={productHref(p.id)}
                className="min-w-0 rounded-sm text-sm font-medium text-pretty text-foreground hover:text-primary hover:underline hover:underline-offset-4"
              >
                {p.name}
              </Link>
              <StockStatusBadge status={getStockStatus(p)} className="shrink-0" />
            </div>
            <div className="mt-3 flex items-center justify-between gap-3">
              <div className="text-sm tabular-nums">
                <Available product={p} sampleQty={sampleQty.get(p.id)} />
              </div>
              {action(p)}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Current quantity; when a simulated adjustment changed it, also states the original sample figure. */
function Available({ product, sampleQty }: { product: Product; sampleQty: number | undefined }) {
  return (
    <>
      <span className="font-semibold text-foreground">
        {formatQuantity(product.availableQty)} {product.unit}
      </span>
      {sampleQty !== undefined && (
        <span className="block text-xs font-normal text-muted-foreground">
          Demo change · was {formatQuantity(sampleQty)}
        </span>
      )}
    </>
  );
}

function EmptyState({ filter, onClearFilters }: { filter: ProductFilter; onClearFilters: () => void }) {
  const query = searchTerms(filter.query).join(" ");
  const applied = [
    query && `matching “${query}”`,
    filter.category !== "all" && `in ${PRODUCT_CATEGORY_LABELS[filter.category]}`,
    filter.stock !== "all" && `with status “${STOCK_FILTER_LABELS[filter.stock]}”`,
  ].filter(Boolean);

  return (
    <div data-product-empty="" className="flex flex-col items-center rounded-xl border bg-card px-6 py-12 text-center shadow-xs">
      <PackageSearch aria-hidden="true" className="size-8 text-muted-foreground" strokeWidth={1.75} />
      <p className="mt-3 text-sm font-medium text-foreground">No matching products</p>
      <p className="mt-1 max-w-md text-sm text-pretty text-muted-foreground">
        {applied.length > 0 ? `Nothing found ${applied.join(", ")}. ` : ""}Try another search term or clear your filters.
      </p>
      <Button variant="outline" size="lg" className="mt-4" onClick={onClearFilters}>
        Clear filters
      </Button>
    </div>
  );
}
