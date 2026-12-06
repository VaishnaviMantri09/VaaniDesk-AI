import { describe, expect, it } from "vitest";

import { VOICE_SESSION_STATES } from "@/lib/domain/assistant";
import {
  ALLOWED_TRANSITIONS,
  canTransition,
  INITIAL_SESSION_STATE,
  isInSession,
  isLive,
  type LiveState,
  type SessionEvent,
  type SessionState,
  transition,
} from "@/lib/voice/session-machine";

// A small script: user speaks, assistant thinks (understand, process, verify) and speaks, user speaks again.
const PHASES: LiveState[] = ["listening", "thinking", "thinking", "thinking", "speaking", "listening"];

const run = (events: SessionEvent[], phases: readonly LiveState[] = PHASES, from: SessionState = INITIAL_SESSION_STATE) =>
  events.reduce((state, event) => transition(state, event, phases), from);

const ADVANCE: SessionEvent = { type: "ADVANCE" };
const advance = (n: number) => Array.from({ length: n }, () => ADVANCE);

const ALL_EVENTS: SessionEvent[] = [
  { type: "START" },
  { type: "CONNECTED" },
  ADVANCE,
  { type: "PAUSE" },
  { type: "RESUME" },
  { type: "END" },
  { type: "FAIL", message: "Simulated failure" },
  { type: "RESTART" },
  { type: "RESET" },
];

/** One representative state per situation, each reached through real events. */
const STATES: Record<string, SessionState> = {
  idle: INITIAL_SESSION_STATE,
  connecting: run([{ type: "START" }]),
  listening: run([{ type: "START" }, { type: "CONNECTED" }]),
  thinking: run([{ type: "START" }, { type: "CONNECTED" }, ...advance(1)]),
  speaking: run([{ type: "START" }, { type: "CONNECTED" }, ...advance(4)]),
  "paused (thinking)": run([{ type: "START" }, { type: "CONNECTED" }, ...advance(2), { type: "PAUSE" }]),
  "ended (completed)": run([{ type: "START" }, { type: "CONNECTED" }, ...advance(6)]),
  "ended (stopped)": run([{ type: "START" }, { type: "CONNECTED" }, { type: "END" }]),
  error: run([{ type: "START" }, { type: "FAIL", message: "Simulated failure" }]),
};

describe("transition table", () => {
  it("defines the allowed transitions for every VoiceSessionState", () => {
    expect(Object.keys(ALLOWED_TRANSITIONS).sort()).toEqual([...VOICE_SESSION_STATES].sort());
  });

  it("only lets a new session start from idle, and only restarts from ended or error", () => {
    const into = (to: (typeof VOICE_SESSION_STATES)[number]) =>
      VOICE_SESSION_STATES.filter((from) => canTransition(from, to)).sort();
    expect(into("connecting")).toEqual(["ended", "error", "idle"]);
    expect(into("idle")).toEqual(["ended", "error"]);
    expect(canTransition("idle", "listening")).toBe(false);
    expect(canTransition("ended", "listening")).toBe(false);
  });

  it("classifies live and in-session phases", () => {
    expect(VOICE_SESSION_STATES.filter(isLive)).toEqual(["listening", "thinking", "speaking"]);
    expect(VOICE_SESSION_STATES.filter(isInSession)).toEqual(["connecting", "listening", "thinking", "speaking"]);
  });
});

describe("starting and ending a session", () => {
  it("starts in idle, connects, then follows the script phases", () => {
    expect(INITIAL_SESSION_STATE).toMatchObject({ status: "idle", beat: -1, paused: false, run: 0 });
    const connecting = run([{ type: "START" }]);
    expect(connecting).toMatchObject({ status: "connecting", beat: -1, run: 1 });
    const listening = transition(connecting, { type: "CONNECTED" }, PHASES);
    expect(listening).toMatchObject({ status: "listening", beat: 0 });
    const statuses = [listening.status];
    let state = listening;
    for (let i = 0; i < PHASES.length; i++) {
      state = transition(state, ADVANCE, PHASES);
      statuses.push(state.status);
    }
    expect(statuses).toEqual([...PHASES, "ended"]);
    expect(state).toMatchObject({ status: "ended", endReason: "completed", beat: PHASES.length });
  });

  it("ends early from any in-session phase and records that it was stopped", () => {
    for (const name of ["connecting", "listening", "thinking", "speaking", "paused (thinking)"]) {
      const ended = transition(STATES[name], { type: "END" }, PHASES);
      expect(ended, name).toMatchObject({ status: "ended", endReason: "stopped", paused: false });
    }
  });

  it("ends a session with an empty script as soon as it connects", () => {
    expect(run([{ type: "START" }, { type: "CONNECTED" }], [])).toMatchObject({ status: "ended", endReason: "completed" });
  });

  it("restarts from ended or error at the beginning of the script", () => {
    for (const name of ["ended (completed)", "ended (stopped)", "error"]) {
      const restarted = transition(STATES[name], { type: "RESTART" }, PHASES);
      expect(restarted, name).toMatchObject({ status: "connecting", beat: -1, endReason: null, errorMessage: null });
      expect(restarted.run, name).toBe(STATES[name].run + 1);
    }
  });

  it("resets to idle only when no session is running", () => {
    expect(transition(STATES["ended (completed)"], { type: "RESET" }, PHASES)).toEqual({ ...INITIAL_SESSION_STATE, run: 1 });
    expect(transition(STATES.error, { type: "RESET" }, PHASES).status).toBe("idle");
    expect(transition(STATES.listening, { type: "RESET" }, PHASES)).toBe(STATES.listening);
  });
});

