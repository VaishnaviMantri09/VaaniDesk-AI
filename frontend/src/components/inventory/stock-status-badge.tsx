import { StatusBadge, type Tone } from "@/components/shared/status-badge";
import { STOCK_STATUS_LABELS, type StockStatus } from "@/lib/domain/inventory";

export const STOCK_STATUS_TONE: Record<StockStatus, Tone> = {
  "in-stock": "ok",
  low: "warning",
  "out-of-stock": "critical",
};

/** Stock status as a dot plus words, everywhere stock is shown (inventory and dashboard). */
export function StockStatusBadge({ status, className }: { status: StockStatus; className?: string }) {
  return (
    <StatusBadge tone={STOCK_STATUS_TONE[status]} className={className}>
      {STOCK_STATUS_LABELS[status]}
    </StatusBadge>
  );
}
