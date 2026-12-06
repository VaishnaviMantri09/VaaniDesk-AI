"use client";

import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";

import { DelayBadge, DispatchStatusBadge } from "@/components/dispatches/dispatch-status-badge";
import { Arrow, describedBy, FieldError, firstVisible, inputClass } from "@/components/shared/dialog-form";
import { DIALOG_BACKDROP, DIALOG_POPUP } from "@/components/shared/dialog-surface";
import { IconButton } from "@/components/shared/icon-button";
import { WebhookOutcome } from "@/components/shared/webhook-outcome";
import { useAdjustedDispatches, useDispatchLog } from "@/components/simulation/simulation-session";
import { Button } from "@/components/ui/button";
import type { SavedDispatchChange } from "@/lib/api/operations";
import type { DispatchId, ISODateTime } from "@/lib/domain/common";
import {
  type Dispatch,
  type DispatchActionOption,
  dispatchActionOptions,
  type DispatchChangeErrors,
  type DispatchChangePreview,
  type DispatchChangeTarget,
  type DispatchMember,
  type DispatchStatus,
  type DispatchStatusChange,
  DISPATCH_STATUS_LABELS,
  type DispatchTiming,
  dispatchTiming,
  MAX_DISPATCH_NOTE_LENGTH,
  normalizeDispatchNote,
  validateDispatchChange,
} from "@/lib/domain/dispatches";
import { formatDateTime, formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

export type DispatchDialogHandle = Dialog.Handle<DispatchId>;

/** One handle per page: every Update status button on the page opens the same dialog for its dispatch. */
export function useDispatchDialogHandle(): DispatchDialogHandle {
  return useState(() => Dialog.createHandle<DispatchId>())[0];
}

/** Opens the status dialog for a dispatch. Focus returns here when the dialog closes. */
export function UpdateStatusTrigger({
  handle,
  dispatchId,
  compact = false,
  label,
  className,
}: {
  handle: DispatchDialogHandle;
  dispatchId: DispatchId;
  /** Short label for list rows; the accessible name still names the dispatch. */
  compact?: boolean;
  /** Optional contextual action label (e.g. "Mark packed", "Mark delivered"). */
  label?: string;
  className?: string;
}) {
  const visibleLabel = label ?? (compact ? "Update" : "Update status");
  const srSuffix = label ? ` (${dispatchId})` : compact ? ` status of ${dispatchId}` : ` of ${dispatchId}`;
  return (
    <Dialog.Trigger
      handle={handle}
      payload={dispatchId}
      data-update-status={dispatchId}
      render={<Button variant={compact ? "outline" : "default"} size={compact ? "sm" : "default"} className={className} />}
    >
      {visibleLabel}
      <span className="sr-only">{srSuffix}</span>
    </Dialog.Trigger>
  );
}

/**
 * The simulated status dialog: choose → review → recorded. `dispatches` are the sample records the
 * page shows; the dialog applies the session ledger itself, so it always validates against the
 * dispatch as it stands now, and every change is stamped with `asOf`, the sample snapshot time.
 */
export function DispatchStatusDialog({
  handle,
  dispatches,
  members,
  asOf,
  fallbackFocus,
}: {
  handle: DispatchDialogHandle;
  dispatches: readonly Dispatch[];
  /** The team (or at least the assignees), for the delivery-role rule and staff names. */
  members: readonly DispatchMember[];
  asOf: ISODateTime;
  /** Where focus goes on close if neither the dispatch's Update button nor its link is visible. */
  fallbackFocus?: RefObject<HTMLElement | null>;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root handle={handle}>
      {({ payload }) => (
        <Dialog.Portal>
          <Dialog.Backdrop className={DIALOG_BACKDROP} />
          <Dialog.Popup
            ref={popupRef}
            className={DIALOG_POPUP}
            data-status-dialog=""
            // Start on the first choice rather than the Close button.
            initialFocus={() => popupRef.current?.querySelector<HTMLElement>('input[type="radio"]') ?? true}
            // Back to the button that opened it (the visible one: the table and the cards each have
            // one, and pages kept hidden by <Activity> have more). A dispatch that became final has no
            // button any more, so then its link, then the page's fallback.
            finalFocus={() =>
              firstVisible(`[data-update-status="${payload}"]`) ??
              firstVisible(`[data-dispatch-link="${payload}"]`) ??
              fallbackFocus?.current ??
              true
            }
          >
            {payload !== undefined && (
              <StatusChangeFlow
                key={payload}
                dispatchId={payload}
                dispatches={dispatches}
                members={members}
                asOf={asOf}
                onClose={() => handle.close()}
              />
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
}

export type StatusDraft = { target: DispatchStatus | null; reason: string };
type Step =
  | { kind: "choose" }
  | { kind: "review"; preview: DispatchChangePreview }
  | { kind: "done"; change: DispatchStatusChange; saved: SavedDispatchChange | null };

const FIELD_ORDER = ["target", "reason"] as const;

function StatusChangeFlow({
  dispatchId,
  dispatches,
  members,
  asOf,
  onClose,
}: {
  dispatchId: DispatchId;
  dispatches: readonly Dispatch[];
  members: readonly DispatchMember[];
  asOf: ISODateTime;
  onClose: () => void;
}) {
  const log = useDispatchLog();
  const savedMode = log.mode === "saved";
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const current = useAdjustedDispatches(dispatches);
  const dispatch = current.find((d) => d.id === dispatchId) ?? null;
  const context = { members, effectiveAt: asOf };

  const [draft, setDraft] = useState<StatusDraft>({ target: null, reason: "" });
  const [errors, setErrors] = useState<DispatchChangeErrors>({});
  const [step, setStep] = useState<Step>({ kind: "choose" });

  const headingRef = useRef<HTMLHeadingElement>(null);
  const targetRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  /** Field to focus once the next render has attached its error text. */
  const pendingFocus = useRef<(typeof FIELD_ORDER)[number] | null>(null);

  useEffect(() => {
    if (step.kind !== "choose") headingRef.current?.focus();
  }, [step.kind]);

  useEffect(() => {
    const field = pendingFocus.current;
    if (!field) return;
    pendingFocus.current = null;
    ({ target: targetRef, reason: reasonRef })[field].current?.focus();
  });

  const showErrors = (next: DispatchChangeErrors) => {
    pendingFocus.current = FIELD_ORDER.find((field) => next[field]) ?? null;
    setErrors(next);
  };

  if (!dispatch) {
    return (
      <>
        <DialogHeading />
        <p role="alert" className="mt-4 text-sm">
          This dispatch is not in the sample data, so its status cannot be changed.
        </p>
        <div className="mt-6 flex justify-end">
          <Button onClick={onClose}>Close</Button>
        </div>
      </>
    );
  }

  const review = () => {
    const result = validateDispatchChange(current, { dispatchId, ...draft }, context);
    if (!result.ok) return showErrors(result.errors);
    setErrors({});
    setStep({ kind: "review", preview: result.preview });
  };

  const confirm = async () => {
    if (saving) return;
    setSaving(true);
    setFailure(null);
    // Re-validated against the latest ledger at the moment of recording, then saved (saved mode).
    const result = await log.save(dispatches, { dispatchId, ...draft }, context);
    setSaving(false);
    if (result.ok) return setStep({ kind: "done", change: result.change, saved: result.saved });
    if ("failure" in result) return setFailure(result.failure);
    setStep({ kind: "choose" });
    showErrors(result.errors);
  };

  const assignee = members.find((m) => m.id === dispatch.assigneeId)?.name ?? null;

  return (
    <>
      <DialogHeading dispatch={dispatch} />
      {step.kind === "choose" && (
        <StatusChooseStep
          dispatch={dispatch}
          assignee={assignee}
          options={dispatchActionOptions(dispatch, members)}
          asOf={asOf}
          draft={draft}
          errors={errors}
          onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
          onSubmit={review}
          onCancel={onClose}
          refs={{ target: targetRef, reason: reasonRef }}
          saved={savedMode}
        />
      )}
      {step.kind === "review" && (
        <StatusReviewStep
          preview={step.preview}
          headingRef={headingRef}
          onBack={() => {
            pendingFocus.current = "target";
            setFailure(null);
            setStep({ kind: "choose" });
          }}
          onConfirm={() => void confirm()}
          saved={savedMode}
          saving={saving}
          failure={failure}
        />
      )}
      {step.kind === "done" && <StatusDoneStep change={step.change} saved={step.saved} headingRef={headingRef} onDone={onClose} />}
    </>
  );
}

/** Title, dispatch and destination: the context every step shares. */
function DialogHeading({ dispatch }: { dispatch?: Dispatch }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <Dialog.Title className="font-heading text-lg font-semibold tracking-tight">Update dispatch status</Dialog.Title>
        {dispatch && (
          <Dialog.Description className="mt-0.5 text-sm text-pretty text-muted-foreground">
            <span className="font-mono">{dispatch.id}</span> · {dispatch.orderRef} to {dispatch.destination.city}
          </Dialog.Description>
        )}
      </div>
      <Dialog.Close render={<IconButton label="Close" icon={X} className="-mt-1 -mr-1 shrink-0" />} />
    </div>
  );
}

const TARGET_HINTS: Record<DispatchChangeTarget, string> = {
  packed: "Items are packed and ready to leave the warehouse.",
  "in-transit": "It has left the warehouse with the delivery staff.",
  delivered: "The customer has received it.",
  cancelled: "It will not be delivered. A reason is required.",
};

/** The dispatch as it stands now: status, promise and delivery staff. */
function CurrentDispatch({ dispatch, assignee, asOf }: { dispatch: Dispatch; assignee: string | null; asOf: ISODateTime }) {
  const timing = dispatchTiming(dispatch, asOf);
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-lg border bg-background/60 px-3 py-2.5 text-sm min-[420px]:grid-cols-2">
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">Current status</dt>
        <dd className="mt-0.5 flex flex-wrap items-center gap-1.5">
          <DispatchStatusBadge status={dispatch.status} />
          {timing.overdueMinutes !== null && <DelayBadge minutes={timing.overdueMinutes} />}
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">Promised by</dt>
        <dd>
          <time dateTime={dispatch.expectedBy}>{formatDateTime(dispatch.expectedBy)}</time>
        </dd>
      </div>
      <div className="min-w-0 min-[420px]:col-span-2">
        <dt className="text-xs text-muted-foreground">Delivery staff</dt>
        <dd>{assignee ?? (dispatch.assigneeId === null ? "Not assigned" : `Unknown team member (${dispatch.assigneeId})`)}</dd>
      </div>
    </dl>
  );
}

/** Step 1: the new status and a note (a required reason when cancelling). Presentational. */
export function StatusChooseStep({
  dispatch,
  assignee,
  options,
  asOf,
  draft,
  errors,
  onChange,
  onSubmit,
  onCancel,
  refs,
  saved = false,
}: {
  dispatch: Dispatch;
  assignee: string | null;
  options: readonly DispatchActionOption[];
  asOf: ISODateTime;
  draft: StatusDraft;
  errors: DispatchChangeErrors;
  onChange: (patch: Partial<StatusDraft>) => void;
  onSubmit: () => void;
  onCancel: () => void;
  refs?: { target: RefObject<HTMLInputElement | null>; reason: RefObject<HTMLTextAreaElement | null> };
  /** Saved in the backend's local demo store rather than simulated in this tab. */
  saved?: boolean;
}) {
  const id = useId();
  const ids = {
    targetError: `${id}-target-error`,
    blocked: `${id}-blocked`,
    reason: `${id}-reason`,
    reasonHint: `${id}-reason-hint`,
    reasonError: `${id}-reason-error`,
  };
  const available = options.filter((o) => o.available);
  const blocked = options.filter((o): o is Extract<DispatchActionOption, { available: false }> => !o.available);
  const cancelling = draft.target === "cancelled";
  const reasonLength = normalizeDispatchNote(draft.reason).length;

  return (
    <form
      noValidate
      data-step="choose"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      className="mt-4"
    >
      <CurrentDispatch dispatch={dispatch} assignee={assignee} asOf={asOf} />

      {errors.dispatch && (
        <p role="alert" className="mt-4 text-sm font-medium text-destructive">
          {errors.dispatch.message}
        </p>
      )}

      {available.length > 0 ? (
        <fieldset className="mt-5 min-w-0" aria-describedby={errors.target ? ids.targetError : undefined}>
          <legend className="text-sm font-medium">New status</legend>
          {errors.target && <FieldError id={ids.targetError}>{errors.target.message}</FieldError>}
          <div className="mt-2 grid grid-cols-1 gap-2">
            {available.map((option, index) => (
              <label
                key={option.target}
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-lg border bg-card p-3 transition-colors duration-150 hover:bg-muted/50",
                  "has-checked:border-primary has-checked:bg-accent has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
                  errors.target && "border-destructive",
                )}
              >
                <input
                  ref={index === 0 ? refs?.target : undefined}
                  type="radio"
                  name={`${id}-target`}
                  value={option.target}
                  checked={draft.target === option.target}
                  onChange={() => onChange({ target: option.target })}
                  aria-describedby={`${id}-target-${option.target}-hint`}
                  data-target={option.target}
                  className="mt-0.5 size-4 shrink-0 accent-primary outline-none"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{option.label}</span>
                  <span id={`${id}-target-${option.target}-hint`} className="mt-0.5 block text-xs text-muted-foreground">
                    {TARGET_HINTS[option.target]}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <p data-no-actions="" className="mt-5 rounded-lg border border-dashed px-3 py-3 text-sm text-pretty">
          <span className="font-medium">No status change is possible.</span>{" "}
          {DISPATCH_STATUS_LABELS[dispatch.status]} dispatches are final.
        </p>
      )}

      {blocked.length > 0 && (
        <div className="mt-4">
          <p id={ids.blocked} className="text-xs font-medium text-muted-foreground">
            Not available now
          </p>
          <ul aria-labelledby={ids.blocked} className="mt-1.5 space-y-1.5 text-sm">
            {blocked.map((option) => (
              <li key={option.target} data-blocked-action={option.target} className="text-pretty text-muted-foreground">
                <span className="font-medium text-foreground">{option.label}:</span> {option.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {available.length > 0 && (
        <div className="mt-5">
          <label htmlFor={ids.reason} className="text-sm font-medium">
            {cancelling ? "Reason for cancelling" : "Note (optional)"}
          </label>
          <p id={ids.reasonHint} className="mt-0.5 text-xs text-muted-foreground">
            {cancelling
              ? `Required. For example, the customer cancelled the order. Up to ${MAX_DISPATCH_NOTE_LENGTH} characters.`
              : `For example, a vehicle number or who signed for it. Up to ${MAX_DISPATCH_NOTE_LENGTH} characters.`}
          </p>
          {errors.reason && <FieldError id={ids.reasonError}>{errors.reason.message}</FieldError>}
          <textarea
            ref={refs?.reason}
            id={ids.reason}
            rows={2}
            value={draft.reason}
            onChange={(event) => onChange({ reason: event.target.value })}
            aria-invalid={errors.reason ? true : undefined}
            aria-required={cancelling ? true : undefined}
            aria-describedby={describedBy(ids.reasonHint, errors.reason && ids.reasonError)}
            className={cn(inputClass, "mt-2 block min-h-16 resize-y py-2")}
          />
          <p
            aria-hidden="true"
            className={cn(
              "mt-1 text-right text-xs tabular-nums",
              reasonLength > MAX_DISPATCH_NOTE_LENGTH ? "font-medium text-destructive" : "text-muted-foreground",
            )}
          >
            {reasonLength}/{MAX_DISPATCH_NOTE_LENGTH}
          </p>
        </div>
      )}

      <p className="mt-3 text-xs text-muted-foreground">
        {saved
          ? "You will review the change before anything is saved. It is saved in the local demo store on this computer and stays after a reload."
          : "Simulated: you will review the change before anything is recorded, and it applies only in this browser tab."}
      </p>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" size="lg" onClick={onCancel}>
          {available.length > 0 ? "Cancel" : "Close"}
        </Button>
        {available.length > 0 && (
          <Button type="submit" size="lg">
            Review change
          </Button>
        )}
      </div>
    </form>
  );
}

const TIME_LABELS: Record<DispatchStatus, string> = {
  scheduled: "Scheduled at",
  packed: "Packed at",
  "in-transit": "Dispatched at",
  delivered: "Delivered at",
  cancelled: "Cancelled at",
};

/** How the change moves the dispatch figures, in plain words. */
export function describeTimingEffects(before: DispatchTiming, after: DispatchTiming): string[] {
  const effects: string[] = [];
  if (before.active && !after.active) effects.push("No longer an active dispatch.");
  if (before.delayed && !after.delayed) effects.push("No longer counted as delayed.");
  if (before.dueToday && !after.dueToday) effects.push("No longer counted as due today.");
  if (!before.deliveredToday && after.deliveredToday) effects.push("Counted as delivered today.");
  if (after.overdueMinutes !== null) effects.push(`Still delayed: ${formatDuration(after.overdueMinutes)} past the promised time.`);
  else if (after.dueToday) effects.push("Still due today.");
  return effects.length > 0 ? effects : ["Delay and due-today figures are unchanged."];
}

/** The honesty statement shown before confirming. */
export function DispatchSimulationNote() {
  return (
    <p data-simulation-note="" className="rounded-lg border border-dashed border-input bg-background/60 px-3 py-2.5 text-sm text-pretty text-muted-foreground">
      <span className="font-medium text-foreground">This is a simulated status change.</span> It changes the sample figures in
      this browser tab only. No courier, customer or warehouse is contacted, no stock is moved, and reloading the page or
      opening a new tab clears it.
    </p>
  );
}

/** Step 2: what will change. Nothing is recorded until Confirm. */
export function StatusReviewStep({
  preview,
  headingRef,
  onBack,
  onConfirm,
  saved = false,
  saving = false,
  failure = null,
}: {
  preview: DispatchChangePreview;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onConfirm: () => void;
  /** Saved in the backend's local demo store rather than simulated in this tab. */
  saved?: boolean;
  saving?: boolean;
  /** Why the last save attempt failed (nothing was saved). */
  failure?: string | null;
}) {
  const { dispatch, result, previousStatus, newStatus, reason, effectiveAt } = preview;
  const effects = describeTimingEffects(dispatchTiming(dispatch, effectiveAt), dispatchTiming(result, effectiveAt));
  return (
    <div data-step="review" className="mt-4">
      <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
        {saved ? "Review the status change" : "Review the simulated status change"}
      </h3>
      <dl className="mt-3 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
        <dt className="text-muted-foreground">Dispatch</dt>
        <dd>
          <span className="font-mono font-medium">{dispatch.id}</span> · {dispatch.orderRef}
        </dd>
        <dt className="text-muted-foreground">Status</dt>
        <dd data-review-status="" className="flex flex-wrap items-center gap-1">
          <DispatchStatusBadge status={previousStatus} />
          <Arrow />
          <DispatchStatusBadge status={newStatus} />
        </dd>
        <dt className="text-muted-foreground">{TIME_LABELS[newStatus]}</dt>
        <dd data-review-time="">
          <time dateTime={effectiveAt}>{formatDateTime(effectiveAt)}</time>{" "}
          <span className="text-muted-foreground">(the sample data&apos;s current time, not your clock)</span>
        </dd>
        <dt className="text-muted-foreground">Effect</dt>
        <dd data-review-effects="">
          <ul className="space-y-0.5">
            {effects.map((effect) => (
              <li key={effect}>{effect}</li>
            ))}
          </ul>
        </dd>
        <dt className="text-muted-foreground">{newStatus === "cancelled" ? "Reason" : "Note"}</dt>
        <dd className="break-words">{reason ?? <span className="text-muted-foreground">None</span>}</dd>
        <dt className="text-muted-foreground">Stock</dt>
        <dd data-review-stock="" className="text-pretty">
          {saved
            ? "Unchanged. Dispatch status changes never deduct, reserve or restore stock."
            : "Unchanged. Simulated dispatch changes never deduct, reserve or restore stock."}
        </dd>
      </dl>
      <div className="mt-4">{saved ? <DispatchSavedNote /> : <DispatchSimulationNote />}</div>
      {failure && (
        <p role="alert" data-save-failure="" className="mt-4 text-sm font-medium text-pretty text-destructive">
          Not saved. {failure}
        </p>
      )}
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" size="lg" onClick={onBack} disabled={saving}>
          Back to edit
        </Button>
        <Button size="lg" onClick={onConfirm} disabled={saving} aria-busy={saving || undefined}>
          {saved ? (saving ? "Saving…" : failure ? "Try again" : "Confirm and save") : "Confirm simulated change"}
        </Button>
      </div>
    </div>
  );
}

/** The honesty statement for a change saved in the backend's local demo store. */
export function DispatchSavedNote() {
  return (
    <p data-saved-note="" className="rounded-lg border border-dashed border-input bg-background/60 px-3 py-2.5 text-sm text-pretty text-muted-foreground">
      <span className="font-medium text-foreground">This change is saved in the local demo store</span> on this computer and
      stays after a reload. No courier, customer or warehouse is contacted and no stock is moved. If a generic webhook is
      configured, the event is also sent to it; a failed delivery never undoes the change.
    </p>
  );
}

/** Step 3: confirmation of what was saved (saved mode) or recorded in this tab only. */
export function StatusDoneStep({
  change,
  saved = null,
  headingRef,
  onDone,
}: {
  change: DispatchStatusChange;
  /** The backend's record, when the change was saved in the local demo store. */
  saved?: SavedDispatchChange | null;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onDone: () => void;
}) {
  if (saved) {
    return (
      <div data-step="done" className="mt-4">
        <div role="status" className="rounded-lg border bg-background/60 p-4">
          <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
            Status change saved
          </h3>
          <p className="mt-2 text-sm text-pretty">
            <span className="font-mono">{change.dispatchId}</span> now shows{" "}
            <span className="font-semibold">{DISPATCH_STATUS_LABELS[change.newStatus]}</span>. Saved as{" "}
            <span className="font-mono">{saved.id}</span> in the local demo store; it stays after a reload.
          </p>
          <p className="mt-2 text-sm text-pretty text-muted-foreground">No courier, customer or warehouse was contacted, and no stock moved.</p>
          <WebhookOutcome delivery={saved.webhook} className="mt-3" />
        </div>
        <div className="mt-5 flex justify-end">
          <Button onClick={onDone}>
            Done
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div data-step="done" className="mt-4">
      <div role="status" className="rounded-lg border bg-background/60 p-4">
        <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
          Simulated status change recorded
        </h3>
        <p className="mt-2 text-sm text-pretty">
          <span className="font-mono">{change.dispatchId}</span> now shows{" "}
          <span className="font-semibold">{DISPATCH_STATUS_LABELS[change.newStatus]}</span> in this tab. It is entry #
          {change.sequence} in this tab&apos;s simulated session activity.
        </p>
        <p className="mt-2 text-sm text-pretty text-muted-foreground">
          No courier, customer or warehouse was contacted, and no stock moved. Reloading the page or opening a new tab clears
          it.
        </p>
      </div>
      <div className="mt-5 flex justify-end">
        <Button onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
