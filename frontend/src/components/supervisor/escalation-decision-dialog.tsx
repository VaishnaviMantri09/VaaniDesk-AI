"use client";

import { type RefObject, useId, useRef, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { CircleCheck, X } from "lucide-react";

import { Arrow, FieldError, firstVisible, NoteField, useFlowFocus } from "@/components/shared/dialog-form";
import { DIALOG_BACKDROP, DIALOG_POPUP } from "@/components/shared/dialog-surface";
import { IconButton } from "@/components/shared/icon-button";
import { SimulatedTag } from "@/components/shared/simulated-tag";
import { useAdjustedEscalations, useAdjustedTickets, useEscalationDecisions } from "@/components/simulation/simulation-session";
import { EscalationStatusBadge } from "@/components/supervisor/escalation-badges";
import { PriorityBadge } from "@/components/tickets/ticket-badges";
import { Button } from "@/components/ui/button";
import { type EscalationId, type ISODateTime, isHighPriority } from "@/lib/domain/common";
import { ESCALATION_SOURCE_LABELS } from "@/lib/domain/escalation-list";
import {
  type Escalation,
  type EscalationAuthority,
  escalationAuthority,
  type EscalationDecision,
  type EscalationDecisionEntry,
  type EscalationDecisionErrors,
  type EscalationDecisionOption,
  escalationDecisionOptions,
  type EscalationDecisionPreview,
  ESCALATION_STATUS_LABELS,
  type EscalationStatus,
  isFinalEscalation,
  isUnresolvedEscalation,
  MAX_ESCALATION_NOTE_LENGTH,
  normalizeEscalationNote,
  requiredDecisionNotePrompt,
  type SupervisorMember,
  supervisorName,
  validateEscalationDecision,
} from "@/lib/domain/supervisor";
import { awaitingEscalations, isOpenTicket, type Ticket, TICKET_STATUS_LABELS } from "@/lib/domain/tickets";
import { TEAM_ROLE_LABELS } from "@/lib/domain/workspace";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

export type EscalationDialogPayload = { escalationId: EscalationId };
export type EscalationDialogHandle = Dialog.Handle<EscalationDialogPayload>;

/** One handle per page: every Decide button on the page opens the same dialog. */
export function useEscalationDialogHandle(): EscalationDialogHandle {
  return useState(() => Dialog.createHandle<EscalationDialogPayload>())[0];
}

/**
 * Opens the decision dialog for one escalation. Focus returns here when the dialog closes. Callers
 * hide it when no decision is possible (a final escalation, or a member who may not decide it).
 */
export function EscalationDecideTrigger({
  handle,
  escalation,
  compact = false,
  primary = false,
  className,
}: {
  handle: EscalationDialogHandle;
  escalation: Pick<Escalation, "id">;
  /** Short label for list rows; the accessible name still names the escalation. */
  compact?: boolean;
  /** The page's main action (solid button). */
  primary?: boolean;
  className?: string;
}) {
  return (
    <Dialog.Trigger
      handle={handle}
      payload={{ escalationId: escalation.id }}
      data-escalation-action="decide"
      data-escalation-id={escalation.id}
      render={<Button variant={primary ? "default" : "outline"} size={compact ? "sm" : "default"} className={className} />}
    >
      {compact ? "Decide" : "Decide escalation"}
      <span className="sr-only"> {escalation.id}</span>
    </Dialog.Trigger>
  );
}

/** "Priya Sharma (Owner)", or a labelled placeholder when the record is unavailable. */
export function memberWithRole(members: readonly SupervisorMember[], id: string): string {
  const member = members.find((m) => m.id === id);
  return member ? `${member.name} (${TEAM_ROLE_LABELS[member.role]})` : `Unknown team member (${id})`;
}

/** Who a decision is recorded as: "Priya Sharma (Owner), on behalf of Rahul Deshmukh". */
export function decidedByLabel(members: readonly SupervisorMember[], decidedBy: string, onBehalfOf: EscalationDecisionEntry["onBehalfOf"]): string {
  const who = memberWithRole(members, decidedBy);
  return onBehalfOf === null ? who : `${who}, on behalf of ${supervisorName(members, onBehalfOf)}`;
}

/**
 * The simulated escalation decision dialog: choose → review → recorded. `escalations` are sample
 * records (at least the ones the page offers, plus any raised from the same tickets); the dialog
 * applies the session ledger itself, so it always validates against the escalation as it stands now,
 * and every decision is stamped with `asOf`, the sample snapshot time. `tickets` are the sample
 * tickets the escalations come from, read only to say whether a ticket becomes resolvable.
 */
export function EscalationDecisionDialog({
  handle,
  escalations,
  tickets,
  members,
  actorId,
  asOf,
  fallbackFocus,
}: {
  handle: EscalationDialogHandle;
  escalations: readonly Escalation[];
  tickets: readonly Ticket[];
  /** The team: who may decide, and names. */
  members: readonly SupervisorMember[];
  /** The signed-in sample member, who decides. */
  actorId: string;
  asOf: ISODateTime;
  /** Where focus goes on close if neither the escalation's Decide button nor its link is visible. */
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
            data-escalation-dialog=""
            // Start on the first choice rather than the Close button.
            initialFocus={() => popupRef.current?.querySelector<HTMLElement>('input[type="radio"]') ?? true}
            // Back to the button that opened it (the visible one: the table and the cards each have
            // one). Once the escalation is decided there is no button any more, so its link, then the
            // page's fallback (the Status heading on the escalation page).
            finalFocus={() =>
              (payload &&
                (firstVisible(`[data-escalation-action][data-escalation-id="${payload.escalationId}"]`) ??
                  firstVisible(`[data-escalation-link="${payload.escalationId}"]`))) ??
              fallbackFocus?.current ??
              true
            }
          >
            {payload !== undefined && (
              <DecisionFlow
                key={payload.escalationId}
                escalationId={payload.escalationId}
                escalations={escalations}
                tickets={tickets}
                members={members}
                actorId={actorId}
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

export type EscalationDraftState = { target: EscalationStatus | null; note: string };
type Step = { kind: "choose" } | { kind: "review"; preview: EscalationDecisionPreview } | { kind: "done"; decision: EscalationDecisionEntry };
const FOCUSABLE_FIELDS = ["target", "note"] as const;

function DecisionFlow({
  escalationId,
  escalations: samples,
  tickets,
  members,
  actorId,
  asOf,
  onClose,
}: {
  escalationId: EscalationId;
  escalations: readonly Escalation[];
  tickets: readonly Ticket[];
  members: readonly SupervisorMember[];
  actorId: string;
  asOf: ISODateTime;
  onClose: () => void;
}) {
  const { record } = useEscalationDecisions();
  const escalations = useAdjustedEscalations(samples);
  const liveTickets = useAdjustedTickets(tickets);
  const escalation = escalations.find((e) => e.id === escalationId) ?? null;
  const context = { members, actorId, effectiveAt: asOf };

  const [draft, setDraft] = useState<EscalationDraftState>({ target: null, note: "" });
  const [errors, setErrors] = useState<EscalationDecisionErrors>({});
  const [step, setStep] = useState<Step>({ kind: "choose" });
  const targetRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const { headingRef, focusNext } = useFlowFocus(step.kind, { target: targetRef, note: noteRef });

  if (!escalation) return <MissingEscalation onClose={onClose} />;

  const showErrors = (next: EscalationDecisionErrors) => {
    focusNext(FOCUSABLE_FIELDS.find((field) => next[field]) ?? null);
    setErrors(next);
  };
  const review = () => {
    const result = validateEscalationDecision(escalations, { escalationId, ...draft }, context);
    if (!result.ok) return showErrors(result.errors);
    setErrors({});
    setStep({ kind: "review", preview: result.preview });
  };
  const confirm = () => {
    // Re-validated against the latest decision ledger at the moment of recording.
    const result = record(samples, { escalationId, ...draft }, context);
    if (result.ok) return setStep({ kind: "done", decision: result.decision });
    setStep({ kind: "choose" });
    showErrors(result.errors);
  };

  return (
    <>
      <DialogHeading escalation={escalation} />
      {step.kind === "choose" && (
        <EscalationChooseStep
          escalation={escalation}
          members={members}
          authority={escalationAuthority(escalation, actorId, members)}
          options={escalationDecisionOptions(escalation)}
          draft={draft}
          errors={errors}
          onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
          onSubmit={review}
          onCancel={onClose}
          refs={{ target: targetRef, note: noteRef }}
        />
      )}
      {step.kind === "review" && (
        <EscalationReviewStep
          preview={step.preview}
          members={members}
          escalations={escalations}
          tickets={liveTickets}
          headingRef={headingRef}
          onBack={() => {
            focusNext("target");
            setStep({ kind: "choose" });
          }}
          onConfirm={confirm}
        />
      )}
      {step.kind === "done" && <EscalationDoneStep decision={step.decision} members={members} headingRef={headingRef} onDone={onClose} />}
    </>
  );
}

function MissingEscalation({ onClose }: { onClose: () => void }) {
  return (
    <>
      <DialogHeading />
      <p role="alert" className="mt-4 text-sm">
        This escalation is not in the sample data, so it cannot be decided.
      </p>
      <div className="mt-6 flex justify-end">
        <Button onClick={onClose}>Close</Button>
      </div>
    </>
  );
}

/** Title, escalation and reason: the context every step shares. */
function DialogHeading({ escalation }: { escalation?: Escalation }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Dialog.Title className="font-heading text-lg font-semibold tracking-tight">Decide escalation</Dialog.Title>
          <SimulatedTag />
        </div>
        {escalation && (
          <Dialog.Description className="mt-0.5 text-sm text-pretty text-muted-foreground">
            <span className="font-mono">{escalation.id}</span> · {escalation.reason}
          </Dialog.Description>
        )}
      </div>
      <Dialog.Close render={<IconButton label="Close" icon={X} className="-mt-1 -mr-1 shrink-0" />} />
    </div>
  );
}

const DECISION_HINTS: Record<EscalationDecision, string> = {
  acknowledged: "You have seen it and are looking into it. It still awaits a decision, so it keeps blocking its ticket. A note is optional.",
  resolved: "Decided and handled, for example an approval given. A resolution note is required.",
  dismissed: "No action is needed. A reason is required.",
};

/** The escalation as it stands now: status, priority, assigned supervisor and source. */
function CurrentEscalation({ escalation, members }: { escalation: Escalation; members: readonly SupervisorMember[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-lg border bg-background/60 px-3 py-2.5 text-sm min-[420px]:grid-cols-2">
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">Current status</dt>
        <dd className="mt-0.5">
          <EscalationStatusBadge status={escalation.status} />
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">Priority</dt>
        <dd className="mt-0.5">
          <PriorityBadge priority={escalation.priority} />
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">Assigned supervisor</dt>
        <dd>{memberWithRole(members, escalation.supervisorId)}</dd>
      </div>
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">Raised from</dt>
        <dd>
          {ESCALATION_SOURCE_LABELS[escalation.source.kind]} <span className="font-mono">{escalation.source.id}</span>
        </dd>
      </div>
    </dl>
  );
}

/** Who is deciding, and on whose behalf: stated before any choice is made. */
export function ActingAs({ authority, members, escalation }: { authority: EscalationAuthority; members: readonly SupervisorMember[]; escalation: Escalation }) {
  if (!authority.ok) {
    return (
      <p role="alert" data-acting="not-permitted" className="mt-4 rounded-lg border border-dashed px-3 py-2.5 text-sm text-pretty">
        <span className="font-medium">You cannot decide this escalation.</span> {authority.message}
      </p>
    );
  }
  return (
    <p data-acting={authority.onBehalfOf === null ? "assigned" : "on-behalf"} className="mt-4 rounded-lg border bg-background/60 px-3 py-2.5 text-sm text-pretty">
      {authority.onBehalfOf === null ? (
        <>
          You are deciding as <span className="font-medium">{memberWithRole(members, authority.decidedBy)}</span>, the assigned supervisor.
        </>
      ) : (
        <>
          You are deciding as <span className="font-medium">{memberWithRole(members, authority.decidedBy)}</span>,{" "}
          <span className="font-medium">on behalf of {supervisorName(members, escalation.supervisorId)}</span>, the assigned supervisor. The
          decision is recorded as made on their behalf.
        </>
      )}
    </p>
  );
}

function FormButtons({ canSubmit, onCancel }: { canSubmit: boolean; onCancel: () => void }) {
  return (
    <>
      <p className="mt-3 text-xs text-muted-foreground">
        Simulated: you will review the decision before anything is recorded, and it applies only in this browser tab.
      </p>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" size="lg" onClick={onCancel}>
          {canSubmit ? "Cancel" : "Close"}
        </Button>
        {canSubmit && (
          <Button type="submit" size="lg">
            Review decision
          </Button>
        )}
      </div>
    </>
  );
}

/** Step 1: who is deciding, the decision and its note. Presentational. */
export function EscalationChooseStep({
  escalation,
  members,
  authority,
  options,
  draft,
  errors,
  onChange,
  onSubmit,
  onCancel,
  refs,
}: {
  escalation: Escalation;
  members: readonly SupervisorMember[];
  authority: EscalationAuthority;
  options: readonly EscalationDecisionOption[];
  draft: EscalationDraftState;
  errors: EscalationDecisionErrors;
  onChange: (patch: Partial<EscalationDraftState>) => void;
  onSubmit: () => void;
  onCancel: () => void;
  refs?: { target: RefObject<HTMLInputElement | null>; note: RefObject<HTMLTextAreaElement | null> };
}) {
  const id = useId();
  const available = authority.ok ? options.filter((o) => o.available) : [];
  const blocked = options.filter((o): o is Extract<EscalationDecisionOption, { available: false }> => !o.available);
  const prompt = requiredDecisionNotePrompt(draft.target);
  const final = isFinalEscalation(escalation);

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
      <CurrentEscalation escalation={escalation} members={members} />
      <ActingAs authority={authority} members={members} escalation={escalation} />

      {errors.escalation && (
        <p role="alert" className="mt-4 text-sm font-medium text-destructive">
          {errors.escalation.message}
        </p>
      )}
      {errors.actor && authority.ok && (
        <p role="alert" className="mt-4 text-sm font-medium text-destructive">
          {errors.actor.message}
        </p>
      )}

      {available.length > 0 ? (
        <fieldset className="mt-5 min-w-0" aria-describedby={errors.target ? `${id}-target-error` : undefined}>
          <legend className="text-sm font-medium">Decision</legend>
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
                    {DECISION_HINTS[option.target]}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        authority.ok && (
          <p data-no-actions="" className="mt-5 rounded-lg border border-dashed px-3 py-3 text-sm text-pretty">
            <span className="font-medium">No decision is possible.</span>{" "}
            {final ? `${ESCALATION_STATUS_LABELS[escalation.status]} escalations are final.` : "The reasons are listed below."}
          </p>
        )
      )}

      {authority.ok && blocked.length > 0 && (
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
          label={draft.target === "resolved" ? "Resolution note" : draft.target === "dismissed" ? "Reason for dismissing" : "Note (optional)"}
          hint={
            draft.target === "resolved"
              ? `Required. What was decided, for example the return is approved as a one-time exception. Up to ${MAX_ESCALATION_NOTE_LENGTH} characters.`
              : draft.target === "dismissed"
                ? `Required. Why no action is needed. Up to ${MAX_ESCALATION_NOTE_LENGTH} characters.`
                : `For example, what you are checking first. Up to ${MAX_ESCALATION_NOTE_LENGTH} characters.`
          }
          required={prompt !== null}
          value={draft.note}
          error={errors.note?.message}
          onChange={(note) => onChange({ note })}
          inputRef={refs?.note}
          maxLength={MAX_ESCALATION_NOTE_LENGTH}
          normalize={normalizeEscalationNote}
        />
      )}

      <FormButtons canSubmit={available.length > 0} onCancel={onCancel} />
    </form>
  );
}

/** How a decision moves the escalation figures, in plain words. */
export function describeEscalationEffects(before: Escalation, after: Escalation): string[] {
  const effects: string[] = [];
  const wasOpen = isUnresolvedEscalation(before);
  const isOpen = isUnresolvedEscalation(after);
  if (wasOpen && !isOpen) {
    effects.push("No longer counted as a pending escalation: it leaves the dashboard's Needs attention list and moves to the decided part of the queue.");
    if (isHighPriority(before.priority)) effects.push("The dashboard's high-or-urgent escalation figure drops by one.");
  }
  if (wasOpen && isOpen) effects.push("Still counted as a pending escalation (awaiting a decision): it stays on the dashboard's Needs attention list.");
  return effects.length > 0 ? effects : ["Escalation figures are unchanged."];
}

const listIds = (ids: readonly string[]) => (ids.length <= 1 ? ids.join("") : `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}`);

/**
 * What the decision means for the record the escalation was raised from. A decision never changes
 * that record: at most, a ticket can then be resolved by its owner. `escalations` and `tickets` are
 * as they stand in this tab.
 */
export function describeSourceEffect(preview: EscalationDecisionPreview, escalations: readonly Escalation[], tickets: readonly Ticket[]): string {
  const { escalation, result } = preview;
  const { source } = escalation;
  if (source.kind === "dispatch") return `${source.id} is not changed. Escalation decisions never change a dispatch, stock or a ticket.`;
  if (source.kind === "assistant-session") return `The recorded conversation ${source.id} is not changed.`;
  const ticket = tickets.find((t) => t.id === source.id);
  if (isUnresolvedEscalation(result)) {
    return `${source.id} stays blocked: an acknowledged escalation still awaits a decision, so the ticket cannot be resolved yet. The ticket itself is not changed.`;
  }
  const waiting = awaitingEscalations(
    source.id,
    escalations.map((e) => (e.id === result.id ? result : e)),
  );
  if (waiting.length > 0) {
    return `${source.id} stays blocked by ${listIds(waiting.map((e) => e.id))}, still awaiting a decision. The ticket itself is not changed.`;
  }
  if (ticket && isOpenTicket(ticket)) {
    return `${source.id} can then be resolved by its owner. The ticket itself is not changed: it stays ${TICKET_STATUS_LABELS[ticket.status].toLowerCase()}.`;
  }
  return ticket ? `${source.id} is ${TICKET_STATUS_LABELS[ticket.status].toLowerCase()} and is not changed.` : `${source.id} is not changed.`;
}

/** The honesty statement shown before confirming. */
export function EscalationSimulationNote() {
  return (
    <p data-simulation-note="" className="rounded-lg border border-dashed border-input bg-background/60 px-3 py-2.5 text-sm text-pretty text-muted-foreground">
      <span className="font-medium text-foreground">This is a simulated escalation decision.</span> It changes the sample figures in
      this browser tab only. No supervisor, team member or customer is notified; tickets, dispatches, stock and conversations are not
      changed; and reloading the page or opening a new tab clears it.
    </p>
  );
}

const TIME_LABELS: Record<EscalationStatus, string> = {
  pending: "Updated at",
  acknowledged: "Acknowledged at",
  resolved: "Resolved at",
  dismissed: "Dismissed at",
};

export function decisionNoteLabel(status: EscalationStatus): string {
  if (status === "resolved") return "Resolution note";
  if (status === "dismissed") return "Reason for dismissing";
  return "Note";
}

/** Step 2: what will change. Nothing is recorded until Confirm. */
export function EscalationReviewStep({
  preview,
  members,
  escalations,
  tickets,
  headingRef,
  onBack,
  onConfirm,
}: {
  preview: EscalationDecisionPreview;
  members: readonly SupervisorMember[];
  /** Escalations as they stand in this tab (for other escalations on the same ticket). */
  escalations: readonly Escalation[];
  /** Tickets as they stand in this tab (for whether the ticket becomes resolvable). */
  tickets: readonly Ticket[];
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onConfirm: () => void;
}) {
  const { escalation, result, previousStatus, newStatus, decidedBy, onBehalfOf, note, effectiveAt } = preview;
  return (
    <div data-step="review" className="mt-4">
      <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
        Review the simulated decision
      </h3>
      <dl className="mt-3 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
        <dt className="text-muted-foreground">Escalation</dt>
        <dd>
          <span className="font-mono font-medium">{escalation.id}</span> · {escalation.reason}
        </dd>
        <dt className="text-muted-foreground">Status</dt>
        <dd data-review-status="" className="flex flex-wrap items-center gap-1">
          <EscalationStatusBadge status={previousStatus} />
          <Arrow />
          <EscalationStatusBadge status={newStatus} />
        </dd>
        <dt className="text-muted-foreground">Decided by</dt>
        <dd data-review-decider="" className="text-pretty">
          {decidedByLabel(members, decidedBy, onBehalfOf)}
          {onBehalfOf !== null && <span className="text-muted-foreground"> (the assigned supervisor)</span>}
        </dd>
        <dt className="text-muted-foreground">{TIME_LABELS[newStatus]}</dt>
        <dd data-review-time="">
          <time dateTime={effectiveAt}>{formatDateTime(effectiveAt)}</time>{" "}
          <span className="text-muted-foreground">(the sample data&apos;s current time, not your clock)</span>
        </dd>
        <dt className="text-muted-foreground">{decisionNoteLabel(newStatus)}</dt>
        <dd data-review-note="" className="break-words">
          {note ?? <span className="text-muted-foreground">None</span>}
        </dd>
        <dt className="text-muted-foreground">Effect</dt>
        <dd data-review-effects="">
          <ul className="space-y-0.5">
            {describeEscalationEffects(escalation, result).map((effect) => (
              <li key={effect}>{effect}</li>
            ))}
          </ul>
        </dd>
        <dt className="text-muted-foreground">{ESCALATION_SOURCE_LABELS[escalation.source.kind]}</dt>
        <dd data-review-source="" className="text-pretty">
          {describeSourceEffect(preview, escalations, tickets)}
        </dd>
      </dl>
      <div className="mt-4">
        <EscalationSimulationNote />
      </div>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" size="lg" onClick={onBack}>
          Back to edit
        </Button>
        <Button size="lg" onClick={onConfirm}>
          Confirm simulated decision
        </Button>
      </div>
    </div>
  );
}

/** Step 3: confirmation of what was recorded, in this tab only. */
export function EscalationDoneStep({
  decision,
  members,
  headingRef,
  onDone,
}: {
  decision: EscalationDecisionEntry;
  members: readonly SupervisorMember[];
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onDone: () => void;
}) {
  return (
    <div data-step="done" className="mt-4">
      <div role="status" className="rounded-lg border bg-background/60 p-4">
        <div className="flex items-center gap-2">
          <CircleCheck aria-hidden="true" className="size-5 shrink-0 text-success" />
          <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
            Simulated decision recorded
          </h3>
        </div>
        <p className="mt-2 text-sm text-pretty">
          <span className="font-mono">{decision.escalationId}</span> now shows{" "}
          <span className="font-semibold">{ESCALATION_STATUS_LABELS[decision.newStatus]}</span> in this tab, decided by{" "}
          {decidedByLabel(members, decision.decidedBy, decision.onBehalfOf)}. It is entry #{decision.sequence} in this tab&apos;s simulated
          session activity.
        </p>
        <p className="mt-2 text-sm text-pretty text-muted-foreground">
          No supervisor, team member or customer was notified. Tickets, dispatches, stock and conversations are unchanged. Reloading the
          page or opening a new tab clears it.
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
