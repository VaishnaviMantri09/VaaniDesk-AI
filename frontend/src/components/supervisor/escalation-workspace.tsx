"use client";

import { useId, useMemo, useRef, useState } from "react";

import { PageHeader } from "@/components/layout/page-header";
import { ClearFiltersButton, OperationsResultBar, OperationsSearchInput, opsSelectClass } from "@/components/operations/filter-controls";
import { SimulatedChangesNotice } from "@/components/simulation/simulated-changes-notice";
import { useAdjustedEscalations } from "@/components/simulation/simulation-session";
import { EscalationDecideTrigger, EscalationDecisionDialog, useEscalationDialogHandle } from "@/components/supervisor/escalation-decision-dialog";
import { EscalationList } from "@/components/supervisor/escalation-list";
import type { AssistantSession } from "@/lib/domain/assistant";
import type { ISODateTime } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import type { Dispatch } from "@/lib/domain/dispatches";
import {
  describeEscalations,
  ESCALATION_PRIORITY_FILTER_LABELS,
  ESCALATION_PRIORITY_FILTERS,
  ESCALATION_SOURCE_FILTER_LABELS,
  ESCALATION_SOURCE_FILTERS,
  ESCALATION_STATUS_FILTERS,
  type EscalationFilter,
  type EscalationStatusFilter,
  filterEscalationRows,
  isEscalationFiltering,
  NO_ESCALATION_FILTER,
} from "@/lib/domain/escalation-list";
import {
  type Escalation,
  escalationAuthority,
  ESCALATION_STATUS_LABELS,
  isUnresolvedEscalation,
  orderEscalationQueue,
  type SupervisorMember,
} from "@/lib/domain/supervisor";
import type { Ticket } from "@/lib/domain/tickets";
import { canSupervise } from "@/lib/domain/workspace";

/** Short labels for the status filter. */
const STATUS_FILTER_LABELS: Record<EscalationStatusFilter, string> = {
  all: "All statuses",
  unresolved: "Awaiting decision",
  decided: "Decided",
  ...ESCALATION_STATUS_LABELS,
};

/** Escalations: title, one filter row, the list (one Decide action per row), and the decision dialog. */
export function EscalationWorkspace({
  escalations,
  tickets,
  dispatches,
  sessions,
  customers,
  members,
  actorId,
  asOf,
  header,
}: {
  escalations: readonly Escalation[];
  /** Sample tickets: subjects and customers for the rows, and whether a decision makes one resolvable. */
  tickets: readonly Ticket[];
  dispatches: readonly Pick<Dispatch, "id" | "orderRef" | "customerId" | "destination">[];
  sessions: readonly Pick<AssistantSession, "id" | "title">[];
  customers: readonly Pick<Customer, "id" | "name" | "city">[];
  members: readonly SupervisorMember[];
  /** The signed-in sample member, who decides. */
  actorId: string;
  /** The sample snapshot time: ages and every simulated decision use it. */
  asOf: ISODateTime;
  /** Optional page header. */
  header?: { title: string };
}) {
  const id = useId();
  const current = useAdjustedEscalations(escalations);
  const [filter, setFilter] = useState<EscalationFilter>(NO_ESCALATION_FILTER);
  const handle = useEscalationDialogHandle();
  const searchRef = useRef<HTMLInputElement>(null);

  const set = (patch: Partial<EscalationFilter>) => setFilter((prev) => ({ ...prev, ...patch }));
  const clearFilters = () => {
    setFilter(NO_ESCALATION_FILTER);
    searchRef.current?.focus();
  };

  const rows = useMemo(
    () => describeEscalations(orderEscalationQueue(current), { tickets, dispatches, sessions, customers, members }, asOf),
    [current, tickets, dispatches, sessions, customers, members, asOf],
  );
  const visible = filterEscalationRows(rows, filter);
  const filtering = isEscalationFiltering(filter);

  const supervisors = members.filter(canSupervise);

  return (
    <div className="flex flex-col gap-5">
      {header && <PageHeader title={header.title} />}

      <SimulatedChangesNotice />

      <section aria-labelledby="escalations-heading" className="flex flex-col gap-3">
        <h2 id="escalations-heading" className="sr-only">
          Escalation queue
        </h2>

        <form
          role="search"
          aria-label="Escalation filters"
          onSubmit={(event) => event.preventDefault()}
          className="flex flex-col gap-2.5 lg:flex-row lg:items-center"
        >
          <OperationsSearchInput
            id={`${id}-query`}
            label="Search escalations"
            value={filter.query}
            onChange={(query) => set({ query })}
            placeholder="Search escalations..."
            inputRef={searchRef}
          />

          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            <label htmlFor={`${id}-status`} className="sr-only">
              Status
            </label>
            <select
              id={`${id}-status`}
              aria-label="Filter by status"
              value={filter.status}
              onChange={(event) => set({ status: event.target.value as EscalationStatusFilter })}
              className={`${opsSelectClass} sm:w-40`}
            >
              {ESCALATION_STATUS_FILTERS.map((status) => (
                <option key={status} value={status}>
                  {STATUS_FILTER_LABELS[status]}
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
              onChange={(event) => set({ priority: event.target.value as EscalationFilter["priority"] })}
              className={`${opsSelectClass} sm:w-36`}
            >
              {ESCALATION_PRIORITY_FILTERS.map((priority) => (
                <option key={priority} value={priority}>
                  {ESCALATION_PRIORITY_FILTER_LABELS[priority]}
                </option>
              ))}
            </select>

            <label htmlFor={`${id}-source`} className="sr-only">
              Source
            </label>
            <select
              id={`${id}-source`}
              aria-label="Filter by source"
              value={filter.source}
              onChange={(event) => set({ source: event.target.value as EscalationFilter["source"] })}
              className={`${opsSelectClass} sm:w-36`}
            >
              {ESCALATION_SOURCE_FILTERS.map((source) => (
                <option key={source} value={source}>
                  {ESCALATION_SOURCE_FILTER_LABELS[source]}
                </option>
              ))}
            </select>

            <label htmlFor={`${id}-supervisor`} className="sr-only">
              Supervisor
            </label>
            <select
              id={`${id}-supervisor`}
              aria-label="Filter by supervisor"
              value={filter.supervisor}
              onChange={(event) => set({ supervisor: event.target.value as EscalationFilter["supervisor"] })}
              className={`${opsSelectClass} sm:w-36`}
            >
              <option value="anyone">Anyone</option>
              {supervisors.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>

            {filtering && <ClearFiltersButton onClick={clearFilters} />}
          </div>
        </form>

        <OperationsResultBar shown={visible.length} total={rows.length} noun="escalations" />

        <EscalationList
          rows={visible}
          onClearFilters={clearFilters}
          action={(row) =>
            isUnresolvedEscalation(row.escalation) && escalationAuthority(row.escalation, actorId, members).ok ? (
              <EscalationDecideTrigger handle={handle} escalation={row.escalation} compact primary />
            ) : null
          }
        />
      </section>

      <EscalationDecisionDialog
        handle={handle}
        escalations={escalations}
        tickets={tickets}
        members={members}
        actorId={actorId}
        asOf={asOf}
        fallbackFocus={searchRef}
      />
    </div>
  );
}
