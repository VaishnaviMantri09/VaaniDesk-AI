import type { ReactNode } from "react";
import Link from "next/link";

import { DispatchStatusBadge } from "@/components/dispatches/dispatch-status-badge";
import { Button } from "@/components/ui/button";
import type { DispatchId } from "@/lib/domain/common";
import type { DispatchRow } from "@/lib/domain/dispatch-list";
import { formatDateTime, formatDuration } from "@/lib/format";
import { dispatchHref } from "@/lib/navigation";

type DispatchListProps = {
  /** Rows to show, already filtered and with session/saved changes applied. */
  rows: readonly DispatchRow[];
  onClearFilters: () => void;
  /** Single contextual action per dispatch; null for final dispatches. */
  action: (row: DispatchRow) => ReactNode;
};

/**
 * Dispatch list: Dispatch ID, customer, driver, status, expected delivery and one action.
 * Items, history and other details live on each dispatch's page.
 */
export function DispatchList({ rows, onClearFilters, action }: DispatchListProps) {
  if (rows.length === 0) return <EmptyState onClearFilters={onClearFilters} />;

  return (
    <div className="@container">
      <div className="hidden overflow-hidden rounded-xl border bg-card shadow-xs @2xl:block">
        <table className="w-full text-sm" data-dispatch-table="">
          <caption className="sr-only">Dispatches with customer, driver, status and expected delivery</caption>
          <thead className="border-b bg-muted/40 text-left text-xs font-medium text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Dispatch
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Customer
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Driver
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Status
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Expected delivery
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => {
              const d = row.dispatch;
              return (
                <tr key={d.id} data-dispatch-row={d.id} className="align-middle transition-colors hover:bg-muted/25">
                  <th scope="row" className="px-4 py-3.5 text-left font-normal whitespace-nowrap">
                    <DispatchLink id={d.id} />
                  </th>
                  <td className="px-4 py-3.5 font-medium text-pretty text-foreground">{row.customer}</td>
                  <td className="px-4 py-3.5 whitespace-nowrap text-muted-foreground">{row.assignee ?? "Unassigned"}</td>
                  <td className="px-4 py-3.5">
                    <DispatchStatusBadge status={d.status} />
                  </td>
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <ExpectedDelivery row={row} />
                  </td>
                  <td className="px-4 py-3.5 text-right whitespace-nowrap">{action(row)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="space-y-2.5 @2xl:hidden" data-dispatch-cards="">
        {rows.map((row) => {
          const d = row.dispatch;
          return (
            <li key={d.id} data-dispatch-card={d.id} className="rounded-xl border bg-card p-4 shadow-xs">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <DispatchLink id={d.id} />
                  <p className="mt-1 text-sm font-medium text-pretty text-foreground">{row.customer}</p>
                </div>
                <DispatchStatusBadge status={d.status} className="shrink-0" />
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>{row.assignee ?? "Unassigned"}</span>
                  <ExpectedDelivery row={row} />
                </div>
                {action(row)}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function DispatchLink({ id }: { id: DispatchId }) {
  return (
    <Link
      href={dispatchHref(id)}
      data-dispatch-link={id}
      className="rounded-sm font-mono font-medium whitespace-nowrap text-foreground hover:text-primary hover:underline hover:underline-offset-4"
    >
      {id}
    </Link>
  );
}

/** Expected delivery time; a still-active dispatch past it is marked Delayed. */
function ExpectedDelivery({ row }: { row: DispatchRow }) {
  const d = row.dispatch;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <time dateTime={d.expectedBy} className="text-foreground">
        {formatDateTime(d.expectedBy)}
      </time>
      {row.timing.overdueMinutes !== null && (
        <span className="text-xs font-medium text-destructive">Delayed · {formatDuration(row.timing.overdueMinutes)}</span>
      )}
    </span>
  );
}

function EmptyState({ onClearFilters }: { onClearFilters: () => void }) {
  return (
    <div data-dispatch-empty="" className="flex flex-col items-center rounded-xl border bg-card px-6 py-12 text-center shadow-xs">
      <p className="text-sm font-medium text-foreground">No matching dispatches</p>
      <Button variant="outline" size="lg" className="mt-4" onClick={onClearFilters}>
        Clear filters
      </Button>
    </div>
  );
}
