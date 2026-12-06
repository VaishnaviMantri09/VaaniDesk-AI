import type {
  ISODateTime,
  LanguageCode,
  MemberId,
  RecordRef,
  SessionId,
} from "@/lib/domain/common";
import { isSameBusinessDay } from "@/lib/domain/time";

/**
 * States of a (simulated) live voice session. Used by the voice demo in a later milestone;
 * no microphone or audio is involved in this phase.
 */
export const VOICE_SESSION_STATES = [
  "idle",
  "connecting",
  "listening",
  "thinking",
  "speaking",
  "ended",
  "error",
] as const;
export type VoiceSessionState = (typeof VOICE_SESSION_STATES)[number];

export const SESSION_OUTCOMES = ["resolved", "escalated", "abandoned"] as const;
export type SessionOutcome = (typeof SESSION_OUTCOMES)[number];

export const ASSISTANT_ACTION_KINDS = [
  "stock-lookup",
  "dispatch-status",
  "ticket-draft",
  "knowledge-answer",
  "escalation",
] as const;
export type AssistantActionKind = (typeof ASSISTANT_ACTION_KINDS)[number];

/**
 * Something the assistant did during a conversation. `execution` admits only "simulated":
 * the type itself cannot describe an action as performed against a real system.
 */
export type AssistantAction = {
  kind: AssistantActionKind;
  refs: RecordRef[];
  summary: string;
  execution: "simulated";
};

export type AssistantMessage = {
  id: string;
  role: "user" | "assistant";
  language: LanguageCode;
  /** As spoken, in the original script. */
  text: string;
  /** English rendering for non-English messages; null when the message is English. */
  translation: string | null;
  at: ISODateTime;
  action: AssistantAction | null;
};

/** A recorded (sample) conversation between a team member and the assistant. */
export type AssistantSession = {
  id: SessionId;
  memberId: MemberId;
  title: string;
  /** Primary language of the conversation. */
  language: LanguageCode;
  channel: "voice";
  startedAt: ISODateTime;
  endedAt: ISODateTime;
  outcome: SessionOutcome;
  messages: AssistantMessage[];
};

export type LanguageCount = { language: LanguageCode; sessions: number };

export type AssistantSummary = {
  totalSessions: number;
  /** Distinct conversation languages across all sessions. */
  languages: number;
  escalated: number;
  sessionsToday: number;
  escalatedToday: number;
  /** Today's sessions per language, most used first. */
  languagesToday: LanguageCount[];
};

export function summarizeSessions(sessions: readonly AssistantSession[], now: ISODateTime): AssistantSummary {
  const today = sessions.filter((s) => isSameBusinessDay(s.startedAt, now));
  const counts = new Map<LanguageCode, number>();
  for (const s of today) counts.set(s.language, (counts.get(s.language) ?? 0) + 1);

  return {
    totalSessions: sessions.length,
    languages: new Set(sessions.map((s) => s.language)).size,
    escalated: sessions.filter((s) => s.outcome === "escalated").length,
    sessionsToday: today.length,
    escalatedToday: today.filter((s) => s.outcome === "escalated").length,
    languagesToday: [...counts]
      .map(([language, count]) => ({ language, sessions: count }))
      .sort((a, b) => b.sessions - a.sessions || a.language.localeCompare(b.language)),
  };
}
