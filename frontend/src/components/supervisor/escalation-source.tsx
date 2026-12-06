"use client";

import Link from "next/link";

import { DelayBadge, DispatchStatusBadge } from "@/components/dispatches/dispatch-status-badge";
import { useAdjustedDispatches, useAdjustedEscalations, useAdjustedTickets } from "@/components/simulation/simulation-session";
import { PriorityBadge, TicketStatusBadge } from "@/components/tickets/ticket-badges";
import type { EscalationSourceDetail } from "@/lib/data/supervisor";
import { type ISODateTime, LANGUAGE_LABELS } from "@/lib/domain/common";
import { type Dispatch, dispatchTiming } from "@/lib/domain/dispatches";
import { ESCALATION_SOURCE_LABELS } from "@/lib/domain/escalation-list";
import { type Escalation, isUnresolvedEscalation, type SupervisorMember, supervisorName } from "@/lib/domain/supervisor";
import { awaitingEscalations, isOpenTicket, type Ticket } from "@/lib/domain/tickets";
import { formatDateTime } from "@/lib/format";
import { dispatchHref, escalationHref, recordHref, ticketHref } from "@/lib/navigation";

const listIds = (ids: readonly string[]) => (ids.length <= 1 ? ids.join("") : `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}`);

/**
 * The record an escalation was raised from, as it stands in this tab: a ticket with this tab's ticket
 * updates applied, a dispatch with its status changes applied, or the recorded conversation. Also
 * what the escalation blocks, following this tab's decisions. Deciding an escalation never changes
 * the record.
 */
export function EscalationSource({
  escalation: sample,
  siblings,
  source,
  members,
  asOf,
}: {
  escalation: Escalation;
  /** Every escalation from the same source (this one included), as sampled. */
  siblings: readonly Escalation[];
  source: EscalationSourceDetail;
  members: readonly SupervisorMember[];
  asOf: ISODateTime;
}) {
  return (
    <section aria-labelledby="escalation-source-heading" data-escalation-source={source.kind} className="h-fit min-w-0 rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id="escalation-source-heading" className="font-heading text-base font-semibold tracking-tight">
        Raised from
      </h2>
      {source.kind === "ticket" ? (
        <TicketSource source={source} escalation={sample} siblings={siblings} members={members} />
      ) : source.kind === "dispatch" ? (
        <DispatchSource dispatch={source.dispatch} id={source.id} asOf={asOf} />
      ) : (
        <ConversationSource source={source} members={members} />
      )}
    </section>
  );
}

function Unavailable({ label, id }: { label: string; id: string }) {
  return (
    <p className="mt-3 text-sm text-muted-foreground">
      The {label.toLowerCase()} record ({id}) is not available.
    </p>
  );
}

function TicketSource({
  source,
  escalation: sampleEscalation,
  siblings,
  members,
}: {
  source: Extract<EscalationSourceDetail, { kind: "ticket" }>;
  escalation: Escalation;
  siblings: readonly Escalation[];
  members: readonly SupervisorMember[];
}) {
  const tickets = useAdjustedTickets(source.ticket ? [source.ticket] : []);
  const escalations = useAdjustedEscalations(siblings);
  const ticket = tickets[0] ?? null;
  if (!source.ticket || !ticket) return <Unavailable label={ESCALATION_SOURCE_LABELS.ticket} id={source.id} />;
  const escalation = escalations.find((e) => e.id === sampleEscalation.id) ?? sampleEscalation;
  return (
    <>
      <div data-source-record={ticket.id} className="mt-3 rounded-lg border px-3 py-3 text-sm">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <Link href={ticketHref(ticket.id)} className="rounded-sm font-mono font-medium text-foreground hover:text-primary hover:underline hover:underline-offset-4">
            {ticket.id}
          </Link>
          <span className="text-xs text-muted-foreground">Support ticket</span>
        </span>
        <span className="mt-0.5 block font-medium text-pretty">{ticket.subject}</span>
        <span className="mt-2 flex flex-wrap items-center gap-1.5">
          <TicketStatusBadge status={ticket.status} />
          <PriorityBadge priority={ticket.priority} />
        </span>
        <span className="mt-2 block text-xs text-muted-foreground">
          Owner: {ticket.assigneeId === null ? "Not assigned" : supervisorName(members, ticket.assigneeId)}
        </span>
      </div>
      <TicketBlock ticket={ticket} escalation={escalation} escalations={escalations} />
    </>
  );
}

