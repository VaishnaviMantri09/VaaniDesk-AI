"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";

import { describedBy, FieldError, inputClass } from "@/components/shared/dialog-form";
import { DIALOG_BACKDROP, DIALOG_POPUP } from "@/components/shared/dialog-surface";
import { IconButton } from "@/components/shared/icon-button";
import { WebhookOutcome } from "@/components/shared/webhook-outcome";
import { PriorityBadge, TicketStatusBadge } from "@/components/tickets/ticket-badges";
import { Button, buttonVariants } from "@/components/ui/button";
import { createTicket, describeOperationError, type SavedTicket } from "@/lib/api/operations";
import { LANGUAGE_CODES, LANGUAGE_LABELS, type Priority, PRIORITIES, PRIORITY_LABELS } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import type { Dispatch } from "@/lib/domain/dispatches";
import {
  EMPTY_TICKET_DRAFT,
  MAX_TICKET_SUBJECT_LENGTH,
  MAX_TICKET_SUMMARY_LENGTH,
  type NewTicket,
  type NewTicketDraft,
  type NewTicketErrors,
  validateNewTicket,
} from "@/lib/domain/ticket-create";
import {
  TICKET_CATEGORIES,
  TICKET_CATEGORY_LABELS,
  TICKET_CHANNEL_LABELS,
  TICKET_CHANNELS,
  type TicketCategory,
  type TicketChannel,
  type TicketMember,
} from "@/lib/domain/tickets";
import { canHandleTickets } from "@/lib/domain/workspace";
import { cn } from "@/lib/utils";

type Props = {
  customers: readonly Customer[];
  members: readonly TicketMember[];
  dispatches: readonly Pick<Dispatch, "id" | "orderRef" | "customerId">[];
  /** Called once the backend has saved the ticket. */
  onCreated: (saved: SavedTicket) => void;
};

