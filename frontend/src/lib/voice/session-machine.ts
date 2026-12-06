import type { VoiceSessionState } from "@/lib/domain/assistant";

/*
 * Simulated voice-session state machine (pure, framework-free).
 *
 * The phase is the existing domain type `VoiceSessionState`. Pausing is modelled as a separate
 * flag rather than an extra phase: a paused session keeps its phase (listening, thinking or
 * speaking) and simply stops advancing, so the domain type stays unchanged.
 *
 * No microphone, audio, network or real system is involved: "connecting" and every later phase
 * are steps of a deterministic replay of a recorded sample conversation.
 */

/** Phases in which the conversation is running (and can be paused). */
export const LIVE_STATES = ["listening", "thinking", "speaking"] as const;
export type LiveState = (typeof LIVE_STATES)[number];

/** Every phase change the machine may make. Any change not listed here is rejected. */
export const ALLOWED_TRANSITIONS: Record<VoiceSessionState, readonly VoiceSessionState[]> = {
  idle: ["connecting"],
  connecting: ["listening", "ended", "error"],
  listening: ["listening", "thinking", "ended", "error"],
  thinking: ["thinking", "speaking", "ended", "error"],
  speaking: ["listening", "thinking", "ended", "error"],
  ended: ["connecting", "idle"],
  error: ["connecting", "ended", "idle"],
};

export function canTransition(from: VoiceSessionState, to: VoiceSessionState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function isLive(status: VoiceSessionState): status is LiveState {
  return (LIVE_STATES as readonly VoiceSessionState[]).includes(status);
}

/** A session is in progress (connecting or live, paused or not): setup choices are locked. */
export function isInSession(status: VoiceSessionState): boolean {
  return status === "connecting" || isLive(status);
}

export type SessionEvent =
  | { type: "START" }
  | { type: "CONNECTED" }
  | { type: "ADVANCE" }
  | { type: "PAUSE" }
  | { type: "RESUME" }
  | { type: "END" }
  | { type: "FAIL"; message: string }
  | { type: "RESTART" }
  | { type: "RESET" };

export type SessionState = {
  status: VoiceSessionState;
  /** Replay is frozen; the phase is kept. Only possible while live. */
  paused: boolean;
  /** Current step of the replay script: -1 before the first step, script length once complete. */
  beat: number;
  /** "completed": the recording played to the end. "stopped": the user ended it early. */
  endReason: "completed" | "stopped" | null;
  errorMessage: string | null;
  /** Increments on every start or restart. */
  run: number;
};

export const INITIAL_SESSION_STATE: SessionState = {
  status: "idle",
  paused: false,
  beat: -1,
  endReason: null,
  errorMessage: null,
  run: 0,
};

/** Changes phase only along an allowed transition; otherwise returns the state unchanged. */
function move(state: SessionState, to: VoiceSessionState, patch: Partial<SessionState>): SessionState {
  if (!canTransition(state.status, to)) return state;
  return { ...state, ...patch, status: to };
}

/**
 * Applies one event. `phases` is the live phase of each replay step, in order (see
 * buildReplayScript). Events that make no sense in the current state return the same object,
 * so invalid transitions are impossible by construction.
 */
export function transition(
  state: SessionState,
  event: SessionEvent,
  phases: readonly LiveState[],
): SessionState {
  switch (event.type) {
    case "START":
      if (state.status !== "idle") return state;
      return move(state, "connecting", { beat: -1, paused: false, endReason: null, errorMessage: null, run: state.run + 1 });

    case "CONNECTED":
      if (state.status !== "connecting") return state;
      if (phases.length === 0) return move(state, "ended", { endReason: "completed" });
      return move(state, phases[0], { beat: 0 });

    case "ADVANCE": {
      if (!isLive(state.status) || state.paused) return state;
      const next = state.beat + 1;
      if (next >= phases.length) return move(state, "ended", { beat: phases.length, endReason: "completed" });
      return move(state, phases[next], { beat: next });
    }

    case "PAUSE":
      if (!isLive(state.status) || state.paused) return state;
      return { ...state, paused: true };

    case "RESUME":
      if (!state.paused) return state;
      return { ...state, paused: false };

    case "END":
      if (!isInSession(state.status) && state.status !== "error") return state;
      return move(state, "ended", { paused: false, endReason: "stopped", errorMessage: null });

    case "FAIL":
      if (!isInSession(state.status)) return state;
      return move(state, "error", { paused: false, errorMessage: event.message });

    case "RESTART":
      if (state.status !== "ended" && state.status !== "error") return state;
      return move(state, "connecting", { beat: -1, paused: false, endReason: null, errorMessage: null, run: state.run + 1 });

    case "RESET":
      if (state.status !== "ended" && state.status !== "error") return state;
      return move(state, "idle", { ...INITIAL_SESSION_STATE, run: state.run });
  }
}
