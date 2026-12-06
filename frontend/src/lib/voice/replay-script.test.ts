import { describe, expect, it } from "vitest";

import { listSessions } from "@/lib/data/assistant";
import {
  buildReplayScript,
  frameAt,
  REPLAY_TIMING,
  replayDurationMs,
  type ScriptMessage,
  stageStatuses,
} from "@/lib/voice/replay-script";
import { canTransition, INITIAL_SESSION_STATE, transition } from "@/lib/voice/session-machine";

const MESSAGES: ScriptMessage[] = [
  { role: "user", text: "Stock?", action: null },
  { role: "assistant", text: "Out of stock.", action: { kind: "stock-lookup" } },
  { role: "user", text: "Thanks", action: null },
  { role: "assistant", text: "You're welcome.", action: null },
];
const SCRIPT = buildReplayScript(MESSAGES);

describe("buildReplayScript", () => {
  it("turns each message into speak / understand / process / verify / respond steps", () => {
    expect(SCRIPT.map((b) => [b.stage, b.phase, b.messageIndex])).toEqual([
      ["speak", "listening", 0],
      ["understand", "thinking", 1],
      ["process", "thinking", 1],
      ["verify", "thinking", 1],
      ["respond", "speaking", 1],
      ["speak", "listening", 2],
      ["understand", "thinking", 3],
      ["respond", "speaking", 3], // no action: no process / verify
    ]);
  });

  it("scales speaking time with message length within fixed bounds", () => {
    const t = REPLAY_TIMING;
    expect(SCRIPT[0].durationMs).toBe(t.speakBaseMs + t.speakPerCharMs * "Stock?".length);
    const [long] = buildReplayScript([{ role: "user", text: "x".repeat(1000), action: null }]);
    expect(long.durationMs).toBe(t.speakMaxMs);
    expect(replayDurationMs(SCRIPT)).toBe(t.connectMs + SCRIPT.reduce((sum, b) => sum + b.durationMs, 0));
  });

  it("is deterministic", () => {
    expect(buildReplayScript(MESSAGES)).toEqual(SCRIPT);
  });
});

describe("frameAt", () => {
  it("reveals the transcript step by step", () => {
    const frames = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8].map((beat) => frameAt(SCRIPT, beat, MESSAGES.length));
    expect(frames.map((f) => f.visible)).toEqual([
      [], // before start
      [], // user 0 speaking
      [0], // understand
      [0], // process
      [0], // verify
      [0, 1], // assistant 1 responds
      [0, 1], // user 2 speaking
      [0, 1, 2],
      [0, 1, 2, 3],
      [0, 1, 2, 3], // complete
    ]);
    expect(frames.map((f) => f.speakingIndex)).toEqual([null, 0, null, null, null, null, 2, null, null, null]);
    expect(frames.map((f) => f.actions[1])).toEqual([
      "hidden", "hidden", "hidden", "running", "verifying", "done", "done", "done", "done", "done",
    ]);
    expect(frames.map((f) => f.stage)).toEqual([
      null, "speak", "understand", "process", "verify", "respond", "speak", "understand", "respond", null,
    ]);
  });
});

describe("stageStatuses", () => {
  it("is all upcoming before the session starts", () => {
    expect(Object.values(stageStatuses(SCRIPT, -1))).toEqual(["upcoming", "upcoming", "upcoming", "upcoming", "upcoming"]);
  });

  it("tracks the current turn, including steps a turn skips", () => {
    expect(stageStatuses(SCRIPT, 2)).toEqual({ speak: "done", understand: "done", process: "current", verify: "upcoming", respond: "upcoming" });
    expect(stageStatuses(SCRIPT, 5)).toEqual({ speak: "current", understand: "upcoming", process: "upcoming", verify: "upcoming", respond: "upcoming" });
    expect(stageStatuses(SCRIPT, 7)).toEqual({ speak: "done", understand: "done", process: "skipped", verify: "skipped", respond: "current" });
    expect(stageStatuses(SCRIPT, SCRIPT.length)).toEqual({ speak: "done", understand: "done", process: "skipped", verify: "skipped", respond: "done" });
  });
});

describe("every recorded sample conversation", async () => {
  const sessions = await listSessions();

  it.each(sessions.map((s) => [s.id, s] as const))("%s replays to completion through allowed transitions only", (_id, session) => {
    const script = buildReplayScript(session.messages);
    const phases = script.map((b) => b.phase);

    let state = transition(INITIAL_SESSION_STATE, { type: "START" }, phases);
    state = transition(state, { type: "CONNECTED" }, phases);
    const seen = ["connecting", state.status];
    while (state.status !== "ended") {
      const next = transition(state, { type: "ADVANCE" }, phases);
      expect(next, "replay must always make progress").not.toBe(state);
      expect(canTransition(state.status, next.status)).toBe(true);
      seen.push(next.status);
      state = next;
    }
    expect(seen.at(-1)).toBe("ended");
    expect(state.endReason).toBe("completed");

    const final = frameAt(script, state.beat, session.messages.length);
    expect(final.visible).toEqual(session.messages.map((_, i) => i));
    expect(Object.values(final.actions).every((p) => p === "done")).toBe(true);
    expect(Object.keys(final.actions).length).toBe(session.messages.filter((m) => m.action).length);
  });
});
