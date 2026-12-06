"use client";

import { type ReactNode, type RefObject, useRef } from "react";
import Link from "next/link";

import { DelayBadge, DispatchStatusBadge } from "@/components/dispatches/dispatch-status-badge";
import { DispatchStatusDialog, UpdateStatusTrigger, useDispatchDialogHandle } from "@/components/dispatches/dispatch-status-dialog";
import { StockStatusBadge } from "@/components/inventory/stock-status-badge";
import {
  useAdjustedDispatches,
  useAdjustedProducts,
  useDispatchChanges,
} from "@/components/simulation/simulation-session";
import type { ISODateTime } from "@/lib/domain/common";
import {
  type Dispatch,
  dispatchHistory,
  DISPATCH_LIFECYCLE,
  DISPATCH_STATUS_LABELS,
  type DispatchMember,
  type DispatchStatusChange,
  dispatchTiming,
  isFinalDispatch,
} from "@/lib/domain/dispatches";
import { getStockStatus, type Product } from "@/lib/domain/inventory";
import { formatDateTime, formatQuantity } from "@/lib/format";
import { productHref } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/**
 * A dispatch as it stands in this tab (sample record plus status changes): status and lifecycle
 * with the Update status entry point, the lines with current stock, and saved status history when
 * connected to the local demo store. `dispatch` and `products` are sample records.
 */
export function DispatchDetail({
  dispatch: sample,
  products,
  members,
  asOf,
}: {
  dispatch: Dispatch;
  /** The products on the dispatch's lines (sample stock; this tab's adjustments are applied here). */
  products: readonly Product[];
  /** At least the dispatch's assignee, for the delivery-role rule and the staff name. */
  members: readonly DispatchMember[];
  asOf: ISODateTime;
}) {
  const { ledger } = useDispatchChanges();
  const [dispatch] = useAdjustedDispatches([sample]);
  const history = dispatchHistory(ledger, sample.id);
  const handle = useDispatchDialogHandle();
  const headingRef = useRef<HTMLHeadingElement>(null);

  return (
    <div className="flex min-w-0 flex-col gap-4 lg:gap-6">
      <StatusPanel
        dispatch={dispatch}
        members={members}
        asOf={asOf}
        headingRef={headingRef}
        trigger={isFinalDispatch(dispatch) ? null : <UpdateStatusTrigger handle={handle} dispatchId={dispatch.id} />}
      />
      <DispatchItems dispatch={dispatch} products={products} />
      <DispatchHistoryPanel history={history} />
      {/* After a change that makes the dispatch final its button is gone, so focus returns to the Status heading. */}
      <DispatchStatusDialog handle={handle} dispatches={[sample]} members={members} asOf={asOf} fallbackFocus={headingRef} />
    </div>
  );
}

