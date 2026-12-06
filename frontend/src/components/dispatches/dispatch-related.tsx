"use client";

import { RelatedLink } from "@/components/shared/related-link";
import { PRIORITY_TONE, StatusBadge } from "@/components/shared/status-badge";
import { useAdjustedEscalations, useAdjustedTickets } from "@/components/simulation/simulation-session";
import { PRIORITY_LABELS } from "@/lib/domain/common";
import { type Escalation, ESCALATION_STATUS_LABELS } from "@/lib/domain/supervisor";
import { type Ticket, TICKET_STATUS_LABELS } from "@/lib/domain/tickets";
import { recordHref } from "@/lib/navigation";

/**
 * Support tickets and escalations that refer to the dispatch, each linking to its own page. A dispatch
 * status change never alters them. Ticket statuses include this tab's simulated ticket updates and
 * escalation statuses this tab's simulated supervisor decisions (with neither, this renders exactly
 * the sample records).
 */
export function DispatchRelatedRecords({ tickets, escalations: samples }: { tickets: readonly Ticket[]; escalations: readonly Escalation[] }) {
  const current = useAdjustedTickets(tickets);
  const escalations = useAdjustedEscalations(samples);
  const count = current.length + escalations.length;
  return (
    <section aria-labelledby="dispatch-related-heading" data-related="dispatch" className="h-fit min-w-0 rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id="dispatch-related-heading" className="font-heading text-base font-semibold tracking-tight">
        Related records <span className="font-normal text-muted-foreground tabular-nums">({count})</span>
      </h2>
      {count === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No support tickets or escalations refer to this dispatch.
        </p>
      ) : (
        <ul className="-mx-2 mt-2 divide-y">
          {escalations.map((e) => (
            <li key={e.id} data-related-escalation={e.id}>
              <RelatedLink href={recordHref({ kind: "escalation", id: e.id })}>
                <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span className="font-mono font-medium text-foreground">{e.id}</span>
                  <span>Escalation · {PRIORITY_LABELS[e.priority]}</span>
                </span>
                <span className="mt-0.5 block text-sm font-medium text-pretty">{e.reason}</span>
                <span className="mt-1.5 flex flex-wrap items-center gap-2">
                  <StatusBadge tone={PRIORITY_TONE[e.priority]}>{ESCALATION_STATUS_LABELS[e.status]}</StatusBadge>
                </span>
              </RelatedLink>
            </li>
          ))}
          {current.map((t) => (
            <li key={t.id} data-related-ticket={t.id}>
              <RelatedLink href={recordHref({ kind: "ticket", id: t.id })}>
                <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span className="font-mono font-medium text-foreground">{t.id}</span>
                  <span>Support ticket · {PRIORITY_LABELS[t.priority]}</span>
                </span>
                <span className="mt-0.5 block text-sm font-medium text-pretty">{t.subject}</span>
                <span className="mt-1.5 flex flex-wrap items-center gap-2">
                  <StatusBadge tone="neutral">{TICKET_STATUS_LABELS[t.status]}</StatusBadge>
                </span>
              </RelatedLink>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
