"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

import { WebhookOutcome } from "@/components/shared/webhook-outcome";
import { useAdjustedTickets } from "@/components/simulation/simulation-session";
import { PriorityBadge, TicketStatusBadge } from "@/components/tickets/ticket-badges";
import { describeOperationError, fetchSavedTicket, type SavedTicket } from "@/lib/api/operations";
import { LANGUAGE_LABELS } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import { TICKET_CATEGORY_LABELS, TICKET_CHANNEL_LABELS, type TicketMember } from "@/lib/domain/tickets";
import { formatDateTime } from "@/lib/format";

type State = { kind: "loading" } | { kind: "missing" } | { kind: "error"; message: string } | { kind: "ready"; saved: SavedTicket };

/**
 * A ticket created on /tickets, read from the backend's local demo store. Shows its status (with this
 * tab's simulated updates applied), details and the generic webhook delivery.
 */
export function SavedTicketView({
  ticketId,
  customers,
  members,
}: {
  ticketId: string;
  customers: readonly Pick<Customer, "id" | "name" | "city">[];
  members: readonly TicketMember[];
}) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let live = true;
    fetchSavedTicket(ticketId).then(
      (saved) => live && setState(saved ? { kind: "ready", saved } : { kind: "missing" }),
      (error: unknown) => live && setState({ kind: "error", message: describeOperationError(error) }),
    );
    return () => {
      live = false;
    };
  }, [ticketId]);

  const tickets = useAdjustedTickets(state.kind === "ready" ? [state.saved.ticket] : []);

  if (state.kind === "loading") return <p className="text-sm text-muted-foreground">Loading ticket {ticketId}…</p>;
  if (state.kind === "missing") {
    return (
      <p role="alert" className="rounded-xl border border-dashed px-4 py-6 text-center text-sm">
        There is no ticket {ticketId} in the sample data or the local demo store.
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <p role="alert" className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-destructive">
        {state.message}
      </p>
    );
  }

  const { saved } = state;
  const ticket = tickets[0] ?? saved.ticket;
  const customer = customers.find((c) => c.id === ticket.customerId);
  const owner = ticket.assigneeId ? (members.find((m) => m.id === ticket.assigneeId)?.name ?? ticket.assigneeId) : "Unassigned";
  const dispatch = ticket.related.find((r) => r.kind === "dispatch");

  return (
    <section aria-labelledby="saved-ticket-heading" data-saved-ticket-view={ticket.id} className="rounded-lg border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="saved-ticket-heading" className="font-heading text-base font-semibold tracking-tight">
          {ticket.subject}
        </h2>
        <TicketStatusBadge status={ticket.status} />
        <PriorityBadge priority={ticket.priority} />
      </div>
      <p className="mt-3 text-sm text-pretty break-words">{ticket.summary}</p>
      <dl className="mt-4 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Customer</dt>
        <dd>{customer ? `${customer.name} · ${customer.city}` : ticket.customerId}</dd>
        <dt className="text-muted-foreground">Category</dt>
        <dd>{TICKET_CATEGORY_LABELS[ticket.category]}</dd>
        <dt className="text-muted-foreground">Channel</dt>
        <dd>
          {TICKET_CHANNEL_LABELS[ticket.channel]} · {LANGUAGE_LABELS[ticket.language]}
        </dd>
        <dt className="text-muted-foreground">Owner</dt>
        <dd>{owner}</dd>
        <dt className="text-muted-foreground">Dispatch</dt>
        <dd>
          {dispatch ? (
            <Link href={`/dispatches/${dispatch.id}`} className="font-mono text-primary hover:underline">
              {dispatch.id}
            </Link>
          ) : (
            <span className="text-muted-foreground">None</span>
          )}
        </dd>
        <dt className="text-muted-foreground">Created</dt>
        <dd>
          <time dateTime={ticket.createdAt}>{formatDateTime(ticket.createdAt)}</time> <span className="text-muted-foreground">(sample time)</span>
        </dd>
        <dt className="text-muted-foreground">Saved</dt>
        <dd>
          <time dateTime={saved.recordedAt}>{formatDateTime(saved.recordedAt)}</time>
        </dd>
      </dl>
      <WebhookOutcome delivery={saved.webhook} className="mt-4" />
    </section>
  );
}
