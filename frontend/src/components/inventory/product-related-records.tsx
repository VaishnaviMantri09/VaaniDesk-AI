"use client";

import { type ReactNode, useMemo } from "react";

import { DispatchStatusBadge } from "@/components/dispatches/dispatch-status-badge";
import { RelatedLink } from "@/components/shared/related-link";
import { PRIORITY_TONE, StatusBadge } from "@/components/shared/status-badge";
import { useDispatchChanges, useTicketUpdates } from "@/components/simulation/simulation-session";
import { type ISODateTime, PRIORITY_LABELS, type ProductId } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import { applyDispatchChanges, type Dispatch } from "@/lib/domain/dispatches";
import { describeProductActivity, type ProductActivity, type StockUnit } from "@/lib/domain/inventory";
import { applyTicketUpdates, type Ticket, TICKET_STATUS_LABELS } from "@/lib/domain/tickets";
import { formatDateTime, formatQuantity } from "@/lib/format";
import { recordHref } from "@/lib/navigation";

/**
 * The product's related records as they stand in this tab. Active dispatches are re-derived from
 * the sample dispatches that carry the product with this tab's simulated status changes applied,
 * so delivering or cancelling one removes it here too. Open tickets are re-derived the same way
 * from the sample tickets that mention the product with this tab's simulated ticket updates
 * applied, so resolving one removes it and reopening one adds it back. With both ledgers empty it
 * renders exactly the server-computed activity.
 */
export function LiveProductRelatedRecords({
  productId,
  activity,
  dispatchRecords,
  ticketRecords,
  unit,
  asOf,
}: {
  productId: ProductId;
  /** As computed from the sample data. */
  activity: ProductActivity;
  /** The sample dispatches that carry the product (any status), and their customers. */
  dispatchRecords: { dispatches: readonly Dispatch[]; customers: readonly Customer[] };
  /** The sample tickets that mention the product (any status), and their customers. */
  ticketRecords: { tickets: readonly Ticket[]; customers: readonly Customer[] };
  unit: StockUnit;
  asOf: ISODateTime;
}) {
  const { ledger } = useDispatchChanges();
  const { ledger: ticketLedger } = useTicketUpdates();
  const live = useMemo(() => {
    let current = activity;
    if (ledger.length > 0) {
      const dispatches = applyDispatchChanges(dispatchRecords.dispatches, ledger);
      current = { ...current, dispatches: describeProductActivity(productId, { dispatches, tickets: [], customers: dispatchRecords.customers }, asOf).dispatches };
    }
    if (ticketLedger.length > 0) {
      const tickets = applyTicketUpdates(ticketRecords.tickets, ticketLedger);
      current = { ...current, tickets: describeProductActivity(productId, { dispatches: [], tickets, customers: ticketRecords.customers }, asOf).tickets };
    }
    return current;
  }, [ledger, ticketLedger, activity, dispatchRecords, ticketRecords, productId, asOf]);
  return <ProductRelatedRecords activity={live} unit={unit} />;
}

/**
 * Records that currently involve the product: active dispatches carrying it (each linking to its
 * dispatch page) and open support tickets about it (each linking to its ticket page).
 */
export function ProductRelatedRecords({ activity, unit }: { activity: ProductActivity; unit: StockUnit }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6">
      <RelatedPanel
        id="related-dispatches"
        title="Active dispatches"
        description="Scheduled, packed or in transit, soonest due first."
        empty="No active dispatches include this product."
      >
        {activity.dispatches.map((d) => (
          <li key={d.dispatchId} data-related-dispatch={d.dispatchId}>
            <RelatedLink href={recordHref({ kind: "dispatch", id: d.dispatchId })}>
              <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <span className="font-mono font-medium text-foreground">{d.dispatchId}</span>
                <span>{d.orderRef}</span>
              </span>
              <span className="mt-0.5 block text-sm font-medium">
                {formatQuantity(d.quantity)} {unit} to {d.destination}
              </span>
              {d.customer && <span className="block text-xs text-muted-foreground">{d.customer}</span>}
              <span className="mt-2 flex flex-wrap items-center gap-1.5">
                <DispatchStatusBadge status={d.status} />
                {d.delayed && <StatusBadge tone="critical">Delayed</StatusBadge>}
                <span className="text-xs text-muted-foreground">
                  Due <time dateTime={d.expectedBy}>{formatDateTime(d.expectedBy)}</time>
                </span>
              </span>
            </RelatedLink>
          </li>
        ))}
      </RelatedPanel>

      <RelatedPanel
        id="related-tickets"
        title="Open support tickets"
        description="Customer issues that mention this product."
        empty="No open support tickets mention this product."
      >
        {activity.tickets.map((t) => (
          <li key={t.ticketId} data-related-ticket={t.ticketId}>
            <RelatedLink href={recordHref({ kind: "ticket", id: t.ticketId })}>
              <span className="font-mono text-xs font-medium">{t.ticketId}</span>
              <span className="mt-0.5 block text-sm font-medium text-pretty">{t.subject}</span>
              {t.customer && <span className="block text-xs text-muted-foreground">{t.customer}</span>}
              <span className="mt-2 flex flex-wrap gap-1.5">
                <StatusBadge tone={PRIORITY_TONE[t.priority]}>
                  {PRIORITY_LABELS[t.priority]} priority
                </StatusBadge>
                <StatusBadge tone="neutral">{TICKET_STATUS_LABELS[t.status]}</StatusBadge>
              </span>
            </RelatedLink>
          </li>
        ))}
      </RelatedPanel>
    </div>
  );
}

function RelatedPanel({
  id,
  title,
  description,
  empty,
  children,
}: {
  id: string;
  title: string;
  description: string;
  empty: string;
  children: ReactNode[];
}) {
  return (
    <section aria-labelledby={`${id}-heading`} data-related={id} className="min-w-0 rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id={`${id}-heading`} className="flex items-center gap-2 font-heading text-base font-semibold tracking-tight">
        {title}
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
          {children.length}
        </span>
      </h2>
      <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
      {children.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="-mx-2 mt-2 divide-y">{children}</ul>
      )}
    </section>
  );
}
