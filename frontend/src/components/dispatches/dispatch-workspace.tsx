"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { DispatchList } from "@/components/dispatches/dispatch-list";
import { DispatchStatusDialog, UpdateStatusTrigger, useDispatchDialogHandle } from "@/components/dispatches/dispatch-status-dialog";
import { NewDispatchDialog } from "@/components/dispatches/new-dispatch-dialog";
import { PageHeader } from "@/components/layout/page-header";
import { ClearFiltersButton, OperationsResultBar, OperationsSearchInput, opsSelectClass } from "@/components/operations/filter-controls";
import { SimulatedChangesNotice } from "@/components/simulation/simulated-changes-notice";
import { useAdjustedDispatches, useDispatchLog } from "@/components/simulation/simulation-session";
import { describeOperationError, fetchSavedDispatches, type SavedDispatch } from "@/lib/api/operations";
import type { ISODateTime } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import {
  describeDispatches,
  DISPATCH_STATUS_FILTERS,
  DISPATCH_TIMING_FILTER_LABELS,
  DISPATCH_TIMING_FILTERS,
  type DispatchFilter,
  type DispatchStatusFilter,
  filterDispatchRows,
  isDispatchFiltering,
  NO_DISPATCH_FILTER,
} from "@/lib/domain/dispatch-list";
import { type Dispatch, type DispatchMember, type DispatchStatus, DISPATCH_STATUS_LABELS, isFinalDispatch } from "@/lib/domain/dispatches";
import type { Product } from "@/lib/domain/inventory";

/** Single contextual next-step label for active dispatches. */
function contextualDispatchLabel(status: DispatchStatus): string {
  switch (status) {
    case "scheduled":
      return "Mark packed";
    case "packed":
      return "Dispatch";
    case "in-transit":
      return "Mark delivered";
    default:
      return "Update";
  }
}

/** Short labels for the status filter. */
const STATUS_FILTER_LABELS: Record<DispatchStatusFilter, string> = {
  all: "All statuses",
  active: "Active",
  ...DISPATCH_STATUS_LABELS,
};

/** Dispatches: title with New dispatch, one filter row, the list, and the status dialog. */
export function DispatchWorkspace({
  dispatches,
  customers,
  products,
  members,
  asOf,
  header,
}: {
  dispatches: readonly Dispatch[];
  customers: readonly Customer[];
  products: readonly Product[];
  members: readonly DispatchMember[];
  /** The sample snapshot time: "today", "delayed" and every status change use it. */
  asOf: ISODateTime;
  /** Optional page header, rendered with the New dispatch action. */
  header?: { title: string };
}) {
  const id = useId();
  const log = useDispatchLog();
  const savedMode = log.mode === "saved";

  // Scope A: load dispatches created in the backend's local DemoStore when in saved mode.
  const [created, setCreated] = useState<SavedDispatch[]>([]);
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const loadCreated = useCallback(() => {
    if (!savedMode) return Promise.resolve();
    return fetchSavedDispatches().then(
      (list) => {
        setCreated(list);
        setLoadProblem(null);
      },
      (error: unknown) => setLoadProblem(describeOperationError(error)),
    );
  }, [savedMode]);

  useEffect(() => {
    void loadCreated();
  }, [loadCreated]);

  const allDispatches = useMemo(() => {
    const sampleIds = new Set(dispatches.map((d) => d.id));
    return [...created.map((s) => s.dispatch).filter((d) => !sampleIds.has(d.id)).reverse(), ...dispatches];
  }, [dispatches, created]);

  const current = useAdjustedDispatches(allDispatches);
  const [filter, setFilter] = useState<DispatchFilter>(NO_DISPATCH_FILTER);
  const handle = useDispatchDialogHandle();
  const searchRef = useRef<HTMLInputElement>(null);

  const set = (patch: Partial<DispatchFilter>) => setFilter((prev) => ({ ...prev, ...patch }));
  const clearFilters = () => {
    setFilter(NO_DISPATCH_FILTER);
    searchRef.current?.focus();
  };

  const rows = useMemo(
    () => describeDispatches(current, { customers, products, members }, asOf),
    [current, customers, products, members, asOf],
  );
  const visible = filterDispatchRows(rows, filter);
  const filtering = isDispatchFiltering(filter);

  const createButton = (
    <NewDispatchDialog
      customers={customers}
      products={products}
      members={members}
      asOf={asOf}
      onCreated={(saved) => setCreated((prev) => [...prev, saved])}
    />
  );

  return (
    <div className="flex flex-col gap-5">
      {header && <PageHeader title={header.title} actions={createButton} />}

      <SimulatedChangesNotice />

      {loadProblem && (
        <p
          role="alert"
          data-saved-dispatches="unavailable"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-4 py-2.5 text-sm text-destructive"
        >
          <span>Couldn&apos;t load new dispatches. {loadProblem}</span>
          <button
            type="button"
            onClick={() => void loadCreated()}
            className="font-medium underline underline-offset-4"
          >
            Try again
          </button>
        </p>
      )}

      <section aria-labelledby="dispatches-heading" className="flex flex-col gap-3">
        <h2 id="dispatches-heading" className="sr-only">
          Dispatches
        </h2>
        {!header && <div className="flex justify-end">{createButton}</div>}

        <form
          role="search"
          aria-label="Dispatch filters"
          onSubmit={(event) => event.preventDefault()}
          className="flex flex-col gap-2.5 sm:flex-row sm:items-center"
        >
          <OperationsSearchInput
            id={`${id}-query`}
            label="Search dispatches"
            value={filter.query}
            onChange={(query) => set({ query })}
            placeholder="Search dispatches..."
            inputRef={searchRef}
          />

          <div className="flex items-center gap-2">
            <label htmlFor={`${id}-status`} className="sr-only">
              Status
            </label>
            <select
              id={`${id}-status`}
              aria-label="Filter by status"
              value={filter.status}
              onChange={(event) => set({ status: event.target.value as DispatchStatusFilter })}
              className={`${opsSelectClass} flex-1 sm:w-40 sm:flex-none`}
            >
              {DISPATCH_STATUS_FILTERS.map((status) => (
                <option key={status} value={status}>
                  {STATUS_FILTER_LABELS[status]}
                </option>
              ))}
            </select>

            <label htmlFor={`${id}-timing`} className="sr-only">
              Timing
            </label>
            <select
              id={`${id}-timing`}
              aria-label="Filter by timing"
              value={filter.timing}
              onChange={(event) => set({ timing: event.target.value as DispatchFilter["timing"] })}
              className={`${opsSelectClass} flex-1 sm:w-40 sm:flex-none`}
            >
              {DISPATCH_TIMING_FILTERS.map((timing) => (
                <option key={timing} value={timing}>
                  {DISPATCH_TIMING_FILTER_LABELS[timing]}
                </option>
              ))}
            </select>

            {filtering && <ClearFiltersButton onClick={clearFilters} />}
          </div>
        </form>

        <OperationsResultBar shown={visible.length} total={rows.length} noun="dispatches" />

        <DispatchList
          rows={visible}
          onClearFilters={clearFilters}
          action={(row) =>
            isFinalDispatch(row.dispatch) ? null : (
              <UpdateStatusTrigger
                handle={handle}
                dispatchId={row.dispatch.id}
                label={contextualDispatchLabel(row.dispatch.status)}
                compact
              />
            )
          }
        />
      </section>

      <DispatchStatusDialog handle={handle} dispatches={allDispatches} members={members} asOf={asOf} fallbackFocus={searchRef} />
    </div>
  );
}
