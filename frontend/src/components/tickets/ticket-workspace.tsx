"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { PageHeader } from "@/components/layout/page-header";
import { ClearFiltersButton, OperationsResultBar, OperationsSearchInput, opsSelectClass } from "@/components/operations/filter-controls";
import { SimulatedChangesNotice } from "@/components/simulation/simulated-changes-notice";
import { useAdjustedEscalations, useAdjustedTickets } from "@/components/simulation/simulation-session";
import { NewTicketDialog } from "@/components/tickets/new-ticket-dialog";
import { TicketList } from "@/components/tickets/ticket-list";
import { TicketActionTrigger, TicketUpdateDialog, useTicketDialogHandle } from "@/components/tickets/ticket-update-dialog";
import { describeOperationError, fetchSavedTickets, type SavedTicket } from "@/lib/api/operations";
import type { ISODateTime } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import type { Dispatch } from "@/lib/domain/dispatches";
import type { Product } from "@/lib/domain/inventory";
import type { Escalation } from "@/lib/domain/supervisor";
import {
  describeTickets,
  filterTicketRows,
  isTicketFiltering,
  NO_TICKET_FILTER,
  TICKET_PRIORITY_FILTER_LABELS,
  TICKET_PRIORITY_FILTERS,
  TICKET_STATUS_FILTERS,
  type TicketFilter,
  type TicketStatusFilter,
} from "@/lib/domain/ticket-list";
import {
  canReassign,
  isFinalTicket,
  orderTicketQueue,
  OVERDUE_TICKET_LABEL,
  type Ticket,
  type TicketMember,
  TICKET_STATUS_LABELS,
} from "@/lib/domain/tickets";
import { canHandleTickets } from "@/lib/domain/workspace";

/** Short labels for the status filter. "overdue" stands for the separate Open > 24h filter. */
const STATUS_OPTIONS: { value: TicketStatusFilter | "overdue"; label: string }[] = [
  ...TICKET_STATUS_FILTERS.map((value) => ({
    value,
    label: value === "all" ? "All statuses" : value === "unresolved" ? "Unresolved" : TICKET_STATUS_LABELS[value],
  })),
  { value: "overdue", label: OVERDUE_TICKET_LABEL },
];

