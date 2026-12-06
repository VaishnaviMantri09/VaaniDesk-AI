/**
 * Shared domain primitives. Every domain type is JSON-compatible (strings, numbers, booleans,
 * null, arrays, plain objects) so records can cross the server → client boundary unchanged
 * and match future API responses.
 */

/** ISO 8601 timestamp with an explicit offset, e.g. "2026-12-01T11:30:00+05:30". */
export type ISODateTime = string;

export const LANGUAGE_CODES = ["en-IN", "hi-IN", "mr-IN"] as const;
/** BCP 47 tag; also usable as an HTML `lang` attribute. */
export type LanguageCode = (typeof LANGUAGE_CODES)[number];

export const LANGUAGE_LABELS: Record<LanguageCode, string> = {
  "en-IN": "English",
  "hi-IN": "Hindi",
  "mr-IN": "Marathi",
};

/** Each language's name in its own script (endonym). */
export const LANGUAGE_NATIVE_LABELS: Record<LanguageCode, string> = {
  "en-IN": "English",
  "hi-IN": "हिन्दी",
  "mr-IN": "मराठी",
};

export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

/** Higher number = more pressing. */
export const PRIORITY_RANK: Record<Priority, number> = { low: 0, medium: 1, high: 2, urgent: 3 };

export const PRIORITY_LABELS: Record<Priority, string> = { low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };

export function isHighPriority(priority: Priority): boolean {
  return priority === "high" || priority === "urgent";
}

/* Record IDs: template-literal types catch one kind of ID being passed as another. */
export type WorkspaceId = `WS-${string}`;
export type MemberId = `TM-${string}`;
export type CustomerId = `CUS-${string}`;
export type ProductId = `PRD-${string}`;
export type DispatchId = `DSP-${string}`;
export type TicketId = `TKT-${string}`;
export type ArticleId = `KB-${string}`;
export type SessionId = `SES-${string}`;
export type EscalationId = `ESC-${string}`;

/** A typed pointer to any operational record, used where one field can link to several kinds. */
export type RecordRef =
  | { kind: "product"; id: ProductId }
  | { kind: "dispatch"; id: DispatchId }
  | { kind: "ticket"; id: TicketId }
  | { kind: "knowledge"; id: ArticleId }
  | { kind: "assistant-session"; id: SessionId }
  | { kind: "escalation"; id: EscalationId };

export type RecordKind = RecordRef["kind"];
