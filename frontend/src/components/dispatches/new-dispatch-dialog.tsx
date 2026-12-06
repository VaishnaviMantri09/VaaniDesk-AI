"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Dialog } from "@base-ui/react/dialog";
import { Trash2, X } from "lucide-react";

import { DispatchStatusBadge } from "@/components/dispatches/dispatch-status-badge";
import { FieldError, inputClass } from "@/components/shared/dialog-form";
import { DIALOG_BACKDROP, DIALOG_POPUP } from "@/components/shared/dialog-surface";
import { IconButton } from "@/components/shared/icon-button";
import { WebhookOutcome } from "@/components/shared/webhook-outcome";
import { Button, buttonVariants } from "@/components/ui/button";
import { createDispatch, describeOperationError, type SavedDispatch } from "@/lib/api/operations";
import type { ISODateTime } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import {
  DELIVERY_WINDOW_LABELS,
  EMPTY_DISPATCH_DRAFT,
  type NewDispatch,
  type NewDispatchDraft,
  type NewDispatchErrors,
  validateNewDispatch,
} from "@/lib/domain/dispatch-create";
import type { DispatchMember } from "@/lib/domain/dispatches";
import type { Product } from "@/lib/domain/inventory";
import { canDeliver } from "@/lib/domain/workspace";
import { formatDateTime, formatQuantity } from "@/lib/format";
import { dispatchHref } from "@/lib/navigation";
import { cn } from "@/lib/utils";

type Props = {
  customers: readonly Customer[];
  products: readonly Product[];
  members: readonly DispatchMember[];
  asOf: ISODateTime;
  /** Called once the backend has saved the new dispatch. */
  onCreated: (saved: SavedDispatch) => void;
};

/**
 * Create Dispatch dialog (Scope A): form → review → saved.
 * Uses the real POST /api/v1/dispatches endpoint backed by the local DemoStore.
 */
