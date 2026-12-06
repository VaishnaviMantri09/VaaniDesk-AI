"use client";

import { FlaskConical } from "lucide-react";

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

/** What a module's simulated changes are, stated up front. */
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
 * No banner is shown after a simulated change (stock adjustment, dispatch status change, ticket
 * update or escalation decision). The only thing this renders is the optional up-front explanation
 * of a module's rules when `explain` names that module; otherwise it renders nothing.
 */
export function SimulatedChangesNotice({ explain }: { explain?: keyof typeof EXPLANATIONS }) {
  if (!explain) return null;

  return (
    <section
      aria-label="Simulated changes"
      className="flex gap-2.5 rounded-xl border border-dashed border-input bg-card px-4 py-3 text-sm"
    >
      <FlaskConical aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
      <p className="min-w-0 text-pretty text-muted-foreground">
        <span className="font-medium text-foreground">{EXPLANATIONS[explain].lead}</span> {EXPLANATIONS[explain].rest}
      </p>
    </section>
  );
}
