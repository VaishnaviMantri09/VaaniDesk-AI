"use client";

import { type ReactNode, type RefObject, useId, useRef, useState } from "react";
import Link from "next/link";

import { DelayBadge, DispatchStatusBadge } from "@/components/dispatches/dispatch-status-badge";
import { StockStatusBadge } from "@/components/inventory/stock-status-badge";
import { FieldError, inputClass } from "@/components/shared/dialog-form";
import {
  useAdjustedDispatches,
  useAdjustedEscalations,
  useAdjustedProducts,
  useAdjustedTickets,
  useTicketUpdates,
} from "@/components/simulation/simulation-session";
import { OverdueTicketBadge, PriorityBadge, TicketStatusBadge } from "@/components/tickets/ticket-badges";
import { memberName, TicketActionTrigger, TicketUpdateDialog, useTicketDialogHandle } from "@/components/tickets/ticket-update-dialog";
import { Button } from "@/components/ui/button";
import { type ISODateTime, LANGUAGE_LABELS } from "@/lib/domain/common";
import { type Dispatch, dispatchTiming } from "@/lib/domain/dispatches";
import { getStockStatus, type Product } from "@/lib/domain/inventory";
import type { Escalation } from "@/lib/domain/supervisor";
import {
  awaitingEscalations,
  canReassign,
  isFinalTicket,
  isOverdueTicket,
  MAX_TICKET_NOTE_LENGTH,
  normalizeTicketNote,
  type Ticket,
  TICKET_CATEGORY_LABELS,
  TICKET_CHANNEL_LABELS,
  type TicketEscalation,
  ticketHistory,
  type TicketMember,
  type TicketUpdate,
} from "@/lib/domain/tickets";
import { formatDateTime, formatQuantity } from "@/lib/format";
import { dispatchHref, escalationHref, productHref } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/**
 * A ticket as it stands in this tab (sample record plus simulated updates): status, owner and next
 * steps with the update entry points, the customer's report, and the related dispatches and products
 * as they stand in this tab. Whether resolving is blocked follows this tab's supervisor decisions
 * on the ticket's escalations.
 */
export function TicketDetail({
  ticket: sample,
  tickets,
  members,
  escalations,
  dispatches,
  products,
  asOf,
}: {
  ticket: Ticket;
  /** Every sample ticket: the dialog shows each candidate owner's current workload. */
  tickets: readonly Ticket[];
  members: readonly TicketMember[];
  /** Escalations raised from the ticket, as sampled. Read only: this tab's decisions are applied here. */
  escalations: readonly Escalation[];
  /** The related dispatches and products, as sample records; this tab's changes are applied here. */
  dispatches: readonly Dispatch[];
  products: readonly Product[];
  asOf: ISODateTime;
}) {
  const { ledger, recordNote } = useTicketUpdates();
  const current = useAdjustedTickets(tickets);
  const liveEscalations = useAdjustedEscalations(escalations);
  const ticket = current.find((t) => t.id === sample.id) ?? sample;
  const history = ticketHistory(ledger, sample.id);
  const handle = useTicketDialogHandle();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const awaiting = awaitingEscalations(ticket.id, liveEscalations);

  return (
    <div className="flex min-w-0 flex-col gap-4 lg:gap-6">
      <StatusPanel
        ticket={ticket}
        members={members}
        awaiting={awaiting}
        asOf={asOf}
        headingRef={headingRef}
        actions={
          <>
            {!isFinalTicket(ticket) && <TicketActionTrigger handle={handle} ticket={ticket} action="status" primary />}
            {canReassign(ticket) && <TicketActionTrigger handle={handle} ticket={ticket} action="assign" />}
          </>
        }
      />
      <Report ticket={ticket} />
      <TicketActivityPanel
        ticket={ticket}
        history={history}
        members={members}
        onAddNote={(note) => recordNote(tickets, { ticketId: ticket.id, note }, { effectiveAt: asOf })}
      />
      <TicketRelatedRecords dispatches={dispatches} products={products} asOf={asOf} />
      {/* Once a ticket is closed it has no action buttons, so focus returns to the Status heading. */}
      <TicketUpdateDialog handle={handle} tickets={tickets} members={members} escalations={escalations} asOf={asOf} fallbackFocus={headingRef} />
    </div>
  );
}

