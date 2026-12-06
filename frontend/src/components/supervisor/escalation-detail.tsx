"use client";

import { type ReactNode, type RefObject, useMemo, useRef } from "react";

import { useAdjustedEscalations, useEscalationDecisions } from "@/components/simulation/simulation-session";
import {
  EscalationSessionActionDialog,
  EscalationSessionActionTrigger,
  useEscalationSessionActionHandle,
} from "@/components/supervisor/escalation-action-dialog";
import { EscalationStatusBadge } from "@/components/supervisor/escalation-badges";
import {
  decidedByLabel,
  decisionNoteLabel,
  EscalationDecideTrigger,
  EscalationDecisionDialog,
  memberWithRole,
  useEscalationDialogHandle,
} from "@/components/supervisor/escalation-decision-dialog";
import { PriorityBadge } from "@/components/tickets/ticket-badges";
import { type ISODateTime, PRIORITY_LABELS } from "@/lib/domain/common";
import { ESCALATION_SOURCE_LABELS } from "@/lib/domain/escalation-list";
import {
  type Escalation,
  escalationAgeMinutes,
  type EscalationAuthority,
  escalationAuthority,
  escalationHistory,
  type EscalationLedgerEntry,
  isEscalationDecisionEntry,
  isFinalEscalation,
  isUnresolvedEscalation,
  type SupervisorMember,
  supervisorName,
} from "@/lib/domain/supervisor";
import type { Ticket } from "@/lib/domain/tickets";
import { formatDateTime, formatDuration } from "@/lib/format";

/**
 * An escalation as it stands in this tab (sample record plus simulated decisions): status, who may
 * decide it and the decision entry point, and the reason and outcome.
 */
export function EscalationDetail({
  escalation: sample,
  siblings,
  tickets,
  members,
  actorId,
  asOf,
}: {
  escalation: Escalation;
  /** Every escalation from the same source (this one included), as sampled: whether the ticket stays blocked. */
  siblings: readonly Escalation[];
  /** The source ticket, as sampled, when the escalation was raised from one; otherwise empty. */
  tickets: readonly Ticket[];
  members: readonly SupervisorMember[];
  /** The signed-in sample member, who decides. */
  actorId: string;
  asOf: ISODateTime;
}) {
  const { ledger } = useEscalationDecisions();
  // The data layer always includes the escalation among its siblings; added here if a caller did not.
  const records = useMemo(() => (siblings.some((e) => e.id === sample.id) ? siblings : [...siblings, sample]), [siblings, sample]);
  const current = useAdjustedEscalations(records);
  const escalation = current.find((e) => e.id === sample.id) ?? sample;
  const history = escalationHistory(ledger, sample.id);
  const handle = useEscalationDialogHandle();
  const sessionActionHandle = useEscalationSessionActionHandle();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const authority = escalationAuthority(escalation, actorId, members);
  const canAct = isUnresolvedEscalation(escalation) && authority.ok;

  return (
    <div className="flex min-w-0 flex-col gap-4 lg:gap-6">
      <StatusPanel
        escalation={escalation}
        members={members}
        authority={authority}
        asOf={asOf}
        headingRef={headingRef}
        actions={
          canAct ? (
            <>
              <EscalationDecideTrigger handle={handle} escalation={escalation} primary />
              <EscalationSessionActionTrigger handle={sessionActionHandle} escalation={escalation} action="reassign" />
              <EscalationSessionActionTrigger handle={sessionActionHandle} escalation={escalation} action="priority" />
              <EscalationSessionActionTrigger handle={sessionActionHandle} escalation={escalation} action="note" />
            </>
          ) : null
        }
      />
      {isFinalEscalation(escalation) && <OutcomePanel escalation={escalation} />}
      <EscalationActivityPanel history={history} members={members} />
      {/* Once decided there is no Decide button, so focus returns to the Status heading. */}
      <EscalationDecisionDialog
        handle={handle}
        escalations={records}
        tickets={tickets}
        members={members}
        actorId={actorId}
        asOf={asOf}
        fallbackFocus={headingRef}
      />
      <EscalationSessionActionDialog
        handle={sessionActionHandle}
        escalations={records}
        members={members}
        actorId={actorId}
        asOf={asOf}
      />
    </div>
  );
}

