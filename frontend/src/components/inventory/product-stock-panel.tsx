"use client";

import { SimulatedAdjustmentsNotice } from "@/components/inventory/simulated-adjustments-notice";
import {
  AdjustStockTrigger,
  StockAdjustmentDialog,
  useAdjustDialogHandle,
} from "@/components/inventory/stock-adjustment-dialog";
import { useStockAdjustments } from "@/components/inventory/stock-adjustments";
import { StockStatusBadge } from "@/components/inventory/stock-status-badge";
import {
  adjustmentHistory,
  applyStockAdjustments,
  getStockStatus,
  type Product,
} from "@/lib/domain/inventory";
import { formatQuantity } from "@/lib/format";

/**
 * The product's stock as it stands in this tab (sample figure plus simulated adjustments) and the
 * Adjust stock entry point.
 */
export function ProductStockPanel({ product: sample }: { product: Product }) {
  const { ledger } = useStockAdjustments();
  const [product] = applyStockAdjustments([sample], ledger);
  const history = adjustmentHistory(ledger, sample.id);
  const handle = useAdjustDialogHandle();
  const status = getStockStatus(product);
  const unit = product.unit;

  return (
    <>
      <SimulatedAdjustmentsNotice />

      <section aria-labelledby="stock-heading" data-stock-panel="" className="rounded-xl border bg-card p-4 shadow-xs sm:p-5">
        <h2 id="stock-heading" className="font-heading text-base font-semibold tracking-tight">
          Stock
        </h2>
        <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-muted-foreground">Available</p>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span data-available="" className="font-heading text-3xl font-semibold tracking-tight tabular-nums">
                {formatQuantity(product.availableQty)}
              </span>
              <span className="text-sm text-muted-foreground">{unit}</span>
              <StockStatusBadge status={status} className="self-center" />
            </p>
            {history.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                Includes simulated adjustments from this tab. Sample figure: {formatQuantity(sample.availableQty)} {unit}.
              </p>
            )}
          </div>
          <AdjustStockTrigger handle={handle} product={product} />
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-3 border-t pt-4 text-sm">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Reorder level</dt>
            <dd className="tabular-nums">
              {formatQuantity(product.reorderLevel)} {unit}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Reorder rule</dt>
            <dd className="text-pretty">Low stock at or below the reorder level; out of stock at zero.</dd>
          </div>
        </dl>
      </section>

      <StockAdjustmentDialog handle={handle} products={[sample]} />
    </>
  );
}
