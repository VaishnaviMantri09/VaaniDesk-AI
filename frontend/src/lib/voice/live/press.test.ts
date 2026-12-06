import { describe, expect, it } from "vitest";

import { HOLD_THRESHOLD_MS, IDLE_PRESS, nextPress, type PressInput, type PressState } from "@/lib/voice/live/press";

/** Runs inputs at the given times and returns the actions taken. */
function actions(steps: [PressInput, number][], from: PressState = IDLE_PRESS) {
  let state = from;
  return steps.map(([input, at]) => {
    const next = nextPress(state, input, at);
    state = next.state;
    return next.action;
  });
}

describe("push-to-talk presses", () => {
  it("hold: starts on press, sends on release", () => {
    expect(actions([["down", 0], ["up", HOLD_THRESHOLD_MS + 500]])).toEqual(["start", "stop"]);
  });

  it("tap: a short press latches; the next press sends and its release does nothing", () => {
    expect(actions([["down", 0], ["up", 120], ["down", 3000], ["up", 3100]])).toEqual(["start", "latch", "stop", "none"]);
  });

  it("assistive click toggles", () => {
    expect(actions([["click", 0], ["click", 2000]])).toEqual(["start", "stop"]);
  });

  it("losing the pointer or focus mid-hold sends what was said", () => {
    expect(actions([["down", 0], ["cancel", 900]])).toEqual(["start", "stop"]);
  });

  it("losing focus does not end a latched turn", () => {
    expect(actions([["down", 0], ["up", 100], ["cancel", 500], ["down", 1000]])).toEqual(["start", "latch", "none", "stop"]);
  });

  it("ignores repeated presses while held, and stray releases", () => {
    expect(actions([["down", 0], ["down", 50], ["up", 1000], ["up", 1100]])).toEqual(["start", "none", "stop", "none"]);
  });

  it("reset returns to idle without acting", () => {
    expect(nextPress({ phase: "latched" }, "reset", 0)).toEqual({ state: IDLE_PRESS, action: "none" });
  });
});
