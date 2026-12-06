"use client";

import { useId, useRef, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { CircleCheck, X } from "lucide-react";

import { FieldError, NoteField } from "@/components/shared/dialog-form";
import { DIALOG_BACKDROP, DIALOG_POPUP } from "@/components/shared/dialog-surface";
import { IconButton } from "@/components/shared/icon-button";
import { useAdjustedEscalations, useEscalationDecisions } from "@/components/simulation/simulation-session";
import { ActingAs, memberWithRole } from "@/components/supervisor/escalation-decision-dialog";
import { PriorityBadge } from "@/components/tickets/ticket-badges";
import { Button } from "@/components/ui/button";
import { type EscalationId, type ISODateTime, PRIORITIES, type Priority, PRIORITY_LABELS } from "@/lib/domain/common";
import {
  type Escalation,
  escalationAuthority,
  MAX_ESCALATION_NOTE_LENGTH,
  normalizeEscalationNote,
  type SupervisorMember,
  supervisorName,
} from "@/lib/domain/supervisor";
import { canSupervise } from "@/lib/domain/workspace";
import { cn } from "@/lib/utils";

export type EscalationSessionActionKind = "reassign" | "priority" | "note";
export type EscalationSessionActionPayload = { escalationId: EscalationId; action: EscalationSessionActionKind };
export type EscalationSessionActionHandle = Dialog.Handle<EscalationSessionActionPayload>;

export function useEscalationSessionActionHandle(): EscalationSessionActionHandle {
  return useState(() => Dialog.createHandle<EscalationSessionActionPayload>())[0];
}

const ACTION_META: Record<EscalationSessionActionKind, { short: string; full: string }> = {
  reassign: { short: "Reassign", full: "Reassign supervisor" },
  priority: { short: "Priority", full: "Change priority" },
  note: { short: "Note", full: "Add internal note" },
};

/** Trigger button for Scope C in-tab session actions (Reassign, Change Priority, Add Internal Note). */
export function EscalationSessionActionTrigger({
  handle,
  escalation,
  action,
  compact = false,
}: {
  handle: EscalationSessionActionHandle;
  escalation: Pick<Escalation, "id">;
  action: EscalationSessionActionKind;
  compact?: boolean;
}) {
  const meta = ACTION_META[action];
  return (
    <Dialog.Trigger
      handle={handle}
      payload={{ escalationId: escalation.id, action }}
      data-escalation-session-action={action}
      data-escalation-session-id={escalation.id}
      render={<Button variant="outline" size={compact ? "sm" : "default"} />}
    >
      {compact ? meta.short : meta.full}
      <span className="sr-only">
        {" "}
        for {escalation.id} (in-tab session)
      </span>
    </Dialog.Trigger>
  );
}

/**
 * Dialog for Scope C in-tab escalation updates: Reassign Supervisor, Change Priority, and Add Internal Note.
 * Strictly enforces escalationAuthority and finality, and honestly labels updates as in-tab session only.
 */
export function EscalationSessionActionDialog({
  handle,
  escalations,
  members,
  actorId,
  asOf,
}: {
  handle: EscalationSessionActionHandle;
  escalations: readonly Escalation[];
  members: readonly SupervisorMember[];
  actorId: string;
  asOf: ISODateTime;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root handle={handle}>
      {({ payload }) => (
        <Dialog.Portal>
          <Dialog.Backdrop className={DIALOG_BACKDROP} />
          <Dialog.Popup ref={popupRef} className={DIALOG_POPUP} data-escalation-session-dialog="">
            {payload !== undefined && (
              <SessionActionFlow
                key={`${payload.escalationId}-${payload.action}`}
                escalationId={payload.escalationId}
                action={payload.action}
                escalations={escalations}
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

function SessionActionFlow({
  escalationId,
  action,
  escalations: samples,
  members,
  actorId,
  asOf,
  onClose,
}: {
  escalationId: EscalationId;
  action: EscalationSessionActionKind;
  escalations: readonly Escalation[];
  members: readonly SupervisorMember[];
  actorId: string;
  asOf: ISODateTime;
  onClose: () => void;
}) {
  const id = useId();
  const { reassign, changePriority, addNote } = useEscalationDecisions();
  const live = useAdjustedEscalations(samples);
  const escalation = live.find((e) => e.id === escalationId) ?? null;
  const context = { members, actorId, effectiveAt: asOf };

  const [supervisorId, setSupervisorId] = useState<string>("");
  const [priority, setPriority] = useState<Priority | "">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [doneSummary, setDoneSummary] = useState<string | null>(null);

  if (!escalation) {
    return (
      <>
        <div className="flex items-start justify-between gap-3">
          <Dialog.Title className="font-heading text-lg font-semibold tracking-tight">{ACTION_META[action].full}</Dialog.Title>
          <Dialog.Close render={<IconButton label="Close" icon={X} className="-mt-1 -mr-1 shrink-0" />} />
        </div>
        <p role="alert" className="mt-4 text-sm text-destructive">
          This escalation could not be found.
        </p>
        <div className="mt-5 flex justify-end">
          <Button onClick={onClose}>Close</Button>
        </div>
      </>
    );
  }

  const authority = escalationAuthority(escalation, actorId, members);
  const supervisors = members.filter(canSupervise);

  const submit = () => {
    setError(null);
    if (action === "reassign") {
      const result = reassign(samples, { escalationId, supervisorId: supervisorId || null, note }, context);
      if (!result.ok) {
        setError(result.errors.supervisor?.message ?? result.errors.actor?.message ?? result.errors.escalation?.message ?? result.errors.note?.message ?? "Could not reassign.");
        return;
      }
      setDoneSummary(`Assigned supervisor updated to ${supervisorName(members, result.entry.newSupervisorId)} for this browser session.`);
    } else if (action === "priority") {
      const result = changePriority(samples, { escalationId, priority: priority || null, note }, context);
      if (!result.ok) {
        setError(result.errors.priority?.message ?? result.errors.actor?.message ?? result.errors.escalation?.message ?? result.errors.note?.message ?? "Could not update priority.");
        return;
      }
      setDoneSummary(`Priority updated to ${PRIORITY_LABELS[result.entry.newPriority]} for this browser session.`);
    } else {
      const result = addNote(samples, { escalationId, note }, context);
      if (!result.ok) {
        setError(result.errors.note?.message ?? result.errors.actor?.message ?? result.errors.escalation?.message ?? "Could not add note.");
        return;
      }
      setDoneSummary(`Internal note recorded for ${escalationId} in this browser session.`);
    }
  };

  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Dialog.Title className="font-heading text-lg font-semibold tracking-tight">{ACTION_META[action].full}</Dialog.Title>
            <span className="inline-flex items-center rounded-full border border-input px-2 py-0.5 text-xs font-medium text-muted-foreground">
              In-tab session
            </span>
          </div>
          <Dialog.Description className="mt-0.5 text-sm text-pretty text-muted-foreground">
            <span className="font-mono">{escalation.id}</span> · {escalation.reason}
          </Dialog.Description>
        </div>
        <Dialog.Close render={<IconButton label="Close" icon={X} className="-mt-1 -mr-1 shrink-0" />} />
      </div>

      {doneSummary ? (
        <div data-session-action-done="" className="mt-4">
          <div role="status" className="rounded-lg border bg-background/60 p-4">
            <div className="flex items-center gap-2">
              <CircleCheck aria-hidden="true" className="size-5 shrink-0 text-success" />
              <h3 className="font-heading text-base font-semibold">Session update recorded</h3>
            </div>
            <p className="mt-2 text-sm text-pretty">{doneSummary}</p>
            <p className="mt-2 text-xs text-pretty text-muted-foreground">
              This is an in-tab session update only. It is not saved to the backend, nobody was notified, and ticket-resolution blocking rules are unchanged.
            </p>
          </div>
          <div className="mt-5 flex justify-end">
            <Button size="lg" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      ) : (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          className="mt-4"
        >
          <ActingAs authority={authority} members={members} escalation={escalation} />

          {authority.ok && action === "reassign" && (
            <fieldset className="mt-4 min-w-0">
              <legend className="text-sm font-medium">New supervisor</legend>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Currently assigned to {memberWithRole(members, escalation.supervisorId)}.
              </p>
              <div className="mt-2 grid grid-cols-1 gap-2">
                {supervisors
                  .filter((m) => m.id !== escalation.supervisorId)
                  .map((m) => (
                    <label
                      key={m.id}
                      className={cn(
                        "flex cursor-pointer items-center gap-2.5 rounded-lg border bg-card p-3 transition-colors hover:bg-muted/50",
                        "has-checked:border-primary has-checked:bg-accent",
                      )}
                    >
                      <input
                        type="radio"
                        name={`${id}-supervisor`}
                        value={m.id}
                        checked={supervisorId === m.id}
                        onChange={() => setSupervisorId(m.id)}
                        className="size-4 shrink-0 accent-primary"
                      />
                      <span className="text-sm font-medium">{memberWithRole(members, m.id)}</span>
                    </label>
                  ))}
              </div>
            </fieldset>
          )}

          {authority.ok && action === "priority" && (
            <fieldset className="mt-4 min-w-0">
              <legend className="text-sm font-medium">New priority</legend>
              <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                <span>Current priority:</span>
                <PriorityBadge priority={escalation.priority} />
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {PRIORITIES.filter((p) => p !== escalation.priority).map((p) => (
                  <label
                    key={p}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border bg-card p-2.5 transition-colors hover:bg-muted/50",
                      "has-checked:border-primary has-checked:bg-accent",
                    )}
                  >
                    <input
                      type="radio"
                      name={`${id}-priority`}
                      value={p}
                      checked={priority === p}
                      onChange={() => setPriority(p)}
                      className="size-4 shrink-0 accent-primary"
                    />
                    <PriorityBadge priority={p} />
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {authority.ok && (
            <NoteField
              label={action === "note" ? "Internal note" : "Note (optional)"}
              hint={
                action === "note"
                  ? `Required. Internal supervisor note for this session. Up to ${MAX_ESCALATION_NOTE_LENGTH} characters.`
                  : `Optional context for this session update. Up to ${MAX_ESCALATION_NOTE_LENGTH} characters.`
              }
              required={action === "note"}
              value={note}
              error={undefined}
              onChange={setNote}
              maxLength={MAX_ESCALATION_NOTE_LENGTH}
              normalize={normalizeEscalationNote}
            />
          )}

          {error && <FieldError id={`${id}-error`}>{error}</FieldError>}

          <p className="mt-4 rounded-lg border border-dashed border-input bg-background/60 px-3 py-2 text-xs text-pretty text-muted-foreground">
            <span className="font-medium text-foreground">In-tab session update only.</span> Not saved to the backend, cleared when you reload or open a new tab, and nobody is notified. Ticket-resolution blocking rules remain unchanged.
          </p>

          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" size="lg" onClick={onClose}>
              {authority.ok ? "Cancel" : "Close"}
            </Button>
            {authority.ok && (
              <Button type="submit" size="lg">
                Save in session
              </Button>
            )}
          </div>
        </form>
      )}
    </>
  );
}