describe("pause and resume", () => {
  it("pauses a live session without changing its phase, and ignores ADVANCE while paused", () => {
    const paused = transition(STATES.thinking, { type: "PAUSE" }, PHASES);
    expect(paused).toMatchObject({ status: "thinking", paused: true, beat: 1 });
    expect(transition(paused, ADVANCE, PHASES)).toBe(paused);
    const resumed = transition(paused, { type: "RESUME" }, PHASES);
    expect(resumed).toMatchObject({ status: "thinking", paused: false, beat: 1 });
    expect(transition(resumed, ADVANCE, PHASES)).toMatchObject({ status: "thinking", beat: 2 });
  });

  it("cannot pause before the conversation is live or after it ends", () => {
    for (const name of ["idle", "connecting", "ended (completed)", "error"]) {
      expect(transition(STATES[name], { type: "PAUSE" }, PHASES), name).toBe(STATES[name]);
    }
  });

  it("treats a second PAUSE or a RESUME without a pause as no-ops", () => {
    const paused = STATES["paused (thinking)"];
    expect(transition(paused, { type: "PAUSE" }, PHASES)).toBe(paused);
    expect(transition(STATES.listening, { type: "RESUME" }, PHASES)).toBe(STATES.listening);
  });
});

describe("simulated errors", () => {
  it("fails from connecting or a live phase with the given message", () => {
    for (const name of ["connecting", "listening", "thinking", "speaking", "paused (thinking)"]) {
      const failed = transition(STATES[name], { type: "FAIL", message: "Simulated drop" }, PHASES);
      expect(failed, name).toMatchObject({ status: "error", errorMessage: "Simulated drop", paused: false });
    }
  });

  it("cannot fail when no session is running, and END clears the error", () => {
    expect(transition(STATES.idle, { type: "FAIL", message: "x" }, PHASES)).toBe(STATES.idle);
    expect(transition(STATES["ended (completed)"], { type: "FAIL", message: "x" }, PHASES)).toBe(STATES["ended (completed)"]);
    expect(transition(STATES.error, { type: "END" }, PHASES)).toMatchObject({ status: "ended", errorMessage: null });
  });
});

describe("invalid transitions", () => {
  it("never changes phase outside the table, and returns the same object for rejected events", () => {
    for (const [name, state] of Object.entries(STATES)) {
      for (const event of ALL_EVENTS) {
        const next = transition(state, event, PHASES);
        if (next === state) continue;
        if (next.status !== state.status) {
          expect(canTransition(state.status, next.status), `${name} --${event.type}--> ${next.status}`).toBe(true);
        } else {
          // Same phase: only pause/resume or a step within a phase may change the state.
          expect(["PAUSE", "RESUME", "ADVANCE"], `${name} --${event.type}`).toContain(event.type);
        }
      }
    }
  });

  it("rejects specific nonsensical events", () => {
    expect(transition(STATES.listening, { type: "START" }, PHASES)).toBe(STATES.listening);
    expect(transition(STATES.idle, { type: "CONNECTED" }, PHASES)).toBe(STATES.idle);
    expect(transition(STATES.idle, ADVANCE, PHASES)).toBe(STATES.idle);
    expect(transition(STATES.connecting, ADVANCE, PHASES)).toBe(STATES.connecting);
    expect(transition(STATES.speaking, { type: "RESTART" }, PHASES)).toBe(STATES.speaking);
    expect(transition(STATES["ended (completed)"], { type: "END" }, PHASES)).toBe(STATES["ended (completed)"]);
    expect(transition(STATES["ended (completed)"], ADVANCE, PHASES)).toBe(STATES["ended (completed)"]);
  });
});