function StatusPanel({
  dispatch,
  members,
  asOf,
  headingRef,
  trigger,
}: {
  dispatch: Dispatch;
  members: readonly DispatchMember[];
  asOf: ISODateTime;
  headingRef: RefObject<HTMLHeadingElement | null>;
  trigger: ReactNode;
}) {
  const timing = dispatchTiming(dispatch, asOf);
  const assignee = members.find((m) => m.id === dispatch.assigneeId)?.name;
  const time = (value: string | null, missing: string) =>
    value === null ? <span className="text-muted-foreground">{missing}</span> : <time dateTime={value}>{formatDateTime(value)}</time>;

  return (
    <section aria-labelledby="dispatch-status-heading" data-status-panel="" className="@container rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id="dispatch-status-heading" ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold tracking-tight outline-none">
            Status
          </h2>
          <p className="mt-2 flex flex-wrap items-center gap-1.5" data-current-status={dispatch.status}>
            <DispatchStatusBadge status={dispatch.status} />
            {timing.overdueMinutes !== null && <DelayBadge minutes={timing.overdueMinutes} />}
          </p>
        </div>
        {trigger}
      </div>

      {dispatch.status !== "cancelled" && <Lifecycle dispatch={dispatch} />}

      <dl className="mt-4 grid grid-cols-1 gap-x-4 gap-y-3 border-t pt-4 text-sm @md:grid-cols-2">
        {[
          ["Scheduled for", time(dispatch.scheduledFor, "")],
          ["Promised by", time(dispatch.expectedBy, "")],
          ["Dispatched at", time(dispatch.dispatchedAt, "Not yet dispatched")],
          ["Delivered at", time(dispatch.deliveredAt, "Not yet delivered")],
          ["Delivery staff", assignee ?? (dispatch.assigneeId === null ? "Not assigned" : `Unknown team member (${dispatch.assigneeId})`)],
          ["Last updated", time(dispatch.updatedAt, "")],
        ].map(([label, value]) => (
          <div key={String(label)} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-pretty">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const STEP_STATE_TEXT = { done: "completed", current: "current stage", upcoming: "not reached" } as const;

/** Scheduled → Packed → In transit → Delivered, with the current stage marked for assistive technology too. */
function Lifecycle({ dispatch }: { dispatch: Dispatch }) {
  const index = (DISPATCH_LIFECYCLE as readonly string[]).indexOf(dispatch.status);
  return (
    <ol aria-label="Lifecycle" data-lifecycle="" className="mt-4 grid grid-cols-1 gap-2 @md:grid-cols-4">
      {DISPATCH_LIFECYCLE.map((stage, i) => {
        const state = i < index ? "done" : i === index ? "current" : "upcoming";
        return (
          <li
            key={stage}
            data-stage={stage}
            data-state={state}
            aria-current={state === "current" ? "step" : undefined}
            className={cn(
              "border-l-2 py-0.5 pl-3 text-sm @md:border-t-2 @md:border-l-0 @md:pt-2 @md:pl-0",
              state === "upcoming" ? "border-border text-muted-foreground" : "border-primary text-foreground",
              state === "current" && "font-semibold",
            )}
          >
            {DISPATCH_STATUS_LABELS[stage]}
            <span className="sr-only"> ({STEP_STATE_TEXT[state]})</span>
          </li>
        );
      })}
    </ol>
  );
}

/** The dispatch's lines, each with the product's current stock in this tab. Information only: never blocks or deducts. */
function DispatchItems({ dispatch, products }: { dispatch: Dispatch; products: readonly Product[] }) {
  const current = useAdjustedProducts(products);
  return (
    <section aria-labelledby="dispatch-items-heading" data-items-panel="" className="rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id="dispatch-items-heading" className="font-heading text-base font-semibold tracking-tight">
        Items <span className="font-normal text-muted-foreground tabular-nums">({dispatch.items.length})</span>
      </h2>
      <ul className="mt-3 divide-y rounded-md border">
        {dispatch.items.map((item) => {
          const product = current.find((p) => p.id === item.productId);
          return (
            <li key={item.productId} data-dispatch-line={item.productId} className="flex flex-col gap-2 px-3 py-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="min-w-0">
                  {product ? (
                    <Link href={productHref(product.id)} className="rounded-sm font-medium text-pretty text-foreground hover:text-primary hover:underline hover:underline-offset-4">
                      {product.name}
                    </Link>
                  ) : (
                    <span className="font-medium">Unknown product ({item.productId})</span>
                  )}
                  {product && <span className="block font-mono text-xs text-muted-foreground">{product.sku}</span>}
                </span>
                <span className="font-semibold whitespace-nowrap tabular-nums" data-line-quantity="">
                  {formatQuantity(item.quantity)}
                  {product ? ` ${product.unit}` : ""}
                  <span className="sr-only"> on this dispatch</span>
                </span>
              </div>
              {product && (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-line-stock="">
                  <span>
                    In stock now:{" "}
                    <span className="font-medium text-foreground tabular-nums">
                      {formatQuantity(product.availableQty)} {product.unit}
                    </span>
                  </span>
                  <StockStatusBadge status={getStockStatus(product)} />
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Status transition history for this dispatch, newest first. */
function DispatchHistoryPanel({ history }: { history: readonly DispatchStatusChange[] }) {
  return (
    <section aria-labelledby="dispatch-history-heading" data-dispatch-history="" className="rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id="dispatch-history-heading" className="font-heading text-base font-semibold tracking-tight">
        Status history <span className="font-normal text-muted-foreground tabular-nums">({history.length})</span>
      </h2>
      {history.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No updates yet.</p>
      ) : (
        <ol className="mt-3 divide-y rounded-md border">
          {history.map((entry) => (
            <li key={entry.sequence} data-dispatch-history-entry={entry.sequence} className="flex flex-col gap-1 px-3 py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex flex-wrap items-center gap-1.5">
                  <DispatchStatusBadge status={entry.previousStatus} />
                  <span aria-hidden="true" className="text-muted-foreground">
                    →
                  </span>
                  <DispatchStatusBadge status={entry.newStatus} />
                </span>
                <span className="text-xs text-muted-foreground">
                  <time dateTime={entry.effectiveAt}>{formatDateTime(entry.effectiveAt)}</time>
                </span>
              </div>
              {entry.reason && <p className="text-sm text-pretty text-muted-foreground">{entry.reason}</p>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