export function NewDispatchDialog(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger data-new-dispatch="" render={<Button />}>
        Create dispatch
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className={DIALOG_BACKDROP} />
        <Dialog.Popup className={DIALOG_POPUP} data-new-dispatch-dialog="">
          {open && <NewDispatchFlow {...props} onClose={() => setOpen(false)} />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type Step = { kind: "form" } | { kind: "review"; dispatch: NewDispatch } | { kind: "done"; saved: SavedDispatch };

function NewDispatchFlow({ customers, products, members, asOf, onCreated, onClose }: Props & { onClose: () => void }) {
  const [draft, setDraft] = useState<NewDispatchDraft>(EMPTY_DISPATCH_DRAFT);
  const [errors, setErrors] = useState<NewDispatchErrors>({});
  const [step, setStep] = useState<Step>({ kind: "form" });
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (step.kind !== "form") headingRef.current?.focus();
  }, [step.kind]);

  const set = (patch: Partial<NewDispatchDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const customerName = (id: string) => customers.find((c) => c.id === id)?.name ?? id;
  const memberName = (id: string | null) => (id === null ? "Not assigned" : (members.find((m) => m.id === id)?.name ?? id));
  const productOf = (id: string) => products.find((p) => p.id === id);

  const review = () => {
    const result = validateNewDispatch(draft, { customers, products, members, asOf });
    if (!result.ok) return setErrors(result.errors);
    setErrors({});
    setFailure(null);
    setStep({ kind: "review", dispatch: result.dispatch });
  };

  const save = async (dispatch: NewDispatch) => {
    if (saving) return;
    setSaving(true);
    setFailure(null);
    try {
      const saved = await createDispatch(dispatch);
      onCreated(saved);
      setStep({ kind: "done", saved });
    } catch (error) {
      setFailure(describeOperationError(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Dialog.Title className="font-heading text-lg font-semibold tracking-tight">Create dispatch</Dialog.Title>
          <Dialog.Description className="mt-0.5 text-xs text-pretty text-muted-foreground">
            Saved in the local demo store. No courier is contacted or stock deducted.
          </Dialog.Description>
        </div>
        <Dialog.Close render={<IconButton label="Close" icon={X} className="-mt-1 -mr-1 shrink-0" />} />
      </div>

      {step.kind === "form" && (
        <DispatchForm
          draft={draft}
          errors={errors}
          customers={customers}
          products={products}
          members={members}
          onChange={set}
          onSubmit={review}
          onCancel={onClose}
        />
      )}

      {step.kind === "review" && (
        <div data-step="review" className="mt-4">
          <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
            Review the new dispatch
          </h3>
          <dl className="mt-3 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Customer</dt>
            <dd>{customerName(step.dispatch.customerId)}</dd>
            <dt className="text-muted-foreground">Order ref</dt>
            <dd className="font-mono">{step.dispatch.orderRef ?? "Auto-generated (SO-5xxx)"}</dd>
            <dt className="text-muted-foreground">Destination</dt>
            <dd>
              {step.dispatch.destinationCity}, {step.dispatch.destinationState}
            </dd>
            <dt className="text-muted-foreground">Items</dt>
            <dd>
              <ul className="space-y-0.5">
                {step.dispatch.items.map((item) => {
                  const p = productOf(item.productId);
                  return (
                    <li key={item.productId}>
                      {p?.name ?? item.productId} ·{" "}
                      <span className="font-medium tabular-nums">
                        {formatQuantity(item.quantity)}
                        {p ? ` ${p.unit}` : ""}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </dd>
            <dt className="text-muted-foreground">Delivery staff</dt>
            <dd>{memberName(step.dispatch.assigneeId)}</dd>
            <dt className="text-muted-foreground">Scheduled for</dt>
            <dd>{formatDateTime(step.dispatch.scheduledFor)}</dd>
            <dt className="text-muted-foreground">Promised by</dt>
            <dd>{formatDateTime(step.dispatch.expectedBy)}</dd>
            <dt className="text-muted-foreground">Initial status</dt>
            <dd>
              <DispatchStatusBadge status="scheduled" />
            </dd>
          </dl>
          <p className="mt-4 rounded-lg border border-dashed border-input bg-background/60 px-3 py-2.5 text-sm text-pretty text-muted-foreground">
            <span className="font-medium text-foreground">Nothing is saved until you create it.</span> The dispatch is saved in the
            local demo store and stays after a reload. No stock is reserved or deducted, and no courier or customer is notified.
          </p>
          {failure && (
            <p role="alert" className="mt-4 text-sm font-medium text-pretty text-destructive">
              Not saved. {failure}
            </p>
          )}
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" size="lg" disabled={saving} onClick={() => setStep({ kind: "form" })}>
              Back to edit
            </Button>
            <Button size="lg" disabled={saving} aria-busy={saving || undefined} onClick={() => void save(step.dispatch)}>
              {saving ? "Creating…" : failure ? "Try again" : "Create dispatch"}
            </Button>
          </div>
        </div>
      )}

      {step.kind === "done" && (
        <div data-step="done" className="mt-4">
          <div role="status" className="rounded-lg border bg-background/60 p-4">
            <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
              Dispatch {step.saved.dispatch.id} created
            </h3>
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <DispatchStatusBadge status={step.saved.dispatch.status} />
              <span className="font-mono text-muted-foreground">{step.saved.dispatch.orderRef}</span>
              <span>
                {customerName(step.saved.dispatch.customerId)} · {step.saved.dispatch.destination.city}
              </span>
            </p>
            <WebhookOutcome delivery={step.saved.webhook} className="mt-3" />
          </div>
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Link href={dispatchHref(step.saved.dispatch.id)} className={buttonVariants({ variant: "outline", size: "lg" })}>
              Open dispatch
            </Link>
            <Button size="lg" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

const selectClass = cn(inputClass, "mt-1.5 h-9");

function DispatchForm({
  draft,
  errors,
  customers,
  products,
  members,
  onChange,
  onSubmit,
  onCancel,
}: {
  draft: NewDispatchDraft;
  errors: NewDispatchErrors;
  customers: readonly Customer[];
  products: readonly Product[];
  members: readonly DispatchMember[];
  onChange: (patch: Partial<NewDispatchDraft>) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const err = (field: keyof NewDispatchErrors) => (errors[field] ? `${id}-${field}-error` : undefined);
  const drivers = members.filter(canDeliver);

  const updateItem = (index: number, patch: Partial<NewDispatchDraft["items"][number]>) => {
    const next = draft.items.map((item, i) => (i === index ? { ...item, ...patch } : item));
    onChange({ items: next });
  };

  const addItem = () => {
    if (draft.items.length >= 10) return;
    onChange({ items: [...draft.items, { productId: "", quantity: "10" }] });
  };

  const removeItem = (index: number) => {
    if (draft.items.length <= 1) return;
    onChange({ items: draft.items.filter((_, i) => i !== index) });
  };

  return (
    <form
      noValidate
      data-step="form"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2"
    >
      <div className="sm:col-span-2">
        <label htmlFor={`${id}-customer`} className="text-sm font-medium">
          Customer
        </label>
        {errors.customer && <FieldError id={`${id}-customer-error`}>{errors.customer}</FieldError>}
        <select
          id={`${id}-customer`}
          value={draft.customerId}
          aria-invalid={errors.customer ? true : undefined}
          aria-describedby={err("customer")}
          onChange={(event) => {
            const customer = customers.find((c) => c.id === event.target.value);
            onChange({
              customerId: event.target.value,
              destinationCity: customer?.city ?? "",
              destinationState: customer?.state ?? "Maharashtra",
            });
          }}
          className={selectClass}
        >
          <option value="">Choose a customer…</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.city}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor={`${id}-city`} className="text-sm font-medium">
          Destination city
        </label>
        <input
          id={`${id}-city`}
          value={draft.destinationCity}
          aria-invalid={errors.destination ? true : undefined}
          aria-describedby={err("destination")}
          onChange={(event) => onChange({ destinationCity: event.target.value })}
          placeholder="e.g. Pune"
          className={cn(inputClass, "mt-1.5 h-9")}
        />
      </div>

      <div>
        <label htmlFor={`${id}-state`} className="text-sm font-medium">
          State
        </label>
        <input
          id={`${id}-state`}
          value={draft.destinationState}
          aria-invalid={errors.destination ? true : undefined}
          aria-describedby={err("destination")}
          onChange={(event) => onChange({ destinationState: event.target.value })}
          placeholder="e.g. Maharashtra"
          className={cn(inputClass, "mt-1.5 h-9")}
        />
      </div>
      {errors.destination && (
        <div className="sm:col-span-2 -mt-2">
          <FieldError id={`${id}-destination-error`}>{errors.destination}</FieldError>
        </div>
      )}

      <div className="sm:col-span-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">Items</span>
          <Button type="button" variant="outline" size="xs" onClick={addItem} disabled={draft.items.length >= 10}>
            Add line
          </Button>
        </div>
        {errors.items && <FieldError id={`${id}-items-error`}>{errors.items}</FieldError>}
        <div className="mt-2 space-y-2">
          {draft.items.map((item, index) => (
            <div key={index} className="grid grid-cols-[minmax(0,1fr)_5.5rem_auto] items-center gap-2">
              <select
                aria-label={`Product for line ${index + 1}`}
                value={item.productId}
                onChange={(event) => updateItem(index, { productId: event.target.value })}
                className={cn(inputClass, "h-9")}
              >
                <option value="">Choose a product…</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.unit})
                  </option>
                ))}
              </select>
              <input
                aria-label={`Quantity for line ${index + 1}`}
                type="number"
                min={1}
                step={1}
                value={item.quantity}
                onChange={(event) => updateItem(index, { quantity: event.target.value })}
                className={cn(inputClass, "h-9 tabular-nums")}
              />
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                onClick={() => removeItem(index)}
                disabled={draft.items.length <= 1}
                aria-label={`Remove line ${index + 1}`}
              >
                <Trash2 aria-hidden="true" className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      </div>

      <div>
        <label htmlFor={`${id}-driver`} className="text-sm font-medium">
          Delivery staff (optional)
        </label>
        {errors.assignee && <FieldError id={`${id}-assignee-error`}>{errors.assignee}</FieldError>}
        <select
          id={`${id}-driver`}
          value={draft.assigneeId}
          aria-describedby={err("assignee")}
          onChange={(event) => onChange({ assigneeId: event.target.value })}
          className={selectClass}
        >
          <option value="">Not assigned</option>
          {drivers.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor={`${id}-window`} className="text-sm font-medium">
          Delivery window
        </label>
        <select
          id={`${id}-window`}
          value={draft.deliveryWindow}
          onChange={(event) => onChange({ deliveryWindow: event.target.value as NewDispatchDraft["deliveryWindow"] })}
          className={selectClass}
        >
          {(Object.keys(DELIVERY_WINDOW_LABELS) as NewDispatchDraft["deliveryWindow"][]).map((win) => (
            <option key={win} value={win}>
              {DELIVERY_WINDOW_LABELS[win]}
            </option>
          ))}
        </select>
      </div>

      <div className="sm:col-span-2">
        <label htmlFor={`${id}-order-ref`} className="text-sm font-medium">
          Sales order reference (optional)
        </label>
        {errors.orderRef && <FieldError id={`${id}-orderRef-error`}>{errors.orderRef}</FieldError>}
        <input
          id={`${id}-order-ref`}
          value={draft.orderRef}
          aria-invalid={errors.orderRef ? true : undefined}
          aria-describedby={err("orderRef")}
          onChange={(event) => onChange({ orderRef: event.target.value })}
          placeholder="Leave blank to auto-generate (e.g. SO-5001)"
          className={cn(inputClass, "mt-1.5 h-9 font-mono")}
        />
      </div>

      <div className="flex flex-col-reverse gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" size="lg" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="lg">
          Review dispatch
        </Button>
      </div>
    </form>
  );
}
