import type { ReactNode } from "react";
import Link from "next/link";

import { PriorityBadge } from "@/components/tickets/ticket-badges";
import { Button } from "@/components/ui/button";
import type { EscalationRow } from "@/lib/domain/escalation-list";
import { ESCALATION_STATUS_LABELS, isUnresolvedEscalation } from "@/lib/domain/supervisor";
import { formatDuration } from "@/lib/format";
import { escalationHref, recordHref } from "@/lib/navigation";
import { cn } from "@/lib/utils";

type EscalationListProps = {
  /** Rows to show, in queue order (most urgent, then oldest), already filtered and with this tab's updates applied. */
  rows: readonly EscalationRow[];
  onClearFilters: () => void;
  /** One primary action per row; null when decided or not permitted. */
  action: (row: EscalationRow) => ReactNode;
};

/** Urgent escalations still awaiting a decision get a thin red edge, nothing louder. */
const URGENT_EDGE = "shadow-[inset_3px_0_0_var(--destructive)]";

/**
 * Escalation list: issue, related ticket or dispatch, priority, supervisor, waiting time and one action.
 * Reassigning, priority changes, notes and the decision history live on each escalation's page.
 */
export function EscalationList({ rows, onClearFilters, action }: EscalationListProps) {
  if (rows.length === 0) return <EmptyState onClearFilters={onClearFilters} />;

  return (
    <div className="@container">
      <div className="hidden overflow-hidden rounded-xl border bg-card shadow-xs @2xl:block">
        <table className="w-full text-sm" data-escalation-table="">
          <caption className="sr-only">Escalations with issue, related record, priority, supervisor and waiting time</caption>
          <thead className="border-b bg-muted/40 text-left text-xs font-medium text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Escalation
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Issue
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Related
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Priority
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Supervisor
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Waiting
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => {
              const e = row.escalation;
              const open = isUnresolvedEscalation(e);
              return (
                <tr
                  key={e.id}
                  data-escalation-row={e.id}
                  data-urgent={open && e.priority === "urgent" ? "" : undefined}
                  className="align-middle transition-colors hover:bg-muted/25"
                >
                  <th
                    scope="row"
                    className={cn("px-4 py-3.5 text-left font-normal whitespace-nowrap", open && e.priority === "urgent" && URGENT_EDGE)}
                  >
                    <EscalationLink row={row} />
                  </th>
                  <td className={cn("px-4 py-3.5 text-pretty", open ? "font-medium text-foreground" : "text-muted-foreground")}>
                    {e.reason}
                  </td>
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <SourceLink row={row} />
                  </td>
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <PriorityBadge priority={e.priority} />
                  </td>
                  <td className="px-4 py-3.5 whitespace-nowrap text-muted-foreground">{row.supervisor}</td>
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <Waiting row={row} />
                  </td>
                  <td className="px-4 py-3.5 text-right whitespace-nowrap">{action(row)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="space-y-2.5 @2xl:hidden" data-escalation-cards="">
        {rows.map((row) => {
          const e = row.escalation;
          const open = isUnresolvedEscalation(e);
          return (
            <li
              key={e.id}
              data-escalation-card={e.id}
              className={cn("rounded-xl border bg-card p-4 shadow-xs", open && e.priority === "urgent" && URGENT_EDGE)}
            >
              <div className="flex items-center justify-between gap-3">
                <EscalationLink row={row} />
                <PriorityBadge priority={e.priority} />
              </div>
              <p className={cn("mt-1.5 text-sm text-pretty", open ? "font-medium text-foreground" : "text-muted-foreground")}>{e.reason}</p>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <SourceLink row={row} />
                  <span>{row.supervisor}</span>
                  <Waiting row={row} />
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

function EscalationLink({ row }: { row: EscalationRow }) {
  const id = row.escalation.id;
  return (
    <Link
      href={escalationHref(id)}
      data-escalation-link={id}
      className="rounded-sm font-mono font-medium whitespace-nowrap text-foreground hover:text-primary hover:underline hover:underline-offset-4"
    >
      {id}
    </Link>
  );
}

/** The ticket, dispatch or conversation it was raised from. */
function SourceLink({ row }: { row: EscalationRow }) {
  const source = row.escalation.source;
  return (
    <Link
      href={recordHref(source)}
      data-escalation-source-link={source.id}
      className="rounded-sm font-mono text-foreground hover:text-primary hover:underline hover:underline-offset-4"
    >
      <span className="sr-only">{row.sourceKind} </span>
      {source.id}
    </Link>
  );
}

/** How long it has waited, or its outcome once decided. */
function Waiting({ row }: { row: EscalationRow }) {
  const e = row.escalation;
  if (!isUnresolvedEscalation(e)) return <span className="text-muted-foreground">{ESCALATION_STATUS_LABELS[e.status]}</span>;
  return <span className="text-foreground tabular-nums">{formatDuration(row.ageMinutes)}</span>;
}

function EmptyState({ onClearFilters }: { onClearFilters: () => void }) {
  return (
    <div data-escalation-empty="" className="flex flex-col items-center rounded-xl border bg-card px-6 py-12 text-center shadow-xs">
      <p className="text-sm font-medium text-foreground">No matching escalations</p>
      <Button variant="outline" size="lg" className="mt-4" onClick={onClearFilters}>
        Clear filters
      </Button>
    </div>
  );
}
