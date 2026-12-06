/*
 * Push-to-talk press handling (pure).
 *
 * Two ways to use the talk button, both from mouse, touch or keyboard (Space or Enter):
 * - Hold: press, speak, release. A press longer than HOLD_THRESHOLD_MS sends on release.
 * - Tap: a short press starts a "latched" recording; the next press sends it. This is how
 *   screen-reader and switch users (whose activation is a single click) can talk at all.
 */

export const HOLD_THRESHOLD_MS = 350;

export type PressState =
  | { phase: "idle" }
  | { phase: "pressing"; since: number }
  | { phase: "latched" }
  /** A press that stopped a latched recording; its release does nothing. */
  | { phase: "stopping" };

export type PressInput = "down" | "up" | "cancel" | "click" | "reset";
export type PressAction = "start" | "stop" | "latch" | "none";

export const IDLE_PRESS: PressState = { phase: "idle" };

export function nextPress(state: PressState, input: PressInput, now: number): { state: PressState; action: PressAction } {
  switch (input) {
    case "down":
      if (state.phase === "idle") return { state: { phase: "pressing", since: now }, action: "start" };
      if (state.phase === "latched") return { state: { phase: "stopping" }, action: "stop" };
      return { state, action: "none" };
    case "up":
      if (state.phase === "pressing") {
        return now - state.since >= HOLD_THRESHOLD_MS
          ? { state: IDLE_PRESS, action: "stop" }
          : { state: { phase: "latched" }, action: "latch" };
      }
      if (state.phase === "stopping") return { state: IDLE_PRESS, action: "none" };
      return { state, action: "none" };
    case "click":
      // A click with no press before it (assistive technology): toggle.
      if (state.phase === "idle") return { state: { phase: "latched" }, action: "start" };
      if (state.phase === "latched") return { state: IDLE_PRESS, action: "stop" };
      return { state, action: "none" };
    case "cancel":
      // Pointer or focus lost mid-hold: send what was said rather than leave the mic open.
      // A tap-latched turn is unaffected (it ends with the next press, or at the time limit).
      if (state.phase === "pressing") return { state: IDLE_PRESS, action: "stop" };
      if (state.phase === "stopping") return { state: IDLE_PRESS, action: "none" };
      return { state, action: "none" };
    case "reset":
      return { state: IDLE_PRESS, action: "none" };
  }
}