/** Support Tickets: title with Create ticket, one filter row, the list, and the update dialog. */
export function TicketWorkspace({
  tickets,
  customers,
  products,
  members,
  escalations,
  asOf,
  dispatches = [],
  header,
  initialSavedTickets = [],
}: {
  /** Dispatches a new ticket can refer to. */
  dispatches?: readonly Pick<Dispatch, "id" | "orderRef" | "customerId">[];
  tickets: readonly Ticket[];
  customers: readonly Customer[];
  products: readonly Pick<Product, "id" | "name">[];
  members: readonly TicketMember[];
  /** Escalations as sampled. Read only: no ticket update changes one; this tab's decisions are applied here. */
  escalations: readonly Escalation[];
  /** The sample snapshot time: ages, Open > 24h overdue rule, and every simulated update use it. */
  asOf: ISODateTime;
  /** Optional page header, rendered with the Create ticket action. */
  header?: { title: string };
  /** Preloaded saved tickets (mainly for SSR tests). */
  initialSavedTickets?: readonly SavedTicket[];
}) {
  const id = useId();

  // Created tickets are saved in the backend's local demo store and merged directly into the main queue.
  const [saved, setSaved] = useState<SavedTicket[]>(() => [...initialSavedTickets]);
  const [savedStatus, setSavedStatus] = useState<{ state: "loading" | "ready" | "unavailable"; problem: string | null }>({
    state: initialSavedTickets.length > 0 ? "ready" : "loading",
    problem: null,
  });

  const loadSaved = useCallback(
    () =>
      fetchSavedTickets().then(
        (list) => {
          setSaved(list);
          setSavedStatus({ state: "ready", problem: null });
        },
        (error: unknown) => setSavedStatus({ state: "unavailable", problem: describeOperationError(error) }),
      ),
    [],
  );

  useEffect(() => {
    void loadSaved();
  }, [loadSaved]);

  const allTickets = useMemo(() => {
    const sampleIds = new Set(tickets.map((t) => t.id));
    return [...tickets, ...saved.map((s) => s.ticket).filter((t) => !sampleIds.has(t.id))];
  }, [tickets, saved]);

  const current = useAdjustedTickets(allTickets);
  const liveEscalations = useAdjustedEscalations(escalations);
  const [filter, setFilter] = useState<TicketFilter>(NO_TICKET_FILTER);
  const handle = useTicketDialogHandle();
  const searchRef = useRef<HTMLInputElement>(null);

  const set = (patch: Partial<TicketFilter>) => setFilter((prev) => ({ ...prev, ...patch }));
  const clearFilters = () => {
    setFilter(NO_TICKET_FILTER);
    searchRef.current?.focus();
  };

  const rows = useMemo(
    () => describeTickets(orderTicketQueue(current), { customers, products, members, escalations: liveEscalations }, asOf),
    [current, customers, products, members, liveEscalations, asOf],
  );
  const visible = filterTicketRows(rows, filter);
  const filtering = isTicketFiltering(filter);

  const owners = members.filter(canHandleTickets);

  const createTicketTrigger = (
    <NewTicketDialog
      customers={customers}
      members={members}
      dispatches={dispatches}
      onCreated={(ticket) => setSaved((list) => [...list, ticket])}
    />
  );

  return (
    <div className="flex flex-col gap-5">
      {header && <PageHeader title={header.title} actions={createTicketTrigger} />}

      <SimulatedChangesNotice />

      {savedStatus.state === "unavailable" && (
        <p
          role="alert"
          data-saved-tickets="unavailable"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-4 py-2.5 text-sm text-destructive"
        >
          <span>Couldn&apos;t load new tickets. {savedStatus.problem}</span>
          <button
            type="button"
            onClick={() => void loadSaved()}
            className="font-medium underline underline-offset-4"
          >
            Try again
          </button>
        </p>
      )}

      <section aria-labelledby="tickets-heading" className="flex flex-col gap-3">
        <h2 id="tickets-heading" className="sr-only">
          Ticket queue
        </h2>
        {!header && <div className="flex justify-end">{createTicketTrigger}</div>}

        <form
          role="search"
          aria-label="Ticket filters"
          onSubmit={(event) => event.preventDefault()}
          className="flex flex-col gap-2.5 lg:flex-row lg:items-center"
        >
          <OperationsSearchInput
            id={`${id}-query`}
            label="Search tickets"
            value={filter.query}
            onChange={(query) => set({ query })}
            placeholder="Search tickets..."
            inputRef={searchRef}
          />

          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            <label htmlFor={`${id}-status`} className="sr-only">
              Status
            </label>
            <select
              id={`${id}-status`}
              aria-label="Filter by status"
              value={filter.overdueOnly ? "overdue" : filter.status}
              onChange={(event) => {
                const value = event.target.value as TicketStatusFilter | "overdue";
                set(value === "overdue" ? { status: "all", overdueOnly: true } : { status: value, overdueOnly: false });
              }}
              className={`${opsSelectClass} sm:w-36`}
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>

            <label htmlFor={`${id}-priority`} className="sr-only">
              Priority
            </label>
            <select
              id={`${id}-priority`}
              aria-label="Filter by priority"
              value={filter.priority}
              onChange={(event) => set({ priority: event.target.value as TicketFilter["priority"] })}
              className={`${opsSelectClass} sm:w-36`}
            >
              {TICKET_PRIORITY_FILTERS.map((priority) => (
                <option key={priority} value={priority}>
                  {TICKET_PRIORITY_FILTER_LABELS[priority]}
                </option>
              ))}
            </select>

            <label htmlFor={`${id}-owner`} className="sr-only">
              Owner
            </label>
            <select
              id={`${id}-owner`}
              aria-label="Filter by owner"
              value={filter.owner}
              onChange={(event) => set({ owner: event.target.value as TicketFilter["owner"] })}
              className={`${opsSelectClass} sm:w-36`}
            >
              <option value="anyone">Anyone</option>
              <option value="unassigned">Unassigned</option>
              {owners.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>

            {filtering && <ClearFiltersButton onClick={clearFilters} />}
          </div>
        </form>

        <OperationsResultBar shown={visible.length} total={rows.length} noun="tickets" />

        <TicketList
          rows={visible}
          onClearFilters={clearFilters}
          actions={(row) => {
            if (isFinalTicket(row.ticket)) return null;
            // Single primary contextual action per row: unassigned tickets need an owner first; assigned tickets advance status.
            if (row.ticket.assigneeId === null && canReassign(row.ticket)) {
              return <TicketActionTrigger handle={handle} ticket={row.ticket} action="assign" compact />;
            }
            return <TicketActionTrigger handle={handle} ticket={row.ticket} action="status" compact />;
          }}
        />
      </section>

      <TicketUpdateDialog handle={handle} tickets={allTickets} members={members} escalations={escalations} asOf={asOf} fallbackFocus={searchRef} />
    </div>
  );
}
