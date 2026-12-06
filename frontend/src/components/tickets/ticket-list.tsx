import type { ReactNode } from "react";
import Link from "next/link";

import { OverdueTicketBadge, PriorityBadge, TicketStatusBadge } from "@/components/tickets/ticket-badges";
import { Button } from "@/components/ui/button";
import type { TicketId } from "@/lib/domain/common";
import type { TicketRow } from "@/lib/domain/ticket-list";
import { ticketHref } from "@/lib/navigation";

type TicketListProps = {
  /** Rows to show, in queue order, already filtered and with session updates applied. */
  rows: readonly TicketRow[];
  onClearFilters: () => void;
  /** Single primary contextual action per row; null when closed. */
  actions: (row: TicketRow) => ReactNode;
};

/**
 * Ticket list: Ticket ID, customer, issue, priority, status, assigned team member and one action.
 * The customer's report, activity and notes live on each ticket's page.
 */
export function TicketList({ rows, onClearFilters, actions }: TicketListProps) {
  if (rows.length === 0) return <EmptyState onClearFilters={onClearFilters} />;

  return (
    <div className="@container">
      <div className="hidden overflow-hidden rounded-xl border bg-card shadow-xs @2xl:block">
        <table className="w-full text-sm" data-ticket-table="">
          <caption className="sr-only">Support tickets with customer, issue, priority, status, and assigned team member</caption>
          <thead className="border-b bg-muted/40 text-left text-xs font-medium text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Ticket
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Customer
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Issue
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Priority
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Status
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Assigned to
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => {
              const t = row.ticket;
              return (
                <tr key={t.id} data-ticket-row={t.id} className="align-middle transition-colors hover:bg-muted/25">
                  <th scope="row" className="px-4 py-3.5 text-left font-normal whitespace-nowrap">
                    <TicketLink id={t.id} />
                  </th>
                  <td className="px-4 py-3.5 text-foreground">{row.customer}</td>
                  <td className="px-4 py-3.5 font-medium text-pretty text-foreground">{t.subject}</td>
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <PriorityBadge priority={t.priority} />
                  </td>
                  <td className="px-4 py-3.5">
                    <Status row={row} />
                  </td>
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <Owner row={row} />
                  </td>
                  <td className="px-4 py-3.5 text-right whitespace-nowrap">{actions(row)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="space-y-2.5 @2xl:hidden" data-ticket-cards="">
        {rows.map((row) => {
          const t = row.ticket;
          return (
            <li key={t.id} data-ticket-card={t.id} className="rounded-xl border bg-card p-4 shadow-xs">
              <div className="flex items-center justify-between gap-3">
                <TicketLink id={t.id} />
                <PriorityBadge priority={t.priority} />
              </div>
              <p className="mt-1.5 text-sm font-medium text-pretty text-foreground">{t.subject}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{row.customer}</p>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <Status row={row} />
                  <Owner row={row} />
                </div>
                {actions(row)}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function TicketLink({ id }: { id: TicketId }) {
  return (
    <Link
      href={ticketHref(id)}
      data-ticket-link={id}
      className="rounded-sm font-mono font-medium whitespace-nowrap text-foreground hover:text-primary hover:underline hover:underline-offset-4"
    >
      {id}
    </Link>
  );
}

/** Current status, with a quiet Open > 24h note on late unresolved tickets. */
function Status({ row }: { row: TicketRow }) {
  return (
    <span className="flex flex-col items-start gap-0.5">
      <TicketStatusBadge status={row.ticket.status} />
      <OverdueTicketBadge overdue={row.overdue} />
    </span>
  );
}

function Owner({ row }: { row: TicketRow }) {
  return (
    <span className={row.assignee === null ? "text-muted-foreground" : "text-foreground"}>{row.assignee ?? "Unassigned"}</span>
  );
}

function EmptyState({ onClearFilters }: { onClearFilters: () => void }) {
  return (
    <div data-ticket-empty="" className="flex flex-col items-center rounded-xl border bg-card px-6 py-12 text-center shadow-xs">
      <p className="text-sm font-medium text-foreground">No matching tickets</p>
      <Button variant="outline" size="lg" className="mt-4" onClick={onClearFilters}>
        Clear filters
      </Button>
    </div>
  );
}