/** What the escalation blocks: resolving its ticket, while it (or another from the ticket) awaits a decision. */
function TicketBlock({ ticket, escalation, escalations }: { ticket: Ticket; escalation: Escalation; escalations: readonly Escalation[] }) {
  const others = awaitingEscalations(ticket.id, escalations).filter((e) => e.id !== escalation.id);
  const open = isOpenTicket(ticket);
  if (!open) return null;
  if (isUnresolvedEscalation(escalation)) {
    return (
      <p data-blocks="blocked" className="mt-3 text-sm text-pretty text-destructive">
        Blocks resolving {ticket.id}.
      </p>
    );
  }
  if (others.length > 0) {
    return (
      <p data-blocks="still-blocked" className="mt-3 text-sm text-pretty">
        <span className="text-destructive">
          {ticket.id} is still blocked by {listIds(others.map((e) => e.id))}.
        </span>{" "}
        {others.map((e) => (
          <Link key={e.id} href={escalationHref(e.id)} className="font-medium text-primary underline-offset-4 hover:underline">
            Open {e.id}
          </Link>
        ))}
      </p>
    );
  }
  return (
    <p data-blocks="unblocked" className="mt-3 text-sm text-pretty text-muted-foreground">
      No longer blocks {ticket.id}.
    </p>
  );
}

function DispatchSource({ dispatch: sample, id, asOf }: { dispatch: Dispatch | null; id: Extract<EscalationSourceDetail, { kind: "dispatch" }>["id"]; asOf: ISODateTime }) {
  const dispatches = useAdjustedDispatches(sample ? [sample] : []);
  const dispatch = dispatches[0] ?? null;
  if (!sample || !dispatch) return <Unavailable label={ESCALATION_SOURCE_LABELS.dispatch} id={id} />;
  const timing = dispatchTiming(dispatch, asOf);
  return (
    <>
      <div data-source-record={dispatch.id} className="mt-3 rounded-lg border px-3 py-3 text-sm">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <Link href={dispatchHref(dispatch.id)} className="rounded-sm font-mono font-medium text-foreground hover:text-primary hover:underline hover:underline-offset-4">
            {dispatch.id}
          </Link>
          <span className="text-xs text-muted-foreground">
            Dispatch · {dispatch.orderRef} to {dispatch.destination.city}
          </span>
        </span>
        <span className="mt-2 flex flex-wrap items-center gap-1.5">
          <DispatchStatusBadge status={dispatch.status} />
          {timing.overdueMinutes !== null && <DelayBadge minutes={timing.overdueMinutes} />}
        </span>
      </div>
    </>
  );
}

function ConversationSource({ source, members }: { source: Extract<EscalationSourceDetail, { kind: "assistant-session" }>; members: readonly SupervisorMember[] }) {
  const session = source.session;
  if (!session) return <Unavailable label={ESCALATION_SOURCE_LABELS["assistant-session"]} id={source.id} />;
  return (
    <>
      <div data-source-record={session.id} className="mt-3 rounded-lg border px-3 py-3 text-sm">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <Link
            href={recordHref({ kind: "assistant-session", id: session.id })}
            className="rounded-sm font-mono font-medium text-foreground hover:text-primary hover:underline hover:underline-offset-4"
          >
            {session.id}
          </Link>
          <span className="text-xs text-muted-foreground">
            {LANGUAGE_LABELS[session.language]} conversation · {formatDateTime(session.startedAt)}
          </span>
        </span>
        <span className="mt-0.5 block font-medium text-pretty">{session.title}</span>
        <span className="mt-2 block text-xs text-muted-foreground">
          With {supervisorName(members, session.memberId)}
        </span>
      </div>
    </>
  );
}
