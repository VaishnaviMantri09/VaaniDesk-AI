import raw from "@/lib/voice/live/fixtures/offline-session.json";

/*
 * A real offline live session recorded from the backend (its TestClient, offline mode, no
 * network): each step is what the browser sent and every message the backend answered with.
 * It covers the four demo task flows, a Confirm, a Cancel, a typed "yes", a stale Confirm,
 * audio in offline mode, and the end of the session. Re-record it if backend/app/schemas/live.py
 * changes.
 */

export type RecordedStep = {
  send: { type: string; text?: string; action_id?: string } | null;
  receive: Record<string, unknown>[];
};

export const RECORDED_STEPS = raw as unknown as RecordedStep[];

/** Every backend message of the recording, in order. */
export const RECORDED_MESSAGES: Record<string, unknown>[] = RECORDED_STEPS.flatMap((step) => step.receive);