/** "New ticket": form → review → saved. The ticket is saved in the backend's local demo store. */
export function NewTicketDialog(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger data-new-ticket="" render={<Button />}>
        Create ticket
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className={DIALOG_BACKDROP} />
        <Dialog.Popup className={DIALOG_POPUP} data-new-ticket-dialog="">
          {open && <NewTicketFlow {...props} onClose={() => setOpen(false)} />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type Step = { kind: "form" } | { kind: "review"; ticket: NewTicket } | { kind: "done"; saved: SavedTicket };

function NewTicketFlow({ customers, members, dispatches, onCreated, onClose }: Props & { onClose: () => void }) {
  const [draft, setDraft] = useState<NewTicketDraft>(EMPTY_TICKET_DRAFT);
  const [errors, setErrors] = useState<NewTicketErrors>({});
  const [step, setStep] = useState<Step>({ kind: "form" });
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (step.kind !== "form") headingRef.current?.focus();
  }, [step.kind]);

  const set = (patch: Partial<NewTicketDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const customerName = (id: string) => customers.find((c) => c.id === id)?.name ?? id;
  const memberName = (id: string | null) => (id === null ? "Unassigned" : (members.find((m) => m.id === id)?.name ?? id));

  const review = () => {
    const result = validateNewTicket(draft, { customers, members, dispatches });
    if (!result.ok) return setErrors(result.errors);
    setErrors({});
    setFailure(null);
    setStep({ kind: "review", ticket: result.ticket });
  };

  const save = async (ticket: NewTicket) => {
    if (saving) return;
    setSaving(true);
    setFailure(null);
    try {
      const saved = await createTicket(ticket);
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
          <Dialog.Title className="font-heading text-lg font-semibold tracking-tight">New ticket</Dialog.Title>
          <Dialog.Description className="mt-0.5 text-xs text-pretty text-muted-foreground">
            Saved in the local demo store. No customer or team member is notified.
          </Dialog.Description>
        </div>
        <Dialog.Close render={<IconButton label="Close" icon={X} className="-mt-1 -mr-1 shrink-0" />} />
      </div>

      {step.kind === "form" && (
        <TicketForm
          draft={draft}
          errors={errors}
          customers={customers}
          members={members}
          dispatches={dispatches}
          onChange={set}
          onSubmit={review}
          onCancel={onClose}
        />
      )}

      {step.kind === "review" && (
        <div data-step="review" className="mt-4">
          <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
            Review the new ticket
          </h3>
          <dl className="mt-3 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Customer</dt>
            <dd>{customerName(step.ticket.customerId)}</dd>
            <dt className="text-muted-foreground">Subject</dt>
            <dd className="break-words font-medium">{step.ticket.subject}</dd>
            <dt className="text-muted-foreground">Description</dt>
            <dd className="break-words">{step.ticket.summary}</dd>
            <dt className="text-muted-foreground">Category</dt>
            <dd>{TICKET_CATEGORY_LABELS[step.ticket.category]}</dd>
            <dt className="text-muted-foreground">Priority</dt>
            <dd>
              <PriorityBadge priority={step.ticket.priority} />
            </dd>
            <dt className="text-muted-foreground">Channel</dt>
            <dd>
              {TICKET_CHANNEL_LABELS[step.ticket.channel]} · {LANGUAGE_LABELS[step.ticket.language]}
            </dd>
            <dt className="text-muted-foreground">Owner</dt>
            <dd>{memberName(step.ticket.assigneeId)}</dd>
            <dt className="text-muted-foreground">Dispatch</dt>
            <dd>{step.ticket.dispatchId ?? <span className="text-muted-foreground">None</span>}</dd>
            <dt className="text-muted-foreground">Status</dt>
            <dd>
              <TicketStatusBadge status="open" />
            </dd>
          </dl>
          <p className="mt-4 rounded-lg border border-dashed border-input bg-background/60 px-3 py-2.5 text-sm text-pretty text-muted-foreground">
            <span className="font-medium text-foreground">Nothing is saved until you create it.</span> The ticket is then saved in
            the local demo store and stays after a reload. If a generic webhook is configured, a ticket.created event is also sent
            to it; a failed delivery never loses the ticket.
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
            <Button size="lg" disabled={saving} aria-busy={saving || undefined} onClick={() => void save(step.ticket)}>
              {saving ? "Creating…" : failure ? "Try again" : "Create ticket"}
            </Button>
          </div>
        </div>
      )}

      {step.kind === "done" && (
        <div data-step="done" className="mt-4">
          <div role="status" className="rounded-lg border bg-background/60 p-4">
            <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
              Ticket {step.saved.ticket.id} created
            </h3>
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <TicketStatusBadge status={step.saved.ticket.status} />
              <PriorityBadge priority={step.saved.ticket.priority} />
              <span className="break-words">{step.saved.ticket.subject}</span>
            </p>
            <WebhookOutcome delivery={step.saved.webhook} className="mt-3" />
          </div>
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Link href={`/tickets/${step.saved.ticket.id}`} className={buttonVariants({ variant: "outline", size: "lg" })}>
              Open ticket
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

function TicketForm({
  draft,
  errors,
  customers,
  members,
  dispatches,
  onChange,
  onSubmit,
  onCancel,
}: {
  draft: NewTicketDraft;
  errors: NewTicketErrors;
  customers: readonly Customer[];
  members: readonly TicketMember[];
  dispatches: Props["dispatches"];
  onChange: (patch: Partial<NewTicketDraft>) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const err = (field: keyof NewTicketErrors) => (errors[field] ? `${id}-${field}-error` : undefined);
  const customerDispatches = dispatches.filter((d) => d.customerId === draft.customerId);
  const owners = members.filter(canHandleTickets);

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
            onChange({ customerId: event.target.value, dispatchId: "", ...(customer ? { language: customer.preferredLanguage } : {}) });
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

      <div className="sm:col-span-2">
        <label htmlFor={`${id}-subject`} className="text-sm font-medium">
          Subject
        </label>
        {errors.subject && <FieldError id={`${id}-subject-error`}>{errors.subject}</FieldError>}
        <input
          id={`${id}-subject`}
          value={draft.subject}
          maxLength={MAX_TICKET_SUBJECT_LENGTH + 50}
          aria-invalid={errors.subject ? true : undefined}
          aria-describedby={err("subject")}
          onChange={(event) => onChange({ subject: event.target.value })}
          placeholder="For example, wrong cable length delivered"
          className={cn(inputClass, "mt-1.5 h-9")}
        />
      </div>

      <div className="sm:col-span-2">
        <label htmlFor={`${id}-summary`} className="text-sm font-medium">
          Description
        </label>
        <p id={`${id}-summary-hint`} className="mt-0.5 text-xs text-muted-foreground">
          What happened and what the customer needs. Up to {MAX_TICKET_SUMMARY_LENGTH} characters.
        </p>
        {errors.summary && <FieldError id={`${id}-summary-error`}>{errors.summary}</FieldError>}
        <textarea
          id={`${id}-summary`}
          rows={3}
          value={draft.summary}
          aria-invalid={errors.summary ? true : undefined}
          aria-describedby={describedBy(`${id}-summary-hint`, err("summary"))}
          onChange={(event) => onChange({ summary: event.target.value })}
          className={cn(inputClass, "mt-1.5 block min-h-20 resize-y py-2")}
        />
      </div>

      <div>
        <label htmlFor={`${id}-category`} className="text-sm font-medium">
          Category
        </label>
        {errors.category && <FieldError id={`${id}-category-error`}>{errors.category}</FieldError>}
        <select
          id={`${id}-category`}
          value={draft.category}
          aria-invalid={errors.category ? true : undefined}
          aria-describedby={err("category")}
          onChange={(event) => onChange({ category: event.target.value as TicketCategory | "" })}
          className={selectClass}
        >
          <option value="">Choose…</option>
          {TICKET_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {TICKET_CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor={`${id}-priority`} className="text-sm font-medium">
          Priority
        </label>
        <select
          id={`${id}-priority`}
          value={draft.priority}
          onChange={(event) => onChange({ priority: event.target.value as Priority })}
          className={selectClass}
        >
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {PRIORITY_LABELS[p]}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor={`${id}-channel`} className="text-sm font-medium">
          Channel
        </label>
        <select
          id={`${id}-channel`}
          value={draft.channel}
          onChange={(event) => onChange({ channel: event.target.value as TicketChannel })}
          className={selectClass}
        >
          {TICKET_CHANNELS.map((c) => (
            <option key={c} value={c}>
              {TICKET_CHANNEL_LABELS[c]}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor={`${id}-language`} className="text-sm font-medium">
          Language
        </label>
        <select
          id={`${id}-language`}
          value={draft.language}
          onChange={(event) => onChange({ language: event.target.value as NewTicketDraft["language"] })}
          className={selectClass}
        >
          {LANGUAGE_CODES.map((l) => (
            <option key={l} value={l}>
              {LANGUAGE_LABELS[l]}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor={`${id}-owner`} className="text-sm font-medium">
          Owner (optional)
        </label>
        {errors.assignee && <FieldError id={`${id}-assignee-error`}>{errors.assignee}</FieldError>}
        <select
          id={`${id}-owner`}
          value={draft.assigneeId}
          aria-describedby={err("assignee")}
          onChange={(event) => onChange({ assigneeId: event.target.value })}
          className={selectClass}
        >
          <option value="">Unassigned</option>
          {owners.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor={`${id}-dispatch`} className="text-sm font-medium">
          Related dispatch (optional)
        </label>
        {errors.dispatch && <FieldError id={`${id}-dispatch-error`}>{errors.dispatch}</FieldError>}
        <select
          id={`${id}-dispatch`}
          value={draft.dispatchId}
          disabled={draft.customerId === ""}
          aria-describedby={err("dispatch")}
          onChange={(event) => onChange({ dispatchId: event.target.value })}
          className={selectClass}
        >
          <option value="">{draft.customerId === "" ? "Choose a customer first" : "None"}</option>
          {customerDispatches.map((d) => (
            <option key={d.id} value={d.id}>
              {d.id} · {d.orderRef}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col-reverse gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" size="lg" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="lg">
          Review ticket
        </Button>
      </div>
    </form>
  );
}
