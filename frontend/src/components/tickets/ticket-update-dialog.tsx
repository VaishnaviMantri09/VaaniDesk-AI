"use client";

import { type RefObject, useId, useRef, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";

import { Arrow, describedBy, FieldError, firstVisible, NoteField, useFlowFocus } from "@/components/shared/dialog-form";
import { DIALOG_BACKDROP, DIALOG_POPUP } from "@/components/shared/dialog-surface";
import { IconButton } from "@/components/shared/icon-button";
import { useAdjustedEscalations, useAdjustedTickets, useTicketUpdates } from "@/components/simulation/simulation-session";
import { EscalatedBadge, PriorityBadge, TicketStatusBadge } from "@/components/tickets/ticket-badges";
import { Button } from "@/components/ui/button";
import { type ISODateTime, LANGUAGE_LABELS, type MemberId, type TicketId } from "@/lib/domain/common";
import type { Escalation } from "@/lib/domain/supervisor";
import {
  awaitingEscalations,
  canReassign,
  isFinalTicket,
  isHighPriorityOpen,
  isOpenTicket,
  isReopening,
  MAX_TICKET_NOTE_LENGTH,
  normalizeTicketNote,
  requiredNotePrompt,
  type Ticket,
  type TicketAssignmentErrors,
  type TicketAssignmentPreview,
  type TicketChangeTarget,
  type TicketEscalation,
  type TicketMember,
  type TicketOwnerCandidate,
  ticketOwnerCandidates,
  type TicketStatus,
  type TicketStatusErrors,
  type TicketStatusOption,
  ticketStatusOptions,
  type TicketStatusPreview,
  TICKET_STATUS_LABELS,
  type TicketUpdate,
  validateTicketAssignment,
  validateTicketStatusChange,
} from "@/lib/domain/tickets";
import { TEAM_ROLE_LABELS } from "@/lib/domain/workspace";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Which update the dialog is for: a status change or an (re)assignment. They are separate events. */
export type TicketDialogAction = "status" | "assign";
export type TicketDialogPayload = { ticketId: TicketId; action: TicketDialogAction };
export type TicketDialogHandle = Dialog.Handle<TicketDialogPayload>;

/** One handle per page: every ticket action button on the page opens the same dialog. */
export function useTicketDialogHandle(): TicketDialogHandle {
  return useState(() => Dialog.createHandle<TicketDialogPayload>())[0];
}

/** A team member's name for display; a labelled placeholder when the record is unavailable. */
export function memberName(members: readonly Pick<TicketMember, "id" | "name">[], id: MemberId | null): string {
  if (id === null) return "Not assigned";
  return members.find((m) => m.id === id)?.name ?? `Unknown team member (${id})`;
}

/**
 * Opens the dialog for one ticket and one kind of update. Focus returns here when the dialog closes.
 * Callers hide it when the update is impossible (status on a closed ticket, assignment on a resolved
 * or closed one).
 */
export function TicketActionTrigger({
  handle,
  ticket,
  action,
  compact = false,
  primary = false,
  className,
}: {
  handle: TicketDialogHandle;
  ticket: Pick<Ticket, "id" | "assigneeId">;
  action: TicketDialogAction;
  /** Short label for list rows; the accessible name still names the ticket. */
  compact?: boolean;
  /** The page's main action (solid button). */
  primary?: boolean;
  className?: string;
}) {
  const assigning = ticket.assigneeId === null;
  const [label, extra] =
    action === "status"
      ? [compact ? "Update" : "Update status", compact ? ` status of ${ticket.id}` : ` of ${ticket.id}`]
      : assigning
        ? [compact ? "Assign" : "Assign owner", compact ? ` an owner to ${ticket.id}` : ` to ${ticket.id}`]
        : [compact ? "Reassign" : "Reassign owner", compact ? ` ${ticket.id}` : ` of ${ticket.id}`];
  return (
    <Dialog.Trigger
      handle={handle}
      payload={{ ticketId: ticket.id, action }}
      data-ticket-action={action}
      data-ticket-id={ticket.id}
      render={<Button variant={primary ? "default" : "outline"} size={compact ? "sm" : "default"} className={className} />}
    >
      {label}
      <span className="sr-only">{extra}</span>
    </Dialog.Trigger>
  );
}

/**
 * The simulated ticket update dialog: choose → review → recorded, for a status change or an
 * assignment. `tickets` are sample records (pass every ticket so owner workloads are complete); the
 * dialog applies the session ledger itself, so it always validates against the ticket as it stands
 * now, and every update is stamped with `asOf`, the sample snapshot time.
 */
export function TicketUpdateDialog({
  handle,
  tickets,
  members,
  escalations,
  asOf,
  fallbackFocus,
}: {
  handle: TicketDialogHandle;
  tickets: readonly Ticket[];
  /** The team: the owner rule, assignment choices and names. */
  members: readonly TicketMember[];
  /**
   * Escalations as sampled (at least those raised from these tickets). Read only: the dialog applies
   * this tab's supervisor decisions to them, and the session applies the latest ones at confirmation.
   */
  escalations: readonly Escalation[];
  asOf: ISODateTime;
  /** Where focus goes on close if none of the ticket's action buttons or its link is visible. */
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
            data-ticket-dialog={payload?.action ?? ""}
            // Start on the first choice rather than the Close button.
            initialFocus={() => popupRef.current?.querySelector<HTMLElement>('input[type="radio"]') ?? true}
            // Back to the button that opened it (the visible one: the table and the cards each have
            // one). If that action is no longer possible, the ticket's other action, then its link,
            // then the page's fallback.
            finalFocus={() =>
              (payload &&
                (firstVisible(`[data-ticket-action="${payload.action}"][data-ticket-id="${payload.ticketId}"]`) ??
                  firstVisible(`[data-ticket-action][data-ticket-id="${payload.ticketId}"]`) ??
                  firstVisible(`[data-ticket-link="${payload.ticketId}"]`))) ??
              fallbackFocus?.current ??
              true
            }
          >
            {payload !== undefined &&
              (payload.action === "status" ? (
                <StatusFlow
                  key={`${payload.ticketId}-status`}
                  ticketId={payload.ticketId}
                  tickets={tickets}
                  members={members}
                  escalations={escalations}
                  asOf={asOf}
                  onClose={() => handle.close()}
                />
              ) : (
                <AssignFlow
                  key={`${payload.ticketId}-assign`}
                  ticketId={payload.ticketId}
                  tickets={tickets}
                  members={members}
                  escalations={escalations}
                  asOf={asOf}
                  onClose={() => handle.close()}
                />
              ))}
          </Dialog.Popup>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
}

type FlowProps = {
  ticketId: TicketId;
  tickets: readonly Ticket[];
  members: readonly TicketMember[];
  /** Sample escalations: this tab's decisions are applied for display and at confirmation. */
  escalations: readonly Escalation[];
  asOf: ISODateTime;
  onClose: () => void;
};

function MissingTicket({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <>
      <DialogHeading title={title} />
      <p role="alert" className="mt-4 text-sm">
        This ticket is not in the sample data, so it cannot be updated.
      </p>
      <div className="mt-6 flex justify-end">
        <Button onClick={onClose}>Close</Button>
      </div>
    </>
  );
}

/* ─── Status change ──────────────────────────────────────────────────────────────────────────── */

export type TicketStatusDraftState = { target: TicketStatus | null; note: string };
type StatusStep = { kind: "choose" } | { kind: "review"; preview: TicketStatusPreview } | { kind: "done"; update: TicketUpdate };
const STATUS_FIELDS = ["target", "note"] as const;

function StatusFlow({ ticketId, tickets, members, escalations: samples, asOf, onClose }: FlowProps) {
  const { recordStatus } = useTicketUpdates();
  const current = useAdjustedTickets(tickets);
  const escalations = useAdjustedEscalations(samples);
  const ticket = current.find((t) => t.id === ticketId) ?? null;
  const context = { members, escalations, effectiveAt: asOf };

  const [draft, setDraft] = useState<TicketStatusDraftState>({ target: null, note: "" });
  const [errors, setErrors] = useState<TicketStatusErrors>({});
  const [step, setStep] = useState<StatusStep>({ kind: "choose" });
  const targetRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const { headingRef, focusNext } = useFlowFocus(step.kind, { target: targetRef, note: noteRef });

  if (!ticket) return <MissingTicket title="Update ticket status" onClose={onClose} />;

  const showErrors = (next: TicketStatusErrors) => {
    focusNext(STATUS_FIELDS.find((field) => next[field]) ?? null);
    setErrors(next);
  };
  const review = () => {
    const result = validateTicketStatusChange(current, { ticketId, ...draft }, context);
    if (!result.ok) return showErrors(result.errors);
    setErrors({});
    setStep({ kind: "review", preview: result.preview });
  };
  const confirm = () => {
    // Re-validated against the latest ticket and escalation ledgers at the moment of recording.
    const result = recordStatus(tickets, { ticketId, ...draft }, { members, escalations: samples, effectiveAt: asOf });
    if (result.ok) return setStep({ kind: "done", update: result.update });
    setStep({ kind: "choose" });
    showErrors(result.errors);
  };

  return (
    <>
      <DialogHeading title="Update ticket status" ticket={ticket} />
      {step.kind === "choose" && (
        <TicketStatusChooseStep
          ticket={ticket}
          owner={memberName(members, ticket.assigneeId)}
          escalations={awaitingEscalations(ticket.id, escalations)}
          options={ticketStatusOptions(ticket, context)}
          draft={draft}
          errors={errors}
          onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
          onSubmit={review}
          onCancel={onClose}
          refs={{ target: targetRef, note: noteRef }}
        />
      )}
      {step.kind === "review" && (
        <TicketStatusReviewStep
          preview={step.preview}
          owner={memberName(members, step.preview.ticket.assigneeId)}
          headingRef={headingRef}
          onBack={() => {
            focusNext("target");
            setStep({ kind: "choose" });
          }}
          onConfirm={confirm}
        />
      )}
      {step.kind === "done" && <TicketUpdateDoneStep update={step.update} members={members} headingRef={headingRef} onDone={onClose} />}
    </>
  );
}

/** Title, ticket and subject: the context every step shares. */
function DialogHeading({ title, ticket }: { title: string; ticket?: Ticket }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <Dialog.Title className="font-heading text-lg font-semibold tracking-tight">{title}</Dialog.Title>
        {ticket && (
          <Dialog.Description className="mt-0.5 text-sm text-pretty text-muted-foreground">
            <span className="font-mono">{ticket.id}</span> · {ticket.subject}
          </Dialog.Description>
        )}
      </div>
      <Dialog.Close render={<IconButton label="Close" icon={X} className="-mt-1 -mr-1 shrink-0" />} />
    </div>
  );
}

function targetHint(from: TicketStatus, target: TicketChangeTarget): string {
  if (isReopening(from, target)) return "The issue came back or was not solved. A reason is required.";
  switch (target) {
    case "in-progress":
      return "Someone on the team is working on it.";
    case "waiting-on-customer":
      return "Waiting for the customer to reply or act.";
    case "resolved":
      return "The customer's issue is solved. A resolution note is required.";
    case "closed":
      return "No further work. Closed tickets are final.";
  }
}

/** The ticket as it stands now: status, priority, owner and any escalation awaiting a decision. */
function CurrentTicket({ ticket, owner, escalations }: { ticket: Ticket; owner: string; escalations: readonly TicketEscalation[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-lg border bg-background/60 px-3 py-2.5 text-sm min-[420px]:grid-cols-2">
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">Current status</dt>
        <dd className="mt-0.5 flex flex-wrap items-center gap-1.5">
          <TicketStatusBadge status={ticket.status} />
          <EscalatedBadge escalations={escalations} />
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">Priority</dt>
        <dd className="mt-0.5">
          <PriorityBadge priority={ticket.priority} />
        </dd>
      </div>
      <div className="min-w-0 min-[420px]:col-span-2">
        <dt className="text-xs text-muted-foreground">Owner</dt>
        <dd>{owner}</dd>
      </div>
    </dl>
  );
}

function FormButtons({ canSubmit, submitLabel, onCancel }: { canSubmit: boolean; submitLabel: string; onCancel: () => void }) {
  return (
    <>
      <p className="mt-3 text-xs text-muted-foreground">
        Simulated: you will review the update before anything is recorded, and it applies only in this browser tab.
      </p>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" size="lg" onClick={onCancel}>
          {canSubmit ? "Cancel" : "Close"}
        </Button>
        {canSubmit && (
          <Button type="submit" size="lg">
            {submitLabel}
          </Button>
        )}
      </div>
    </>
  );
}

/** Step 1 of a status change: the new status and its note. Presentational. */
export function TicketStatusChooseStep({
  ticket,
  owner,
  escalations,
  options,
  draft,
  errors,
  onChange,
  onSubmit,
  onCancel,
  refs,
}: {
  ticket: Ticket;
  owner: string;
  /** Escalations from the ticket awaiting a supervisor decision. */
  escalations: readonly TicketEscalation[];
  options: readonly TicketStatusOption[];
  draft: TicketStatusDraftState;
  errors: TicketStatusErrors;
  onChange: (patch: Partial<TicketStatusDraftState>) => void;
  onSubmit: () => void;
  onCancel: () => void;
  refs?: { target: RefObject<HTMLInputElement | null>; note: RefObject<HTMLTextAreaElement | null> };
}) {
  const id = useId();
  const available = options.filter((o) => o.available);
  const blocked = options.filter((o): o is Extract<TicketStatusOption, { available: false }> => !o.available);
  const prompt = requiredNotePrompt(ticket.status, draft.target);
  const resolving = draft.target === "resolved";
  const reopening = draft.target !== null && isReopening(ticket.status, draft.target);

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
      <CurrentTicket ticket={ticket} owner={owner} escalations={escalations} />

      {errors.ticket && (
        <p role="alert" className="mt-4 text-sm font-medium text-destructive">
          {errors.ticket.message}
        </p>
      )}

      {available.length > 0 ? (
        <fieldset className="mt-5 min-w-0" aria-describedby={errors.target ? `${id}-target-error` : undefined}>
          <legend className="text-sm font-medium">New status</legend>
          {errors.target && <FieldError id={`${id}-target-error`}>{errors.target.message}</FieldError>}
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
                    {targetHint(ticket.status, option.target)}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <p data-no-actions="" className="mt-5 rounded-lg border border-dashed px-3 py-3 text-sm text-pretty">
          <span className="font-medium">No status change is possible{isFinalTicket(ticket) ? "." : " right now."}</span>{" "}
          {isFinalTicket(ticket) ? "Closed tickets are final." : "The reasons are listed below."}
        </p>
      )}

      {blocked.length > 0 && (
        <div className="mt-4">
          <p id={`${id}-blocked`} className="text-xs font-medium text-muted-foreground">
            Not available now
          </p>
          <ul aria-labelledby={`${id}-blocked`} className="mt-1.5 space-y-1.5 text-sm">
            {blocked.map((option) => (
              <li key={option.target} data-blocked-action={option.target} className="text-pretty text-muted-foreground">
                <span className="font-medium text-foreground">{option.label}:</span> {option.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {available.length > 0 && (
        <NoteField
          label={resolving ? "Resolution note" : reopening ? "Reason for reopening" : "Note (optional)"}
          hint={
            resolving
              ? `Required. What was done for the customer, for example a replacement was delivered. Up to ${MAX_TICKET_NOTE_LENGTH} characters.`
              : reopening
                ? `Required. For example, the customer reported the problem again. Up to ${MAX_TICKET_NOTE_LENGTH} characters.`
                : `For example, what you told the customer. Up to ${MAX_TICKET_NOTE_LENGTH} characters.`
          }
          required={prompt !== null}
          value={draft.note}
          error={errors.note?.message}
          onChange={(note) => onChange({ note })}
          inputRef={refs?.note}
          maxLength={MAX_TICKET_NOTE_LENGTH}
          normalize={normalizeTicketNote}
        />
      )}

      <FormButtons canSubmit={available.length > 0} submitLabel="Review update" onCancel={onCancel} />
    </form>
  );
}

/** How an update moves the ticket figures, in plain words. */
export function describeTicketEffects(before: Ticket, after: Ticket): string[] {
  const effects: string[] = [];
  const wasOpen = isOpenTicket(before);
  const isOpen = isOpenTicket(after);
  if (wasOpen && !isOpen) effects.push("No longer counted as unresolved: it moves below the unresolved tickets in the queue.");
  if (!wasOpen && isOpen) effects.push("Counted as unresolved again: it returns to the unresolved part of the queue.");
  if (isHighPriorityOpen(before) && !isHighPriorityOpen(after)) effects.push("Leaves the dashboard's high-priority ticket list.");
  if (!isHighPriorityOpen(before) && isHighPriorityOpen(after)) effects.push("Returns to the dashboard's high-priority ticket list.");
  if (wasOpen && before.assigneeId === null && after.assigneeId !== null) effects.push("No longer counted as unassigned.");
  if (before.resolvedAt !== null && after.resolvedAt === null) effects.push("Its resolution time is cleared.");
  if (before.status === "resolved" && after.status === "closed") effects.push("Its resolution time is kept.");
  return effects.length > 0 ? effects : ["Unresolved, priority and unassigned figures are unchanged."];
}

/** The honesty statement shown before confirming. */
export function TicketSimulationNote() {
  return (
    <p data-simulation-note="" className="rounded-lg border border-dashed border-input bg-background/60 px-3 py-2.5 text-sm text-pretty text-muted-foreground">
      <span className="font-medium text-foreground">This is a simulated ticket update.</span> It changes the sample figures in
      this browser tab only. No customer is messaged and no team member is notified; escalations, stock and dispatches are not
      changed; and reloading the page or opening a new tab clears it.
    </p>
  );
}

function timeLabel(from: TicketStatus, to: TicketStatus): string {
  if (isReopening(from, to)) return "Reopened at";
  if (to === "resolved") return "Resolved at";
  if (to === "closed") return "Closed at";
  return "Updated at";
}

function noteLabel(from: TicketStatus, to: TicketStatus): string {
  if (to === "resolved") return "Resolution note";
  if (isReopening(from, to)) return "Reason for reopening";
  return "Note";
}

function SampleTime({ at }: { at: ISODateTime }) {
  return (
    <>
      <time dateTime={at}>{formatDateTime(at)}</time> <span className="text-muted-foreground">(the sample data&apos;s current time, not your clock)</span>
    </>
  );
}

function ReviewButtons({ onBack, onConfirm }: { onBack: () => void; onConfirm: () => void }) {
  return (
    <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button variant="outline" size="lg" onClick={onBack}>
        Back to edit
      </Button>
      <Button size="lg" onClick={onConfirm}>
        Confirm simulated update
      </Button>
    </div>
  );
}

/** Step 2 of a status change: what will change. Nothing is recorded until Confirm. */
export function TicketStatusReviewStep({
  preview,
  owner,
  headingRef,
  onBack,
  onConfirm,
}: {
  preview: TicketStatusPreview;
  owner: string;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onConfirm: () => void;
}) {
  const { ticket, result, previousStatus, newStatus, note, effectiveAt } = preview;
  return (
    <div data-step="review" className="mt-4">
      <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
        Review the simulated status change
      </h3>
      <dl className="mt-3 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
        <dt className="text-muted-foreground">Ticket</dt>
        <dd>
          <span className="font-mono font-medium">{ticket.id}</span> · {ticket.subject}
        </dd>
        <dt className="text-muted-foreground">Status</dt>
        <dd data-review-status="" className="flex flex-wrap items-center gap-1">
          <TicketStatusBadge status={previousStatus} />
          <Arrow />
          <TicketStatusBadge status={newStatus} />
        </dd>
        <dt className="text-muted-foreground">{timeLabel(previousStatus, newStatus)}</dt>
        <dd data-review-time="">
          <SampleTime at={effectiveAt} />
        </dd>
        <dt className="text-muted-foreground">{noteLabel(previousStatus, newStatus)}</dt>
        <dd data-review-note="" className="break-words">
          {note ?? <span className="text-muted-foreground">None</span>}
        </dd>
        <dt className="text-muted-foreground">Effect</dt>
        <dd data-review-effects="">
          <ul className="space-y-0.5">
            {describeTicketEffects(ticket, result).map((effect) => (
              <li key={effect}>{effect}</li>
            ))}
          </ul>
        </dd>
        <dt className="text-muted-foreground">Owner</dt>
        <dd data-review-owner="">Unchanged: {owner}</dd>
        <dt className="text-muted-foreground">Escalations</dt>
        <dd data-review-escalations="" className="text-pretty">
          Unchanged. Ticket updates never change an escalation; a supervisor decides those.
        </dd>
      </dl>
      <div className="mt-4">
        <TicketSimulationNote />
      </div>
      <ReviewButtons onBack={onBack} onConfirm={onConfirm} />
    </div>
  );
}

/* ─── Assignment ─────────────────────────────────────────────────────────────────────────────── */

export type TicketAssignDraftState = { assigneeId: MemberId | null; note: string };
type AssignStep = { kind: "choose" } | { kind: "review"; preview: TicketAssignmentPreview } | { kind: "done"; update: TicketUpdate };
const ASSIGN_FIELDS = ["assignee", "note"] as const;

function AssignFlow({ ticketId, tickets, members, escalations: samples, asOf, onClose }: FlowProps) {
  const { recordAssignment } = useTicketUpdates();
  const current = useAdjustedTickets(tickets);
  const escalations = useAdjustedEscalations(samples);
  const ticket = current.find((t) => t.id === ticketId) ?? null;
  const context = { members, escalations, effectiveAt: asOf };

  const [draft, setDraft] = useState<TicketAssignDraftState>({ assigneeId: null, note: "" });
  const [errors, setErrors] = useState<TicketAssignmentErrors>({});
  const [step, setStep] = useState<AssignStep>({ kind: "choose" });
  const assigneeRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const { headingRef, focusNext } = useFlowFocus(step.kind, { assignee: assigneeRef, note: noteRef });
  // Fixed when the dialog opens: recording an assignment gives the ticket an owner, which must not retitle the dialog.
  const [title] = useState(() => (ticket?.assigneeId === null ? "Assign ticket owner" : "Reassign ticket owner"));

  if (!ticket) return <MissingTicket title={title} onClose={onClose} />;

  const showErrors = (next: TicketAssignmentErrors) => {
    focusNext(ASSIGN_FIELDS.find((field) => next[field]) ?? null);
    setErrors(next);
  };
  const review = () => {
    const result = validateTicketAssignment(current, { ticketId, ...draft }, context);
    if (!result.ok) return showErrors(result.errors);
    setErrors({});
    setStep({ kind: "review", preview: result.preview });
  };
  const confirm = () => {
    const result = recordAssignment(tickets, { ticketId, ...draft }, { members, escalations: samples, effectiveAt: asOf });
    if (result.ok) return setStep({ kind: "done", update: result.update });
    setStep({ kind: "choose" });
    showErrors(result.errors);
  };

  return (
    <>
      <DialogHeading title={title} ticket={ticket} />
      {step.kind === "choose" && (
        <TicketAssignChooseStep
          ticket={ticket}
          owner={memberName(members, ticket.assigneeId)}
          escalations={awaitingEscalations(ticket.id, escalations)}
          candidates={ticketOwnerCandidates(ticket, members, current)}
          draft={draft}
          errors={errors}
          onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
          onSubmit={review}
          onCancel={onClose}
          refs={{ assignee: assigneeRef, note: noteRef }}
        />
      )}
      {step.kind === "review" && (
        <TicketAssignReviewStep
          preview={step.preview}
          members={members}
          headingRef={headingRef}
          onBack={() => {
            focusNext("assignee");
            setStep({ kind: "choose" });
          }}
          onConfirm={confirm}
        />
      )}
      {step.kind === "done" && <TicketUpdateDoneStep update={step.update} members={members} headingRef={headingRef} onDone={onClose} />}
    </>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Step 1 of an assignment: who takes the ticket. Presentational. */
export function TicketAssignChooseStep({
  ticket,
  owner,
  escalations,
  candidates,
  draft,
  errors,
  onChange,
  onSubmit,
  onCancel,
  refs,
}: {
  ticket: Ticket;
  owner: string;
  escalations: readonly TicketEscalation[];
  candidates: readonly TicketOwnerCandidate[];
  draft: TicketAssignDraftState;
  errors: TicketAssignmentErrors;
  onChange: (patch: Partial<TicketAssignDraftState>) => void;
  onSubmit: () => void;
  onCancel: () => void;
  refs?: { assignee: RefObject<HTMLInputElement | null>; note: RefObject<HTMLTextAreaElement | null> };
}) {
  const id = useId();
  const reassignable = canReassign(ticket);
  const choices = candidates.filter((c) => !c.current);
  const currentOwner = candidates.find((c) => c.current);
  const language = LANGUAGE_LABELS[ticket.language];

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
      <CurrentTicket ticket={ticket} owner={owner} escalations={escalations} />

      {errors.ticket && (
        <p role="alert" className="mt-4 text-sm font-medium text-destructive">
          {errors.ticket.message}
        </p>
      )}

      {!reassignable ? (
        <p data-no-actions="" className="mt-5 rounded-lg border border-dashed px-3 py-3 text-sm text-pretty">
          <span className="font-medium">The owner cannot change.</span>{" "}
          {ticket.status === "resolved" ? "Resolved tickets cannot be reassigned. Reopen it first." : "Closed tickets are final and cannot be reassigned."}
        </p>
      ) : (
        <>
          <fieldset className="mt-5 min-w-0" aria-describedby={describedBy(`${id}-rule`, errors.assignee && `${id}-assignee-error`)}>
            <legend className="text-sm font-medium">New owner</legend>
            <p id={`${id}-rule`} className="mt-0.5 text-xs text-pretty text-muted-foreground">
              Customer support, the owner and the operations manager can own tickets. A ticket is never left without an owner,
              and nobody is notified. The customer wrote in {language}.
            </p>
            {errors.assignee && <FieldError id={`${id}-assignee-error`}>{errors.assignee.message}</FieldError>}
            <div className="mt-2 grid grid-cols-1 gap-2">
              {choices.map((candidate, index) => {
                const m = candidate.member;
                return (
                  <label
                    key={m.id}
                    className={cn(
                      "flex cursor-pointer items-start gap-2.5 rounded-lg border bg-card p-3 transition-colors duration-150 hover:bg-muted/50",
                      "has-checked:border-primary has-checked:bg-accent has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
                      errors.assignee && "border-destructive",
                    )}
                  >
                    <input
                      ref={index === 0 ? refs?.assignee : undefined}
                      type="radio"
                      name={`${id}-assignee`}
                      value={m.id}
                      checked={draft.assigneeId === m.id}
                      onChange={() => onChange({ assigneeId: m.id })}
                      aria-describedby={`${id}-assignee-${m.id}-hint`}
                      data-assignee={m.id}
                      className="mt-0.5 size-4 shrink-0 accent-primary outline-none"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">
                        {m.name} <span className="font-normal text-muted-foreground">· {TEAM_ROLE_LABELS[m.role]}</span>
                      </span>
                      <span id={`${id}-assignee-${m.id}-hint`} className="mt-0.5 block text-xs text-muted-foreground">
                        {plural(candidate.unresolvedOwned, "unresolved ticket", "unresolved tickets")} ·{" "}
                        {candidate.speaksCustomerLanguage ? `Speaks ${language}` : `Does not speak ${language}`}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          {currentOwner && (
            <p data-current-owner="" className="mt-2 text-xs text-muted-foreground">
              Current owner: {currentOwner.member.name} ({plural(currentOwner.unresolvedOwned, "unresolved ticket", "unresolved tickets")}).
            </p>
          )}
          <NoteField
            label="Note (optional)"
            hint={`For example, why they are taking it over. Up to ${MAX_TICKET_NOTE_LENGTH} characters.`}
            required={false}
            value={draft.note}
            error={errors.note?.message}
            onChange={(note) => onChange({ note })}
            inputRef={refs?.note}
            maxLength={MAX_TICKET_NOTE_LENGTH}
            normalize={normalizeTicketNote}
          />
        </>
      )}

      <FormButtons canSubmit={reassignable} submitLabel="Review assignment" onCancel={onCancel} />
    </form>
  );
}

/** Step 2 of an assignment: what will change. Nothing is recorded until Confirm. */
export function TicketAssignReviewStep({
  preview,
  members,
  headingRef,
  onBack,
  onConfirm,
}: {
  preview: TicketAssignmentPreview;
  members: readonly Pick<TicketMember, "id" | "name">[];
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onConfirm: () => void;
}) {
  const { ticket, result, previousAssigneeId, newAssigneeId, note, effectiveAt } = preview;
  return (
    <div data-step="review" className="mt-4">
      <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
        Review the simulated assignment
      </h3>
      <dl className="mt-3 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
        <dt className="text-muted-foreground">Ticket</dt>
        <dd>
          <span className="font-mono font-medium">{ticket.id}</span> · {ticket.subject}
        </dd>
        <dt className="text-muted-foreground">Owner</dt>
        <dd data-review-owner="">
          {memberName(members, previousAssigneeId)}
          <Arrow />
          <span className="font-semibold">{memberName(members, newAssigneeId)}</span>
        </dd>
        <dt className="text-muted-foreground">Updated at</dt>
        <dd data-review-time="">
          <SampleTime at={effectiveAt} />
        </dd>
        <dt className="text-muted-foreground">Note</dt>
        <dd data-review-note="" className="break-words">
          {note ?? <span className="text-muted-foreground">None</span>}
        </dd>
        <dt className="text-muted-foreground">Effect</dt>
        <dd data-review-effects="">
          <ul className="space-y-0.5">
            {describeTicketEffects(ticket, result).map((effect) => (
              <li key={effect}>{effect}</li>
            ))}
          </ul>
        </dd>
        <dt className="text-muted-foreground">Status</dt>
        <dd data-review-status="" className="flex flex-wrap items-center gap-1.5">
          Unchanged: <TicketStatusBadge status={ticket.status} />
        </dd>
      </dl>
      <div className="mt-4">
        <TicketSimulationNote />
      </div>
      <ReviewButtons onBack={onBack} onConfirm={onConfirm} />
    </div>
  );
}

/* ─── Recorded ───────────────────────────────────────────────────────────────────────────────── */

/** Step 3 of either flow: confirmation of what was recorded, in this tab only. */
export function TicketUpdateDoneStep({
  update,
  members,
  headingRef,
  onDone,
}: {
  update: TicketUpdate;
  members: readonly Pick<TicketMember, "id" | "name">[];
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onDone: () => void;
}) {
  return (
    <div data-step="done" className="mt-4">
      <div role="status" className="rounded-lg border bg-background/60 p-4">
        <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
          {update.kind === "status" ? "Simulated status change recorded" : "Simulated assignment recorded"}
        </h3>
        <p className="mt-2 text-sm text-pretty">
          <span className="font-mono">{update.ticketId}</span>{" "}
          {update.kind === "status" ? (
            <>
              now shows <span className="font-semibold">{TICKET_STATUS_LABELS[update.newStatus]}</span>
            </>
          ) : update.kind === "assignment" ? (
            <>
              is now owned by <span className="font-semibold">{memberName(members, update.newAssigneeId)}</span>
            </>
          ) : (
            <>has a new internal note</>
          )}{" "}
          in this tab. It is entry #{update.sequence} in this tab&apos;s simulated session activity.
        </p>
        <p className="mt-2 text-sm text-pretty text-muted-foreground">
          No customer was messaged and no team member was notified. Escalations, stock and dispatches are unchanged. Reloading
          the page or opening a new tab clears it.
        </p>
      </div>
      <div className="mt-5 flex justify-end">
        <Button size="lg" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
