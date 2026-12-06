"use client";

import { useRef, useState } from "react";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { FlaskConical, RotateCcw } from "lucide-react";

import { DIALOG_BACKDROP, DIALOG_POPUP } from "@/components/shared/dialog-surface";
import { useSimulationSession } from "@/components/simulation/simulation-session";
import { Button } from "@/components/ui/button";

const stockCount = (n: number) => `${n} simulated stock ${n === 1 ? "adjustment" : "adjustments"}`;
const dispatchCount = (n: number) => `${n} simulated dispatch status ${n === 1 ? "change" : "changes"}`;
const ticketCount = (n: number) => `${n} simulated ticket ${n === 1 ? "update" : "updates"}`;
const escalationCount = (n: number) => `${n} simulated escalation ${n === 1 ? "decision" : "decisions"}`;

/**
 * "2 simulated stock adjustments, 1 simulated dispatch status change, 3 simulated ticket updates and
 * 1 simulated escalation decision": only the kinds present, in that order.
 */
export function describeSimulatedChanges(stock: number, dispatch: number, ticket = 0, escalation = 0): string {
  const parts = [
    stock > 0 && stockCount(stock),
    dispatch > 0 && dispatchCount(dispatch),
    ticket > 0 && ticketCount(ticket),
    escalation > 0 && escalationCount(escalation),
  ].filter((part): part is string => typeof part === "string");
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** What a module's simulated changes are, stated up front before any exist. */
const EXPLANATIONS = {
  stock: {
    lead: "Stock adjustments here are simulated.",
    rest: "They apply only in this browser tab, are cleared when you reload or open a new tab, and never create a warehouse record.",
  },
  dispatch: {
    lead: "Dispatch status changes here are simulated.",
    rest: "They apply only in this browser tab, are cleared when you reload or open a new tab, never move stock, and never contact a courier, customer or warehouse.",
  },
  ticket: {
    lead: "Ticket updates here are simulated.",
    rest: "They apply only in this browser tab, are cleared when you reload or open a new tab, never change an escalation, stock or a dispatch, and never message a customer or notify a team member.",
  },
  escalation: {
    lead: "Escalation decisions here are simulated.",
    rest: "They apply only in this browser tab, are cleared when you reload or open a new tab, never change a ticket, dispatch, stock or conversation, and never notify a supervisor, team member or customer.",
  },
} as const;

/**
 * States how many simulated changes this tab holds (stock adjustments, dispatch status changes,
 * ticket updates and escalation decisions, counted separately) and offers one confirmed reset that
 * clears all four. Renders nothing when there are none, unless `explain` names the module whose rules
 * to state up front. After a reset it confirms the reset in place and takes focus.
 */
export function SimulatedChangesNotice({ explain }: { explain?: keyof typeof EXPLANATIONS }) {
  const { stockAdjustments, dispatchChanges, ticketUpdates, escalationDecisions, resetAll } = useSimulationSession();
  const [cleared, setCleared] = useState(false);
  const noticeRef = useRef<HTMLElement>(null);
  const confirmed = useRef(false);
  const total = stockAdjustments + dispatchChanges + ticketUpdates + escalationDecisions;
  const counts = describeSimulatedChanges(stockAdjustments, dispatchChanges, ticketUpdates, escalationDecisions);
  // Ticket updates and decisions could imply that someone was told: say plainly that nobody was.
  const notifies = ticketUpdates > 0 || escalationDecisions > 0;
  const showCleared = cleared && total === 0;

  if (total === 0 && !explain && !showCleared) return null;

  return (
    <section
      ref={noticeRef}
      tabIndex={-1}
      aria-label="Simulated changes"
      data-simulated-notice={total}
      data-stock-adjustments={stockAdjustments}
      data-dispatch-changes={dispatchChanges}
      data-ticket-updates={ticketUpdates}
      data-escalation-decisions={escalationDecisions}
      className="flex flex-col gap-3 rounded-xl border border-dashed border-input bg-card px-4 py-3 text-sm outline-none sm:flex-row sm:items-center sm:justify-between sm:gap-6"
    >
      <div className="flex min-w-0 gap-2.5">
        <FlaskConical aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <div className="min-w-0 space-y-1 text-pretty text-muted-foreground">
          {total > 0 ? (
            <p>
              <span className="font-medium text-foreground">{counts} in this tab.</span> The figures on this page include{" "}
              {total === 1 ? "it" : "them"}. Nothing was saved and no warehouse record was created, and no courier or customer
              {notifies ? " was contacted or team member notified" : " was contacted"}: reloading or opening a new tab
              shows the original sample data.
            </p>
          ) : explain ? (
            <p>
              <span className="font-medium text-foreground">{EXPLANATIONS[explain].lead}</span> {EXPLANATIONS[explain].rest}
            </p>
          ) : null}
          {showCleared && (
            <p role="status" className="font-medium text-foreground">
              Simulated changes cleared. Showing the original sample data.
            </p>
          )}
        </div>
      </div>

      {total > 0 && (
        <AlertDialog.Root
          onOpenChange={(open) => {
            if (open) confirmed.current = false;
          }}
          onOpenChangeComplete={(open) => {
            // Clear only once the dialog has finished closing and focus has moved to the notice,
            // so the trigger never disappears from under an open dialog.
            if (!open && confirmed.current) {
              resetAll();
              setCleared(true);
            }
          }}
        >
          <AlertDialog.Trigger render={<Button variant="outline" size="lg" className="shrink-0 self-start sm:self-center" />}>
            <RotateCcw aria-hidden="true" />
            Reset simulated changes
          </AlertDialog.Trigger>
          <AlertDialog.Portal>
            <AlertDialog.Backdrop className={DIALOG_BACKDROP} />
            <AlertDialog.Popup
              className={DIALOG_POPUP}
              data-reset-dialog=""
              // After a confirmed reset the trigger disappears, so focus moves to the notice.
              finalFocus={() => (confirmed.current ? noticeRef.current : true)}
            >
              <AlertDialog.Title className="font-heading text-lg font-semibold tracking-tight">
                Clear all simulated changes?
              </AlertDialog.Title>
              <AlertDialog.Description className="mt-2 text-sm text-pretty text-muted-foreground">
                This clears {counts} made in this browser tab, including their session activity, and restores the original
                sample data on every page. It cannot be undone. No real stock, dispatch,{ticketUpdates > 0 ? " ticket," : ""}
                {escalationDecisions > 0 ? " escalation," : ""} courier or customer record is affected, because none was created.
              </AlertDialog.Description>
              <dl data-reset-counts="" className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 rounded-lg border bg-background/60 px-3 py-2.5 text-sm">
                <dt className="text-muted-foreground">Stock adjustments</dt>
                <dd className="text-right font-semibold tabular-nums">{stockAdjustments}</dd>
                <dt className="text-muted-foreground">Dispatch status changes</dt>
                <dd className="text-right font-semibold tabular-nums">{dispatchChanges}</dd>
                <dt className="text-muted-foreground">Ticket updates</dt>
                <dd className="text-right font-semibold tabular-nums">{ticketUpdates}</dd>
                <dt className="text-muted-foreground">Escalation decisions</dt>
                <dd className="text-right font-semibold tabular-nums">{escalationDecisions}</dd>
              </dl>
              <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <AlertDialog.Close render={<Button variant="outline" size="lg" />}>Keep changes</AlertDialog.Close>
                <AlertDialog.Close
                  // Solid red with white text (4.8:1); the shadcn destructive tint is under 4.5:1.
                  render={
                    <Button
                      size="lg"
                      className="bg-destructive text-white hover:bg-[color-mix(in_oklch,var(--destructive),black_15%)] focus-visible:border-destructive focus-visible:ring-destructive/30"
                    />
                  }
                  onClick={() => {
                    confirmed.current = true;
                  }}
                >
                  Clear changes
                </AlertDialog.Close>
              </div>
            </AlertDialog.Popup>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      )}
    </section>
  );
}
