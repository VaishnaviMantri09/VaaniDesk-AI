"use client";

import { useEffect, useState } from "react";

import { DispatchDetail } from "@/components/dispatches/dispatch-detail";
import { CustomerCard } from "@/components/shared/customer-card";
import { WebhookOutcome } from "@/components/shared/webhook-outcome";
import { describeOperationError, fetchSavedDispatch, type SavedDispatch } from "@/lib/api/operations";
import type { ISODateTime } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import type { DispatchMember } from "@/lib/domain/dispatches";
import type { Product } from "@/lib/domain/inventory";
import { formatDateTime } from "@/lib/format";

type State = { kind: "loading" } | { kind: "missing" } | { kind: "error"; message: string } | { kind: "ready"; saved: SavedDispatch };

/**
 * A dispatch created via POST /api/v1/dispatches (Scope A), loaded from the backend's local demo store.
 * Renders the full DispatchDetail experience so status transitions work identically to sample dispatches.
 */
export function SavedDispatchView({
  dispatchId,
  customers,
  products,
  members,
  asOf,
}: {
  dispatchId: string;
  customers: readonly Customer[];
  products: readonly Product[];
  members: readonly DispatchMember[];
  asOf: ISODateTime;
}) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let live = true;
    fetchSavedDispatch(dispatchId).then(
      (saved) => live && setState(saved ? { kind: "ready", saved } : { kind: "missing" }),
      (error: unknown) => live && setState({ kind: "error", message: describeOperationError(error) }),
    );
    return () => {
      live = false;
    };
  }, [dispatchId]);

  if (state.kind === "loading") {
    return (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-5">
        <div className="h-56 animate-pulse rounded-lg border bg-card" />
        <div className="h-56 animate-pulse rounded-lg border bg-card" />
      </div>
    );
  }
  if (state.kind === "missing") {
    return (
      <p role="alert" className="rounded-xl border border-dashed bg-card px-4 py-8 text-center text-sm text-muted-foreground">
        There is no dispatch <span className="font-mono font-medium text-foreground">{dispatchId}</span> in the sample data or the local demo store.
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <p role="alert" className="rounded-xl border border-dashed bg-card px-4 py-8 text-center text-sm text-destructive">
        {state.message}
      </p>
    );
  }

  const { saved } = state;
  const dispatch = saved.dispatch;
  const customer = customers.find((c) => c.id === dispatch.customerId) ?? null;
  const lineProducts = dispatch.items
    .map((item) => products.find((p) => p.id === item.productId))
    .filter((p): p is Product => p !== undefined);

  return (
    <div data-saved-dispatch-view={dispatch.id} className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-5">
      <DispatchDetail dispatch={dispatch} products={lineProducts} members={members} asOf={asOf} />
      <div className="flex min-w-0 flex-col gap-4 lg:gap-5">
        <CustomerCard customer={customer} customerId={dispatch.customerId} headingId="dispatch-customer-heading" />
        <section aria-labelledby="saved-dispatch-meta-heading" className="rounded-lg border bg-card p-4 sm:p-5">
          <h2 id="saved-dispatch-meta-heading" className="font-heading text-base font-semibold tracking-tight">
            Record source
          </h2>
          <p className="mt-1 text-sm text-pretty text-muted-foreground">
            Saved locally at{" "}
            <time dateTime={saved.recordedAt} className="font-medium text-foreground">
              {formatDateTime(saved.recordedAt)}
            </time>
            .
          </p>
          <WebhookOutcome delivery={saved.webhook} className="mt-3" />
        </section>
      </div>
    </div>
  );
}
