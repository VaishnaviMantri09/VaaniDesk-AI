"use client";

import { useEffect, useReducer, useState, useSyncExternalStore } from "react";

import { browserDeps, LiveController } from "@/lib/voice/live/controller";
import { INITIAL_LIVE_STATE, liveReducer } from "@/lib/voice/live/machine";
import { detectLiveSupport, type LiveSupport } from "@/lib/voice/live/microphone";
import type { PressInput } from "@/lib/voice/live/press";
import { DEFAULT_LIVE_LANGUAGE, type LiveLanguage } from "@/lib/voice/live/protocol";

/** A reply slower than this shows "Still working on it…" (and allows another try). */
export const REPLY_SLOW_MS = 15_000;
/** Confirm/Cancel without an answer for this long shows a notice; the card stays. */
export const ACTION_ANSWER_MS = 10_000;

const subscribeNever = () => () => {};
let cachedSupport: LiveSupport | null = null;
const clientSupport = () =>
  (cachedSupport ??= detectLiveSupport(window as unknown as Parameters<typeof detectLiveSupport>[0]));
/** On the server the browser's abilities are unknown; the first client render fills them in. */
const serverSupport = () => null;

/**
 * The live assistant session for one page: reducer state plus the controller that owns the
 * WebSocket, microphone and reply player. Nothing starts until `start()` (a click).
 */
export function useLiveAssistant(socketUrl: string | null) {
  const [state, dispatch] = useReducer(liveReducer, INITIAL_LIVE_STATE);
  const [level, setLevel] = useState(0);
  // The reply language for the next session (Marathi, Hindi or English). A running session keeps
  // the language it was opened with; the selector is locked until it ends.
  const [language, setLanguage] = useState<LiveLanguage>(DEFAULT_LIVE_LANGUAGE);
  const support = useSyncExternalStore(subscribeNever, clientSupport, serverSupport);
  const [controller] = useState(() => new LiveController(socketUrl, dispatch, setLevel, browserDeps()));

  useEffect(() => {
    controller.sync(state);
  }, [controller, state]);

  // Leaving the page closes the socket (the backend cancels anything unconfirmed), releases the
  // microphone and stops sound. Re-running after a cleanup (React's development checks) is safe.
  useEffect(() => () => controller.dispose(), [controller]);

  const { awaitingReply, replySlow, activity, pendingRequest } = state;
  useEffect(() => {
    if (!awaitingReply || replySlow) return;
    const timer = window.setTimeout(() => dispatch({ type: "REPLY_SLOW" }), REPLY_SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [awaitingReply, replySlow, activity]);

  useEffect(() => {
    if (pendingRequest === null) return;
    const timer = window.setTimeout(() => dispatch({ type: "ACTION_REQUEST_TIMEOUT" }), ACTION_ANSWER_MS);
    return () => window.clearTimeout(timer);
  }, [pendingRequest]);

  return {
    state,
    support,
    level,
    language,
    setLanguage,
    start: () => controller.start({ language }),
    /** The "Start billed Gemini session" button (honoured only after the backend asked). */
    startBilled: () => controller.start({ acceptBilling: true, language }),
    end: () => controller.end(),
    sendText: (text: string) => controller.sendText(text),
    pressInput: (input: PressInput) => controller.pressInput(input),
    confirm: (actionId: string) => controller.confirm(actionId),
    cancel: (actionId: string) => controller.cancel(actionId),
    requestHandoff: () => controller.requestHandoff(),
    setMuted: (muted: boolean) => controller.setMuted(muted),
    enableSound: () => controller.enableSound(),
    dismissNotice: () => dispatch({ type: "DISMISS_NOTICE" }),
  };
}

export type LiveAssistantApi = ReturnType<typeof useLiveAssistant>;
