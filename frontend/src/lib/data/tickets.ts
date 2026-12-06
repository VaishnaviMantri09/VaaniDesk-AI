import "server-only";

import { listSessions } from "@/lib/data/assistant";
import { getCustomer } from "@/lib/data/customers";
import { copy, findCopy } from "@/lib/data/sample";
import { listEscalations } from "@/lib/data/supervisor";
import type { ISODateTime, LanguageCode, SessionId, TicketId } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import type { Dispatch } from "@/lib/domain/dispatches";
import type { Product } from "@/lib/domain/inventory";
import type { Escalation } from "@/lib/domain/supervisor";
import type { Ticket } from "@/lib/domain/tickets";
// Read directly (not through listDispatches / listProducts) because lib/data/dispatches and
// lib/data/inventory already import this module.
import { dispatches } from "@/lib/mock/dispatches";
import { products } from "@/lib/mock/products";
import { tickets } from "@/lib/mock/tickets";

/*
 * Read-only, like every data-access function. Simulated ticket updates never reach this layer:
 * they live in the browser tab's session ledger and are applied on top of these records there.
 */

export async function listTickets(): Promise<Ticket[]> {
  return copy(tickets);
}

export async function getTicket(id: TicketId): Promise<Ticket | null> {
  return findCopy(tickets, id);
}

/** The recorded assistant conversation in which the ticket was drafted. */
export type TicketOrigin = {
  sessionId: SessionId;
  title: string;
  language: LanguageCode;
  startedAt: ISODateTime;
  /** What the assistant did, as recorded on the ticket-draft action. */
  summary: string;
};

export type TicketDetail = {
  /** The sample record. The browser applies this tab's simulated updates on top. */
  ticket: Ticket;
  /** Null when the customer record is unavailable. */
  customer: Customer | null;
  /** Related dispatches, in the ticket's order, as sample records. Unknown IDs are left out. */
  dispatches: Dispatch[];
  /** Related products, in the ticket's order, with sample stock. Unknown IDs are left out. */
  products: Product[];
  /** Escalations raised from the ticket, any status. Read only. */
  escalations: Escalation[];
  /** Set when the ticket was drafted by the voice assistant in a recorded conversation. */
  origin: TicketOrigin | null;
};

/** A ticket with the records it refers to and the records that refer to it; null for an unknown ID. */
export async function getTicketDetail(id: TicketId): Promise<TicketDetail | null> {
  const ticket = await getTicket(id);
  if (!ticket) return null;
  const [customer, escalations, sessions] = await Promise.all([getCustomer(ticket.customerId), listEscalations(), listSessions()]);

  let origin: TicketOrigin | null = null;
  for (const session of sessions) {
    const action = session.messages
      .map((m) => m.action)
      .find((a) => a?.kind === "ticket-draft" && a.refs.some((ref) => ref.kind === "ticket" && ref.id === id));
    if (action) {
      origin = { sessionId: session.id, title: session.title, language: session.language, startedAt: session.startedAt, summary: action.summary };
      break;
    }
  }

  return {
    ticket,
    customer,
    dispatches: ticket.related.flatMap((ref) => (ref.kind === "dispatch" ? (findCopy(dispatches, ref.id) ?? []) : [])),
    products: ticket.related.flatMap((ref) => (ref.kind === "product" ? (findCopy(products, ref.id) ?? []) : [])),
    escalations: escalations.filter((e) => e.source.kind === "ticket" && e.source.id === id),
    origin,
  };
}
