import type { CustomerId, DispatchId, LanguageCode, MemberId, Priority } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import type { Dispatch } from "@/lib/domain/dispatches";
import { normalizeTicketNote, type TicketCategory, type TicketChannel, type TicketMember } from "@/lib/domain/tickets";
import { canHandleTickets } from "@/lib/domain/workspace";

/*
 * Creating a ticket: the form's rules. The backend (app/services/operations.py) checks the same
 * rules again before saving, so these give instant feedback rather than being the only check.
 */

export const MAX_TICKET_SUBJECT_LENGTH = 120;
export const MAX_TICKET_SUMMARY_LENGTH = 1000;

/** The form exactly as typed. Empty strings mean "not chosen". */
export type NewTicketDraft = {
  customerId: string;
  subject: string;
  summary: string;
  category: TicketCategory | "";
  priority: Priority;
  channel: TicketChannel;
  language: LanguageCode;
  assigneeId: string;
  dispatchId: string;
};

export const EMPTY_TICKET_DRAFT: NewTicketDraft = {
  customerId: "",
  subject: "",
  summary: "",
  category: "",
  priority: "medium",
  channel: "phone",
  language: "en-IN",
  assigneeId: "",
  dispatchId: "",
};

export type NewTicketField = "customer" | "subject" | "summary" | "category" | "assignee" | "dispatch";
export type NewTicketErrors = Partial<Record<NewTicketField, string>>;

export type NewTicket = {
  customerId: CustomerId;
  subject: string;
  summary: string;
  category: TicketCategory;
  priority: Priority;
  channel: TicketChannel;
  language: LanguageCode;
  assigneeId: MemberId | null;
  dispatchId: DispatchId | null;
};

export type NewTicketContext = {
  customers: readonly Pick<Customer, "id">[];
  members: readonly TicketMember[];
  dispatches: readonly Pick<Dispatch, "id" | "customerId">[];
};

const hasText = (value: string) => /[\p{L}\p{N}]/u.test(value);

export function validateNewTicket(draft: NewTicketDraft, context: NewTicketContext): { ok: true; ticket: NewTicket } | { ok: false; errors: NewTicketErrors } {
  const errors: NewTicketErrors = {};
  const customer = context.customers.find((c) => c.id === draft.customerId);
  if (!customer) errors.customer = "Choose the customer.";

  const subject = normalizeTicketNote(draft.subject);
  if (!hasText(subject)) errors.subject = "Enter a subject.";
  else if (subject.length > MAX_TICKET_SUBJECT_LENGTH) {
    errors.subject = `Shorten it to ${MAX_TICKET_SUBJECT_LENGTH} characters or fewer (it has ${subject.length}).`;
  }

  const summary = normalizeTicketNote(draft.summary);
  if (!hasText(summary)) errors.summary = "Describe the issue.";
  else if (summary.length > MAX_TICKET_SUMMARY_LENGTH) {
    errors.summary = `Shorten it to ${MAX_TICKET_SUMMARY_LENGTH} characters or fewer (it has ${summary.length}).`;
  }

  if (draft.category === "") errors.category = "Choose a category.";

  let assigneeId: MemberId | null = null;
  if (draft.assigneeId !== "") {
    const member = context.members.find((m) => m.id === draft.assigneeId);
    if (!member || !canHandleTickets(member)) errors.assignee = "Choose a support team member or a supervisor, or leave it unassigned.";
    else assigneeId = member.id;
  }

  let dispatchId: DispatchId | null = null;
  if (draft.dispatchId !== "") {
    const dispatch = context.dispatches.find((d) => d.id === draft.dispatchId);
    if (!dispatch) errors.dispatch = "This dispatch is not in the sample data.";
    else if (customer && dispatch.customerId !== customer.id) errors.dispatch = "This dispatch belongs to a different customer.";
    else dispatchId = dispatch.id;
  }

  if (!customer || draft.category === "" || Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    ticket: {
      customerId: customer.id,
      subject,
      summary,
      category: draft.category,
      priority: draft.priority,
      channel: draft.channel,
      language: draft.language,
      assigneeId,
      dispatchId,
    },
  };
}
