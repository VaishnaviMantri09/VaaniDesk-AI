"use client";

import { useId, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";

import { ProductList } from "@/components/inventory/product-list";
import { SimulatedAdjustmentsNotice } from "@/components/inventory/simulated-adjustments-notice";
import {
  AdjustStockTrigger,
  StockAdjustmentDialog,
  useAdjustDialogHandle,
} from "@/components/inventory/stock-adjustment-dialog";
import { useAdjustedProducts, useStockAdjustments } from "@/components/inventory/stock-adjustments";
import { Button } from "@/components/ui/button";
import type { ProductId } from "@/lib/domain/common";
import {
  filterProducts,
  isFiltering,
  NO_PRODUCT_FILTER,
  type Product,
  PRODUCT_CATEGORIES,
  PRODUCT_CATEGORY_LABELS,
  type ProductFilter,
  type StockFilter,
  summarizeInventory,
} from "@/lib/domain/inventory";
import { cn } from "@/lib/utils";

/**
 * Simplified Inventory workspace: search first, one-click stock status filters,
 * clean product list, and the full stock adjustment dialog.
 */
export function InventoryWorkspace({ products }: { products: readonly Product[] }) {
  const id = useId();
  const { ledger } = useStockAdjustments();
  const current = useAdjustedProducts(products);
  const [filter, setFilter] = useState<ProductFilter>(NO_PRODUCT_FILTER);
  const handle = useAdjustDialogHandle();
  const searchRef = useRef<HTMLInputElement>(null);

  const set = (patch: Partial<ProductFilter>) => setFilter((prev) => ({ ...prev, ...patch }));
  const clearFilters = () => {
    setFilter(NO_PRODUCT_FILTER);
    searchRef.current?.focus();
  };

  const summary = summarizeInventory(current);
  const visible = filterProducts(current, filter);
  const filtering = isFiltering(filter);

  const sampleQty = useMemo(() => {
    const adjusted = new Set(ledger.map((entry) => entry.productId));
    return new Map(products.filter((p) => adjusted.has(p.id)).map((p): [ProductId, number] => [p.id, p.availableQty]));
  }, [products, ledger]);

  const stockPills: { value: StockFilter; label: string; count: number }[] = [
    { value: "all", label: "All", count: summary.totalProducts },
    { value: "in-stock", label: "In stock", count: summary.inStock },
    { value: "low", label: "Low stock", count: summary.lowStock },
    { value: "out-of-stock", label: "Out of stock", count: summary.outOfStock },
  ];

  return (
    <div className="flex flex-col gap-5">
      <SimulatedAdjustmentsNotice />

      {/* Search & simple filters */}
      <form
        role="search"
        aria-label="Search and filter inventory"
        onSubmit={(event) => event.preventDefault()}
        className="flex flex-col gap-3"
      >
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <label htmlFor={`${id}-query`} className="sr-only">
              Search products
            </label>
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <input
              ref={searchRef}
              id={`${id}-query`}
              type="search"
              value={filter.query}
              onChange={(event) => set({ query: event.target.value })}
              placeholder="Search products by name, SKU, or category..."
              autoComplete="off"
              spellCheck={false}
              className="h-11 w-full rounded-lg border border-input bg-card pr-3.5 pl-10 text-sm text-foreground shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40"
            />
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor={`${id}-category`} className="sr-only">
              Category
            </label>
            <select
              id={`${id}-category`}
              aria-label="Filter by category"
              value={filter.category}
              onChange={(event) => set({ category: event.target.value as ProductFilter["category"] })}
              className="h-11 min-w-0 flex-1 rounded-lg border border-input bg-card px-3 text-sm text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 sm:w-44 sm:flex-none"
            >
              <option value="all">All categories</option>
              {PRODUCT_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {PRODUCT_CATEGORY_LABELS[category]}
                </option>
              ))}
            </select>

            {filtering && (
              <Button type="button" variant="outline" size="lg" onClick={clearFilters} className="h-11 shrink-0 px-3">
                <X aria-hidden="true" className="size-4" />
                Clear
              </Button>
            )}
          </div>
        </div>

        {/* One-click stock status filters with live counts */}
        <div
          role="group"
          aria-label="Filter by stock status"
          data-stock-filters=""
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex flex-wrap gap-1.5">
            {stockPills.map((pill) => {
              const active = filter.stock === pill.value;
              return (
                <button
                  key={pill.value}
                  type="button"
                  data-stock-filter={pill.value}
                  aria-pressed={active}
                  onClick={() => set({ stock: pill.value })}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:text-sm",
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card text-foreground hover:bg-muted/70",
                  )}
                >
                  <span>{pill.label}</span>
                  <span
                    className={cn(
                      "tabular-nums",
                      active ? "text-primary-foreground/85" : "text-muted-foreground",
                    )}
                  >
                    {pill.count}
                  </span>
                </button>
              );
            })}
          </div>

        </div>
      </form>

      <ProductList
        products={visible}
        sampleQty={sampleQty}
        filter={filter}
        onClearFilters={clearFilters}
        action={(product) => <AdjustStockTrigger handle={handle} product={product} compact />}
      />

      <StockAdjustmentDialog handle={handle} products={products} fallbackFocus={searchRef} />
    </div>
  );
}