function StatusPanel({
  escalation,
  members,
  authority,
  asOf,
  headingRef,
  actions,
}: {
  escalation: Escalation;
  members: readonly SupervisorMember[];
  authority: EscalationAuthority;
  asOf: ISODateTime;
  headingRef: RefObject<HTMLHeadingElement | null>;
  actions: ReactNode;
}) {
  const time = (value: string | null, missing: string) =>
    value === null ? <span className="text-muted-foreground">{missing}</span> : <time dateTime={value}>{formatDateTime(value)}</time>;
  const waiting = isUnresolvedEscalation(escalation) ? formatDuration(escalationAgeMinutes(escalation, asOf)) : null;

  return (
    <section aria-labelledby="escalation-status-heading" data-status-panel="" className="@container rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id="escalation-status-heading" ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold tracking-tight outline-none">
            Status
          </h2>
          <p className="mt-2 flex flex-wrap items-center gap-1.5" data-current-status={escalation.status}>
            <EscalationStatusBadge status={escalation.status} />
            <PriorityBadge priority={escalation.priority} />
          </p>
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>

      {!authority.ok && isUnresolvedEscalation(escalation) && (
        <p data-acting="not-permitted" className="mt-3 text-sm text-pretty text-muted-foreground">
          {authority.message}
        </p>
      )}

      <dl className="mt-4 grid grid-cols-1 gap-x-4 gap-y-3 border-t pt-4 text-sm @md:grid-cols-2">
        {[
          ["Assigned supervisor", memberWithRole(members, escalation.supervisorId)],
          ["Raised by", escalation.raisedBy.kind === "assistant" ? "Voice assistant" : memberWithRole(members, escalation.raisedBy.id)],
          ["Raised from", `${ESCALATION_SOURCE_LABELS[escalation.source.kind]} ${escalation.source.id}`],
          ["Raised", time(escalation.createdAt, "")],
          ...(waiting ? [["Waiting", waiting]] : []),
          ["Last updated", time(escalation.updatedAt, "")],
          ["Closed at", time(escalation.closedAt, "Not decided")],
        ].map(([label, value]) => (
          <div key={String(label)} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-pretty" data-field={String(label)}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The decision note, once the escalation is resolved or dismissed. */
function OutcomePanel({ escalation }: { escalation: Escalation }) {
  return (
    <section aria-labelledby="escalation-outcome-heading" data-reason-panel="" className="rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id="escalation-outcome-heading" className="font-heading text-base font-semibold tracking-tight">
        {decisionNoteLabel(escalation.status)}
      </h2>
      <p data-outcome={escalation.status} className="mt-2 text-sm text-pretty">
        {escalation.resolutionNote ?? <span className="text-muted-foreground">None recorded.</span>}
      </p>
    </section>
  );
}

/** Decisions, reassignments, priority changes and notes for this escalation, newest first. */
function EscalationActivityPanel({
  history,
  members,
}: {
  history: readonly EscalationLedgerEntry[];
  members: readonly SupervisorMember[];
}) {
  return (
    <section aria-labelledby="escalation-activity-heading" data-escalation-activity="" className="rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="escalation-activity-heading" className="font-heading text-base font-semibold tracking-tight">
          Activity <span className="font-normal text-muted-foreground tabular-nums">({history.length})</span>
        </h2>
      </div>
      {history.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No activity yet.</p>
      ) : (
        <ol className="mt-3 divide-y rounded-lg border">
          {history.map((entry) => (
            <li key={entry.sequence} data-escalation-activity-entry={entry.sequence} className="flex flex-col gap-1 px-3 py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {isEscalationDecisionEntry(entry) ? (
                  <span className="flex flex-wrap items-center gap-1.5">
                    <EscalationStatusBadge status={entry.previousStatus} />
                    <span aria-hidden="true" className="text-muted-foreground">
                      →
                    </span>
                    <EscalationStatusBadge status={entry.newStatus} />
                  </span>
                ) : entry.kind === "reassign" ? (
                  <span className="font-medium text-foreground">
                    Supervisor: {supervisorName(members, entry.previousSupervisorId)} → {supervisorName(members, entry.newSupervisorId)}
                  </span>
                ) : entry.kind === "priority" ? (
                  <span className="font-medium text-foreground">
                    Priority: {PRIORITY_LABELS[entry.previousPriority]} → {PRIORITY_LABELS[entry.newPriority]}
                  </span>
                ) : (
                  <span className="font-medium text-foreground">Internal note</span>
                )}
                <span className="text-xs text-muted-foreground">
                  <time dateTime={entry.effectiveAt}>{formatDateTime(entry.effectiveAt)}</time>
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                By {decidedByLabel(members, entry.decidedBy, entry.onBehalfOf)}
              </p>
              {entry.note && <p className="text-sm text-pretty text-foreground">{entry.note}</p>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
