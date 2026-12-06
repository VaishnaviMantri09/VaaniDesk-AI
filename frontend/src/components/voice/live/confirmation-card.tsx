"use client";

import { useEffect, useId, useState } from "react";
import { ArrowRight, Check, ClipboardCheck, LoaderCircle, Timer, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { actionTitle, formatCountdown, quantityText, stockStatusLabel } from "@/lib/voice/live/copy";
import type { HandoffDetails, PendingAction, StockUpdateDetails, WorkflowDetails } from "@/lib/voice/live/protocol";

type ConfirmationCardProps = {
  action: PendingAction;
  /** Confirm or Cancel was pressed and the backend has not answered yet. */
  request: "confirm" | "cancel" | null;
  /** False when the session can no longer take an answer (closing, or the socket dropped). */
  enabled: boolean;
  onConfirm: (actionId: string) => void;
  onCancel: (actionId: string) => void;
};

/**
 * A proposed action waiting for explicit user confirmation before anything is saved.
 */
export function ConfirmationCard({ action, request, enabled, onConfirm, onCancel }: ConfirmationCardProps) {
  const titleId = useId();
  const readbackId = useId();
  const busy = request !== null;
  const disabled = busy || !enabled;

  return (
    <section
      aria-labelledby={titleId}
      aria-describedby={readbackId}
      data-pending-action={action.actionId}
      className="mx-4 my-3 rounded-xl border-2 border-warning/45 bg-card p-4 shadow-xs sm:mx-5 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <p className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-warning uppercase">
            <ClipboardCheck aria-hidden="true" className="size-3.5" strokeWidth={2} />
            Confirm before saving
          </p>
          <h3 id={titleId} className="mt-1 font-heading text-base font-semibold tracking-tight text-foreground">
            {actionTitle(action)}
          </h3>
        </div>
        <Expiry expiresAtMs={action.expiresAtMs} />
      </div>

      <p id={readbackId} data-readback="" className="mt-3 rounded-lg bg-muted/70 px-3 py-2.5 text-sm leading-relaxed text-foreground">
        {action.readback}
      </p>

      {action.details?.kind === "stock_update" && <StockUpdateRows details={action.details} />}
      {action.details?.kind === "workflow" && <WorkflowRows details={action.details} />}
      {action.details?.kind === "handoff" && <HandoffRows details={action.details} />}

      <p data-card-scope="" className="mt-3 text-xs text-muted-foreground">
        {cardScope(action)}
      </p>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <Button
          size="lg"
          data-control="confirm-action"
          disabled={disabled}
          focusableWhenDisabled
          onClick={() => onConfirm(action.actionId)}
          className="h-11 flex-1 px-4 text-sm font-medium aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
        >
          {request === "confirm" ? (
            <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
          ) : (
            <Check aria-hidden="true" />
          )}
          {request === "confirm" ? "Saving..." : "Confirm"}
        </Button>
        <Button
          size="lg"
          variant="outline"
          data-control="cancel-action"
          disabled={disabled}
          focusableWhenDisabled
          onClick={() => onCancel(action.actionId)}
          className="h-11 flex-1 px-4 text-sm font-medium aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
        >
          {request === "cancel" ? (
            <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
          ) : (
            <X aria-hidden="true" />
          )}
          {request === "cancel" ? "Cancelling..." : "Cancel"}
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        You can also say or type &ldquo;yes&rdquo; or &ldquo;no&rdquo;.
      </p>
    </section>
  );
}

/** Honest, plain-language scope: only a configured webhook leaves this computer. */
export function cardScope(action: Pick<PendingAction, "kind" | "details">): string {
  if (action.kind !== "handoff") {
    return "Demo mode: confirming saves this to the local demo store only. No external system or supplier is contacted.";
  }
  if (action.details?.kind === "handoff" && action.details.destination === "webhook") {
    return "Confirming saves this handoff (reason and need, no transcript) locally and sends it once to the configured webhook.";
  }
  return "Demo mode: confirming saves this handoff (reason and need, no transcript) in the local demo queue only. Nobody is contacted.";
}

function HandoffRows({ details }: { details: HandoffDetails }) {
  return (
    <dl data-action-details="handoff" className="mt-3 divide-y border-y text-sm">
      <Row label="Reason">{details.reason}</Row>
      <Row label="What you need">{details.intent}</Row>
      <Row label="Urgency">{details.urgency === "urgent" ? "Urgent" : "Normal"}</Row>
      {details.pendingAction && <Row label="Waiting request">{details.pendingAction}</Row>}
      <Row label="Destination">
        {details.destination === "webhook" ? "Configured handoff webhook" : "Local demo queue"}
      </Row>
    </dl>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 py-2 sm:flex-row sm:gap-4">
      <dt className="shrink-0 text-xs font-medium text-muted-foreground sm:w-28 sm:pt-0.5">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground">{children}</dd>
    </div>
  );
}

const CHANGE_LABELS: Record<StockUpdateDetails["adjustment"], string> = {
  received: "Received",
  issued: "Issued",
  correction: "Counted",
};

function StockUpdateRows({ details }: { details: StockUpdateDetails }) {
  const sign = details.adjustment === "received" ? "+" : details.adjustment === "issued" ? "−" : "";
  return (
    <dl data-action-details="stock_update" className="mt-3 divide-y border-y">
      <Row label="Product">
        <span className="font-medium">{details.productName}</span>
      </Row>
      <Row label="Change">
        {CHANGE_LABELS[details.adjustment]} {sign}
        {quantityText(details.quantity, details.unit)}
        {details.adjustment === "correction" && (
          <span className="text-muted-foreground"> (replaces current stock)</span>
        )}
      </Row>
      <Row label="New stock">
        <span className="inline-flex flex-wrap items-center gap-1.5 tabular-nums">
          {quantityText(details.previousQty, details.unit)}
          <ArrowRight aria-label="becomes" className="size-3.5 text-muted-foreground" />
          <span className="font-semibold">{quantityText(details.resultingQty, details.unit)}</span>
        </span>
      </Row>
      <Row label="Status">
        {details.statusBefore === details.statusAfter ? (
          stockStatusLabel(details.statusAfter)
        ) : (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {stockStatusLabel(details.statusBefore)}
            <ArrowRight aria-label="becomes" className="size-3.5 text-muted-foreground" />
            <span className="font-semibold">{stockStatusLabel(details.statusAfter)}</span>
          </span>
        )}
      </Row>
      {details.reason && <Row label="Reason">{details.reason}</Row>}
    </dl>
  );
}

function WorkflowRows({ details }: { details: WorkflowDetails }) {
  return (
    <dl data-action-details="workflow" className="mt-3 divide-y border-y">
      <Row label="Product">
        <span className="font-medium">{details.productName}</span>
      </Row>
      {details.quantity !== null && <Row label="Quantity">{quantityText(details.quantity, details.unit)}</Row>}
      <Row label="Current stock">
        <span className="tabular-nums">
          {quantityText(details.availableQty, details.unit)}
          <span className="text-muted-foreground"> · reorder at {quantityText(details.reorderLevel, details.unit)}</span>
        </span>
      </Row>
      {details.note && <Row label="Note">{details.note}</Row>}
    </dl>
  );
}

function Expiry({ expiresAtMs }: { expiresAtMs: number | null }) {
  const [remaining, setRemaining] = useState<number | null>(null);

  useEffect(() => {
    if (expiresAtMs === null) return;
    const tick = () => setRemaining(expiresAtMs - Date.now());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [expiresAtMs]);

  if (expiresAtMs === null) return null;
  const urgent = remaining !== null && remaining <= 30_000;
  return (
    <p
      data-expiry=""
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums",
        urgent ? "border-warning/50 text-warning" : "text-muted-foreground",
      )}
    >
      <Timer aria-hidden="true" className="size-3" />
      {remaining === null
        ? `Expires ${formatTime(new Date(expiresAtMs).toISOString())}`
        : remaining > 0
          ? formatCountdown(remaining)
          : "Expiring..."}
    </p>
  );
}