function StatusPanel({
  ticket,
  members,
  awaiting,
  asOf,
  headingRef,
  actions,
}: {
  ticket: Ticket;
  members: readonly TicketMember[];
  awaiting: readonly TicketEscalation[];
  asOf: ISODateTime;
  headingRef: RefObject<HTMLHeadingElement | null>;
  actions: ReactNode;
}) {
  const time = (value: string | null, missing: string) =>
    value === null ? <span className="text-muted-foreground">{missing}</span> : <time dateTime={value}>{formatDateTime(value)}</time>;

  return (
    <section aria-labelledby="ticket-status-heading" data-status-panel="" className="@container rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id="ticket-status-heading" ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold tracking-tight outline-none">
            Status
          </h2>
          <p className="mt-2 flex flex-wrap items-center gap-1.5" data-current-status={ticket.status}>
            <TicketStatusBadge status={ticket.status} />
            <PriorityBadge priority={ticket.priority} />
            <OverdueTicketBadge overdue={isOverdueTicket(ticket, asOf)} />
          </p>
        </div>
        <div className="flex flex-wrap gap-2">{actions}</div>
      </div>

      {awaiting.length > 0 && (
        <p data-escalation-block="" className="mt-3 text-sm text-pretty">
          <span className="text-destructive">Resolving is blocked until {awaiting.map((e) => e.id).join(", ")} is decided.</span>{" "}
          {awaiting.map((e, index) => (
            <span key={e.id}>
              {index > 0 && " · "}
              <Link href={escalationHref(e.id)} data-escalation-link={e.id} className="font-medium text-primary underline-offset-4 hover:underline">
                Open {e.id}
              </Link>
            </span>
          ))}
        </p>
      )}

      <dl className="mt-4 grid grid-cols-1 gap-x-4 gap-y-3 border-t pt-4 text-sm @md:grid-cols-2">
        {[
          ["Owner", memberName(members, ticket.assigneeId)],
          ["Category", TICKET_CATEGORY_LABELS[ticket.category]],
          ["Channel", TICKET_CHANNEL_LABELS[ticket.channel]],
          ["Customer's language", LANGUAGE_LABELS[ticket.language]],
          ["Opened", time(ticket.createdAt, "")],
          ["Last updated", time(ticket.updatedAt, "")],
          ["Resolved at", time(ticket.resolvedAt, "Not resolved")],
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

/** The customer's issue as recorded on the ticket. */
function Report({ ticket }: { ticket: Ticket }) {
  return (
    <section aria-labelledby="ticket-report-heading" data-report-panel="" className="rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id="ticket-report-heading" className="font-heading text-base font-semibold tracking-tight">
        Customer&apos;s report
      </h2>
      <p className="mt-2 text-sm text-pretty">{ticket.summary}</p>
    </section>
  );
}

/**
 * Activity & internal notes for this ticket (Scope B), backed by the in-tab session ledger.
 * Never claims customer messaging, email delivery, or backend persistence.
 */
function TicketActivityPanel({
  ticket,
  history,
  members,
  onAddNote,
}: {
  ticket: Ticket;
  history: readonly TicketUpdate[];
  members: readonly TicketMember[];
  onAddNote: (note: string) => { ok: true } | { ok: false; errors: { ticket?: { message: string }; note?: { message: string } } };
}) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const closed = isFinalTicket(ticket);
  const length = normalizeTicketNote(draft).length;

  const submit = () => {
    const result = onAddNote(draft);
    if (!result.ok) {
      setConfirmation(null);
      setError(result.errors.note?.message ?? result.errors.ticket?.message ?? "Could not add note.");
      return;
    }
    setDraft("");
    setError(null);
    setConfirmation("Note added.");
  };

  return (
    <section aria-labelledby="ticket-activity-heading" data-ticket-activity="" className="rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id="ticket-activity-heading" className="font-heading text-base font-semibold tracking-tight">
        Activity <span className="font-normal text-muted-foreground tabular-nums">({history.length})</span>
      </h2>

      {!closed && (
        <form
          noValidate
          data-ticket-note-form=""
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          className="mt-3"
        >
          <label htmlFor={`${id}-note`} className="sr-only">
            Internal note
          </label>
          {error && <FieldError id={`${id}-note-error`}>{error}</FieldError>}
          <textarea
            id={`${id}-note`}
            rows={2}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              if (error) setError(null);
            }}
            placeholder="Add an internal note..."
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-note-error` : undefined}
            className={cn(inputClass, "block min-h-16 resize-y py-2")}
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <span
              aria-hidden="true"
              className={cn(
                "text-xs tabular-nums",
                length > MAX_TICKET_NOTE_LENGTH ? "font-medium text-destructive" : "text-muted-foreground",
              )}
            >
              {length}/{MAX_TICKET_NOTE_LENGTH}
            </span>
            <Button type="submit" variant="outline" size="sm">
              Add note
            </Button>
          </div>
          {confirmation && (
            <p role="status" className="mt-2 text-xs font-medium text-success">
              {confirmation}
            </p>
          )}
        </form>
      )}

      {history.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No activity yet.</p>
      ) : (
        <ol className="mt-3 divide-y rounded-md border">
          {history.map((entry) => (
            <li key={entry.sequence} data-ticket-activity-entry={entry.sequence} className="flex flex-col gap-1 px-3 py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {entry.kind === "status" ? (
                  <span className="flex flex-wrap items-center gap-1.5">
                    <TicketStatusBadge status={entry.previousStatus} />
                    <span aria-hidden="true" className="text-muted-foreground">
                      →
                    </span>
                    <TicketStatusBadge status={entry.newStatus} />
                  </span>
                ) : entry.kind === "assignment" ? (
                  <span className="font-medium text-foreground">
                    Owner: {entry.previousAssigneeId ? memberName(members, entry.previousAssigneeId) : "Unassigned"} →{" "}
                    {memberName(members, entry.newAssigneeId)}
                  </span>
                ) : (
                  <span className="font-medium text-foreground">Internal note</span>
                )}
                <span className="text-xs text-muted-foreground">
                  <time dateTime={entry.effectiveAt}>{formatDateTime(entry.effectiveAt)}</time>
                </span>
              </div>
              {entry.note && <p className="text-sm text-pretty text-muted-foreground">{entry.note}</p>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * The dispatches and products the ticket refers to, as they stand in this tab: dispatch statuses
 * include simulated status changes and stock includes simulated adjustments. Ticket updates never
 * change either.
 */
export function TicketRelatedRecords({ dispatches, products, asOf }: { dispatches: readonly Dispatch[]; products: readonly Product[]; asOf: ISODateTime }) {
  const liveDispatches = useAdjustedDispatches(dispatches);
  const liveProducts = useAdjustedProducts(products);
  const count = liveDispatches.length + liveProducts.length;

  return (
    <section aria-labelledby="ticket-related-heading" data-related="ticket" className="rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id="ticket-related-heading" className="font-heading text-base font-semibold tracking-tight">
        Related dispatches &amp; products <span className="font-normal text-muted-foreground tabular-nums">({count})</span>
      </h2>
      {count === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No related dispatches or products.
        </p>
      ) : (
        <ul className="mt-3 divide-y rounded-md border">
          {liveDispatches.map((d) => {
            const timing = dispatchTiming(d, asOf);
            return (
              <li key={d.id} data-related-dispatch={d.id} className="flex flex-col gap-1.5 px-3 py-3 text-sm">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <Link href={dispatchHref(d.id)} className="rounded-sm font-mono font-medium text-foreground hover:text-primary hover:underline hover:underline-offset-4">
                    {d.id}
                  </Link>
                  <span className="text-xs text-muted-foreground">
                    Dispatch · {d.orderRef} to {d.destination.city}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-1.5">
                  <DispatchStatusBadge status={d.status} />
                  {timing.overdueMinutes !== null && <DelayBadge minutes={timing.overdueMinutes} />}
                </span>
              </li>
            );
          })}
          {liveProducts.map((p) => {
            return (
              <li key={p.id} data-related-product={p.id} className="flex flex-col gap-1.5 px-3 py-3 text-sm">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <Link href={productHref(p.id)} className="rounded-sm font-medium text-pretty text-foreground hover:text-primary hover:underline hover:underline-offset-4">
                    {p.name}
                  </Link>
                  <span className="font-mono text-xs text-muted-foreground">{p.sku}</span>
                </span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-related-stock="">
                  <span>
                    In stock now:{" "}
                    <span className="font-medium text-foreground tabular-nums">
                      {formatQuantity(p.availableQty)} {p.unit}
                    </span>
                  </span>
                  <StockStatusBadge status={getStockStatus(p)} />
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
