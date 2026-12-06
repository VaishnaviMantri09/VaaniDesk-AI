"use client";

import { RelatedLink } from "@/components/shared/related-link";
import { StatusBadge } from "@/components/shared/status-badge";
import { useAdjustedEscalations } from "@/components/simulation/simulation-session";
import type { TicketOrigin } from "@/lib/data/tickets";
import { LANGUAGE_LABELS, PRIORITY_LABELS } from "@/lib/domain/common";
import { type Escalation, ESCALATION_STATUS_LABELS, isUnresolvedEscalation } from "@/lib/domain/supervisor";
import { formatDateTime } from "@/lib/format";
import { recordHref } from "@/lib/navigation";

/*
 * Context for a ticket page. A ticket update never touches an escalation or the assistant
 * conversation. Escalations follow this tab's simulated supervisor decisions (with none, the sample
 * records render unchanged); the conversation never changes.
 */

/**
 * Escalations raised from the ticket, as decided in this tab, each linking to its own page. Any still
 * awaiting a decision blocks resolving.
 */
export function TicketEscalations({ escalations: samples }: { escalations: readonly Escalation[] }) {
  const escalations = useAdjustedEscalations(samples);
  return (
    <section aria-labelledby="ticket-escalations-heading" data-related="escalations" className="h-fit min-w-0 rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id="ticket-escalations-heading" className="font-heading text-base font-semibold tracking-tight">
        Escalations <span className="font-normal text-muted-foreground tabular-nums">({escalations.length})</span>
      </h2>
      {escalations.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No escalations raised from this ticket.
        </p>
      ) : (
        <ul className="-mx-2 mt-2 divide-y">
          {escalations.map((e) => (
            <li key={e.id} data-related-escalation={e.id} data-escalation-status={e.status}>
              <RelatedLink href={recordHref({ kind: "escalation", id: e.id })}>
                <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span className="font-mono font-medium text-foreground">{e.id}</span>
                  <span>Escalation · {PRIORITY_LABELS[e.priority]} · {formatDateTime(e.createdAt)}</span>
                </span>
                <span className="mt-0.5 block text-sm font-medium text-pretty">{e.reason}</span>
                <span className="mt-1.5 flex flex-wrap items-center gap-2">
                  <StatusBadge tone={isUnresolvedEscalation(e) ? "critical" : "neutral"}>{ESCALATION_STATUS_LABELS[e.status]}</StatusBadge>
                </span>
              </RelatedLink>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The recorded assistant conversation a ticket was drafted in. */
export function TicketOriginPanel({ origin }: { origin: TicketOrigin }) {
  return (
    <section aria-labelledby="ticket-origin-heading" data-related="origin" className="h-fit min-w-0 rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id="ticket-origin-heading" className="font-heading text-base font-semibold tracking-tight">
        Voice assistant session
      </h2>
      <ul className="-mx-2 mt-2">
        <li data-related-session={origin.sessionId}>
          <RelatedLink href={recordHref({ kind: "assistant-session", id: origin.sessionId })}>
            <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <span className="font-mono font-medium text-foreground">{origin.sessionId}</span>
              <span>
                {LANGUAGE_LABELS[origin.language]} conversation · {formatDateTime(origin.startedAt)}
              </span>
            </span>
            <span className="mt-0.5 block text-sm font-medium text-pretty">{origin.title}</span>
            <span className="mt-1 block text-xs text-pretty text-muted-foreground">{origin.summary}</span>
          </RelatedLink>
        </li>
      </ul>
    </section>
  );
}
