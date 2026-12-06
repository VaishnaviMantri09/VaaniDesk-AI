import "server-only";

import { getSession } from "@/lib/data/assistant";
import { getCustomer } from "@/lib/data/customers";
import { copy, findCopy } from "@/lib/data/sample";
import type { AssistantSession } from "@/lib/domain/assistant";
import type { DispatchId, EscalationId, SessionId, TicketId } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import type { Dispatch } from "@/lib/domain/dispatches";
import type { Escalation } from "@/lib/domain/supervisor";
import type { Ticket } from "@/lib/domain/tickets";
// Read directly (not through listDispatches / listTickets) because lib/data/dispatches and
// lib/data/tickets already import this module.
import { dispatches } from "@/lib/mock/dispatches";
import { escalations } from "@/lib/mock/escalations";
import { tickets } from "@/lib/mock/tickets";

/*
 * Read-only, like every data-access function. Simulated supervisor decisions never reach this layer:
 * they live in the browser tab's session ledger and are applied on top of these records there.
 */

export async function listEscalations(): Promise<Escalation[]> {
  return copy(escalations);
}

export async function getEscalation(id: EscalationId): Promise<Escalation | null> {
  return findCopy(escalations, id);
}

/** The recorded assistant conversation an escalation was raised from, as the supervisor page shows it. */
export type EscalationConversation = Pick<AssistantSession, "id" | "title" | "language" | "startedAt" | "memberId" | "outcome">;

/**
 * The record an escalation is about, as a sample record (the browser applies this tab's simulated
 * ticket updates or dispatch status changes on top). The record is null when it is unavailable.
 */
export type EscalationSourceDetail =
  | { kind: "ticket"; id: TicketId; ticket: Ticket | null; customer: Customer | null }
  | { kind: "dispatch"; id: DispatchId; dispatch: Dispatch | null; customer: Customer | null }
  | { kind: "assistant-session"; id: SessionId; session: EscalationConversation | null };

export type EscalationDetail = {
  /** The sample record. The browser applies this tab's simulated decisions on top. */
  escalation: Escalation;
  source: EscalationSourceDetail;
  /** Every escalation raised from the same source record (this one included), any status, as sampled. */
  siblings: Escalation[];
};

/** An escalation with the record it is about; null for an unknown ID. */
export async function getEscalationDetail(id: EscalationId): Promise<EscalationDetail | null> {
  const escalation = await getEscalation(id);
  if (!escalation) return null;
  const { source } = escalation;
  const siblings = copy(escalations.filter((e) => e.source.kind === source.kind && e.source.id === source.id));

  let detail: EscalationSourceDetail;
  if (source.kind === "ticket") {
    const ticket = findCopy(tickets, source.id);
    detail = { kind: "ticket", id: source.id, ticket, customer: ticket ? await getCustomer(ticket.customerId) : null };
  } else if (source.kind === "dispatch") {
    const dispatch = findCopy(dispatches, source.id);
    detail = { kind: "dispatch", id: source.id, dispatch, customer: dispatch ? await getCustomer(dispatch.customerId) : null };
  } else {
    const session = await getSession(source.id);
    detail = {
      kind: "assistant-session",
      id: source.id,
      session: session
        ? { id: session.id, title: session.title, language: session.language, startedAt: session.startedAt, memberId: session.memberId, outcome: session.outcome }
        : null,
    };
  }
  return { escalation, source: detail, siblings };
}
