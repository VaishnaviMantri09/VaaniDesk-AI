import type {
  AssistantActionKind,
  AssistantSession,
  SessionOutcome,
} from "@/lib/domain/assistant";
import type { ISODateTime, LanguageCode, RecordKind, RecordRef } from "@/lib/domain/common";
import type { Dispatch } from "@/lib/domain/dispatches";
import type { Product } from "@/lib/domain/inventory";
import type { KnowledgeArticle } from "@/lib/domain/knowledge";
import type { Escalation } from "@/lib/domain/supervisor";
import type { Ticket } from "@/lib/domain/tickets";
import { toEpochMs } from "@/lib/domain/time";
import { TEAM_ROLE_LABELS, type TeamMember } from "@/lib/domain/workspace";
import { formatDateTime, formatTime } from "@/lib/format";

/*
 * Display model for the voice workspace, built on the server from data-layer records and passed
 * to client components as plain props. Times are formatted here (always IST), so the browser
 * never formats dates and server/client markup cannot diverge.
 */

export type ReplayRef = { kind: RecordKind; id: string; label: string };

export type ReplayAction = {
  kind: AssistantActionKind;
  /** e.g. "Inventory check". */
  label: string;
  /** Status line while the step runs, e.g. "Checking sample inventory". */
  processing: string;
  /** Status line while the result is checked. */
  verifying: string;
  /** Always states that the action is simulated and what did not happen. */
  note: string;
  summary: string;
  refs: ReplayRef[];
};

export type ReplayMessage = {
  id: string;
  role: "user" | "assistant";
  language: LanguageCode;
  text: string;
  translation: string | null;
  at: ISODateTime;
  /** "09:12:05" (IST). */
  time: string;
  action: ReplayAction | null;
};

export type ReplaySession = {
  id: string;
  title: string;
  language: LanguageCode;
  speaker: { name: string; initials: string; role: string };
  startedAt: ISODateTime;
  /** "1 Dec 2026, 09:12 IST". */
  recordedOn: string;
  outcome: SessionOutcome;
  outcomeLabel: string;
  messages: ReplayMessage[];
};

export type ReplayLookups = {
  members: readonly TeamMember[];
  products: readonly Product[];
  dispatches: readonly Dispatch[];
  tickets: readonly Ticket[];
  articles: readonly KnowledgeArticle[];
  escalations: readonly Escalation[];
};

/** Copy for each simulated action. Every note says plainly that nothing real happened. */
export const ACTION_COPY: Record<AssistantActionKind, Omit<ReplayAction, "kind" | "summary" | "refs">> = {
  "stock-lookup": {
    label: "Inventory check",
    processing: "Checking sample inventory",
    verifying: "Verifying stock figures against sample records",
    note: "Simulated: read from the sample dataset. No live inventory system was queried.",
  },
  "dispatch-status": {
    label: "Dispatch lookup",
    processing: "Looking up sample dispatches",
    verifying: "Verifying dispatch status against sample records",
    note: "Simulated: read from the sample dataset. No live dispatch system was queried.",
  },
  "knowledge-answer": {
    label: "SOP retrieval",
    processing: "Retrieving the SOP from the sample knowledge base",
    verifying: "Checking the answer against the SOP text",
    note: "Simulated: answered from a sample SOP. No live knowledge base was queried.",
  },
  "ticket-draft": {
    label: "Support ticket draft",
    processing: "Preparing a support ticket draft",
    verifying: "Checking the draft against the sample customer record",
    note: "Simulated: a draft only. Nothing was submitted to any ticketing system.",
  },
  escalation: {
    label: "Supervisor escalation",
    processing: "Preparing a supervisor escalation",
    verifying: "Confirming the escalation details",
    note: "Simulated: no supervisor was notified. The linked escalation is a sample record.",
  },
};

export const OUTCOME_LABELS: Record<SessionOutcome, string> = {
  resolved: "Resolved by the assistant",
  escalated: "Escalated to a supervisor",
  abandoned: "Caller left before the conversation finished",
};

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

function refLabel(ref: RecordRef, lookups: ReplayLookups): string {
  const find = <T extends { id: string }>(records: readonly T[]) => records.find((r) => r.id === ref.id);
  switch (ref.kind) {
    case "product":
      return find(lookups.products)?.name ?? ref.id;
    case "dispatch": {
      const dispatch = find(lookups.dispatches);
      return dispatch ? `${dispatch.orderRef} to ${dispatch.destination.city}` : ref.id;
    }
    case "ticket":
      return find(lookups.tickets)?.subject ?? ref.id;
    case "knowledge":
      return find(lookups.articles)?.title ?? ref.id;
    case "escalation": {
      const escalation = find(lookups.escalations);
      return escalation ? `${capitalize(escalation.priority)} priority · ${escalation.status}` : ref.id;
    }
    case "assistant-session":
      return ref.id;
  }
}

export function toReplaySession(session: AssistantSession, lookups: ReplayLookups): ReplaySession {
  const member = lookups.members.find((m) => m.id === session.memberId);
  return {
    id: session.id,
    title: session.title,
    language: session.language,
    speaker: member
      ? { name: member.name, initials: member.initials, role: TEAM_ROLE_LABELS[member.role] }
      : { name: "Team member", initials: "TM", role: "Team" },
    startedAt: session.startedAt,
    recordedOn: formatDateTime(session.startedAt),
    outcome: session.outcome,
    outcomeLabel: OUTCOME_LABELS[session.outcome],
    messages: session.messages.map((message) => ({
      id: message.id,
      role: message.role,
      language: message.language,
      text: message.text,
      translation: message.translation,
      at: message.at,
      time: formatTime(message.at),
      action: message.action
        ? {
            kind: message.action.kind,
            ...ACTION_COPY[message.action.kind],
            summary: message.action.summary,
            refs: message.action.refs.map((ref) => ({ kind: ref.kind, id: ref.id, label: refLabel(ref, lookups) })),
          }
        : null,
    })),
  };
}

/** All sessions as display models, most recent first. */
export function toReplaySessions(sessions: readonly AssistantSession[], lookups: ReplayLookups): ReplaySession[] {
  return [...sessions]
    .sort((a, b) => toEpochMs(b.startedAt) - toEpochMs(a.startedAt))
    .map((session) => toReplaySession(session, lookups));
}
