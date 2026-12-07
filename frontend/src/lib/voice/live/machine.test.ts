import { describe, expect, it } from "vitest";

import { describeLiveStatus, noticeText } from "@/lib/voice/live/copy";
import { RECORDED_STEPS } from "@/lib/voice/live/fixtures";
import {
  canAnswerPending,
  canSendText,
  canStart,
  canTalk,
  INITIAL_LIVE_STATE,
  liveReducer,
  type LiveEvent,
  type LiveState,
} from "@/lib/voice/live/machine";
import { CLOSE_CODES, parseServerMessage } from "@/lib/voice/live/protocol";

const run = (events: LiveEvent[], from: LiveState = INITIAL_LIVE_STATE) => events.reduce(liveReducer, from);
const server = (raw: Record<string, unknown>): LiveEvent => {
  const message = parseServerMessage(JSON.stringify(raw));
  if (!message) throw new Error(`fixture not understood: ${JSON.stringify(raw)}`);
  return { type: "SERVER", message };
};

const READY_OFFLINE = { type: "ready", session_id: "LIVE-TEST", mode: "offline", accepts: ["text"], max_session_seconds: 600, input_sample_rate: 16000, output_sample_rate: 24000 };
const READY_GEMINI = { ...READY_OFFLINE, mode: "gemini", accepts: ["audio", "text"] };
const OPEN_OFFLINE = run([{ type: "CONNECT" }, server(READY_OFFLINE)]);
const OPEN_GEMINI = run([{ type: "CONNECT" }, server(READY_GEMINI)]);

const PENDING = {
  type: "pending_action",
  action: {
    action_id: "ACT-AAAA0001",
    kind: "stock_update",
    readback: "Record stock received: 20 coils of Copper wire. Stock goes from 64 coils to 84 coils. Reason: delivery.",
    details: { product_id: "PRD-002", sku: "WC-CU25-90", product_name: "Copper wire", unit: "coil", adjustment: "received", quantity: 20, reason: "delivery", previous_qty: 64, resulting_qty: 84, status_before: "in-stock", status_after: "in-stock" },
    expires_at: "2026-12-05T19:57:44.115584+05:30",
  },
};
const WITH_PENDING = run([{ type: "TEXT_SENT" }, server(PENDING), server({ type: "turn_complete" })], OPEN_OFFLINE);

/** Replays the recorded offline session, adding the browser events that preceded each step. */
function replayRecorded(): LiveState[] {
  const states: LiveState[] = [];
  let state = run([{ type: "CONNECT" }]);
  for (const step of RECORDED_STEPS) {
    const send = step.send;
    if (send?.type === "text") state = liveReducer(state, { type: "TEXT_SENT" });
    if (send?.type === "confirm_action" || send?.type === "cancel_action") {
      state = liveReducer(state, { type: "ACTION_REQUESTED", actionId: send.action_id!, choice: send.type === "confirm_action" ? "confirm" : "cancel" });
    }
    if (send?.type === "end") state = liveReducer(state, { type: "END_REQUESTED" });
    for (const raw of step.receive) state = liveReducer(state, server(raw));
    states.push(state);
  }
  return states;
}

describe("the recorded offline session (four task flows)", () => {
  const states = replayRecorded();
  const [ready, stock, policy, proposed, confirmed, reorder, cancelled, report, yes, stale, audio, ended] = states;

  it("opens in offline mode, typed input only", () => {
    expect(ready.connection).toBe("open");
    expect(ready.session).toMatchObject({ mode: "offline", accepts: ["text"] });
    expect(canSendText(ready)).toBe(true);
    expect(canTalk(ready)).toBe(false);
    expect(describeLiveStatus(ready).title).toBe("Ready");
  });

  it("stock check: the user's words, the tool and the reply, in order, then the turn is done", () => {
    expect(stock.entries.map((e) => e.kind === "message" ? `${e.role}: ${e.text}` : `${e.kind}`)).toEqual([
      "user: stock of copper wire 2.5",
      "tool",
      expect.stringMatching(/^assistant: Copper wire 2\.5 .*64 coils available/),
    ]);
    expect(stock.awaitingReply).toBe(false);
    expect(describeLiveStatus(stock).title).toBe("Ready");
  });

  it("policy question: answered from the documents", () => {
    const last = policy.entries.at(-1);
    expect(last).toMatchObject({ kind: "message", role: "assistant", text: expect.stringContaining("Returns and replacement policy") });
  });

  it("stock update: shows the card and waits for confirmation", () => {
    expect(proposed.pending).toMatchObject({ kind: "stock_update", details: { quantity: 20, resultingQty: 84 } });
    expect(canAnswerPending(proposed)).toBe(true);
    expect(describeLiveStatus(proposed)).toMatchObject({ phase: "waiting", title: "Waiting for your confirmation" });
  });

  it("Confirm button: the card closes only on the backend's answer, which is recorded", () => {
    expect(confirmed.pending).toBeNull();
    expect(confirmed.pendingRequest).toBeNull();
    expect(confirmed.entries.at(-1)).toMatchObject({
      kind: "resolution",
      outcome: "executed",
      action: expect.objectContaining({ kind: "stock_update" }),
      result: expect.objectContaining({ recordId: "ADJ-0001", confirmedVia: "button" }),
    });
    expect(confirmed.notice).toMatchObject({ tone: "success", code: "action_executed" });
    expect(noticeText(confirmed.notice!)).toBe(
      "Copper wire 2.5 sq mm FR, 90 m coil: stock changed from 64 coils to 84 coils. Saved to the local demo store.",
    );
  });

  it("reorder, then Cancel: nothing saved", () => {
    expect(reorder.pending?.details).toMatchObject({ workflow: "reorder_request", quantity: 100 });
    expect(cancelled.pending).toBeNull();
    expect(cancelled.entries.at(-1)).toMatchObject({ kind: "resolution", outcome: "cancelled" });
    expect(noticeText(cancelled.notice!)).toBe("Cancelled. Nothing was changed.");
  });

  it("out-of-stock report, then a typed yes: executed through the backend's confirmation gate", () => {
    expect(report.pending?.details).toMatchObject({ workflow: "report_out_of_stock" });
    expect(yes.pending).toBeNull();
    const resolution = yes.entries.find((e) => e.kind === "resolution" && e.outcome === "executed" && e.result?.confirmedVia === "voice");
    expect(resolution).toMatchObject({ result: { recordId: "WF-0001", execution: "simulated" } });
  });

  it("a stale Confirm gets a plain-language notice", () => {
    expect(stale.notice).toMatchObject({ tone: "warning", code: "action_not_pending" });
  });

  it("audio in offline mode is explained, not shown as a raw error", () => {
    expect(audio.notice).toMatchObject({ code: "audio_not_supported" });
    expect(noticeText(audio.notice!)).toBe("Offline demo mode takes typed messages only. Type your request below.");
  });

  it("ends with the backend's reason", () => {
    expect(ended.endReason).toBe("client_ended");
    expect(describeLiveStatus(ended)).toMatchObject({ phase: "ended", title: "Conversation ended" });
    const closed = liveReducer(ended, { type: "CLOSED", code: CLOSE_CODES.normal });
    expect(closed.connection).toBe("closed");
    expect(closed.failure).toBeNull();
    expect(canStart(closed)).toBe(true);
  });
});

describe("transcript chunks (Gemini mode)", () => {
  it("joins chunks of one turn exactly as received, per role", () => {
    const state = run(
      [
        { type: "RECORDING_STARTED" },
        { type: "RECORDING_STOPPED", sent: true },
        server({ type: "transcript", role: "user", text: "How many" }),
        server({ type: "transcript", role: "user", text: " LED bulbs?" }),
        server({ type: "transcript", role: "assistant", text: "We have" }),
        server({ type: "transcript", role: "assistant", text: " 120 boxes." }),
        server({ type: "turn_complete" }),
      ],
      OPEN_GEMINI,
    );
    expect(state.entries).toMatchObject([
      { kind: "message", role: "user", text: "How many LED bulbs?" },
      { kind: "message", role: "assistant", text: "We have 120 boxes." },
    ]);
  });

  it("keeps late user transcription above the reply of its turn", () => {
    const state = run(
      [
        { type: "RECORDING_STARTED" },
        { type: "RECORDING_STOPPED", sent: true },
        server({ type: "tool", name: "check_product_stock", outcome: "found" }),
        server({ type: "transcript", role: "assistant", text: "Sixty-four coils." }),
        server({ type: "transcript", role: "user", text: "copper wire stock" }),
      ],
      OPEN_GEMINI,
    );
    expect(state.entries.map((e) => e.kind === "message" ? e.role : e.kind)).toEqual(["user", "tool", "assistant"]);
  });

  it("starts new entries for the next turn", () => {
    const first = run([{ type: "TEXT_SENT" }, server({ type: "transcript", role: "user", text: "hi" }), server({ type: "transcript", role: "assistant", text: "Hello." }), server({ type: "turn_complete" })], OPEN_GEMINI);
    const second = run([{ type: "TEXT_SENT" }, server({ type: "transcript", role: "user", text: "again" }), server({ type: "transcript", role: "assistant", text: "Yes?" })], first);
    expect(second.entries.filter((e) => e.kind === "message")).toHaveLength(4);
  });

  it("ignores empty chunks", () => {
    expect(liveReducer(OPEN_GEMINI, server({ type: "transcript", role: "assistant", text: "" })).entries).toHaveLength(0);
  });
});

describe("recording and processing states", () => {
  it("goes listening → working → speaking → your turn", () => {
    const listening = run([{ type: "MIC_REQUESTED" }, { type: "RECORDING_STARTED" }, { type: "MIC_READY" }], OPEN_GEMINI);
    expect(describeLiveStatus(listening)).toMatchObject({ phase: "listening", title: "Listening...", detail: "Release the microphone to send." });
    const latched = liveReducer(listening, { type: "RECORDING_LATCHED" });
    expect(describeLiveStatus(latched).detail).toBe("Tap the microphone again when done.");
    const working = liveReducer(latched, { type: "RECORDING_STOPPED", sent: true });
    expect(describeLiveStatus(working)).toMatchObject({ phase: "thinking", title: "Thinking..." });
    expect(canTalk(working)).toBe(false);
    expect(canSendText(working)).toBe(false);
    const speaking = liveReducer(working, { type: "PLAYBACK", playing: true });
    expect(describeLiveStatus(speaking).phase).toBe("speaking");
    expect(canTalk(speaking)).toBe(true); // barge in
    const done = run([server({ type: "turn_complete" }), { type: "PLAYBACK", playing: false }], speaking);
    expect(describeLiveStatus(done).phase).toBe("ready");
  });

  it("asks for the microphone before listening", () => {
    const asking = run([{ type: "RECORDING_STARTED" }, { type: "MIC_REQUESTED" }], OPEN_GEMINI);
    expect(describeLiveStatus(asking).title).toBe("Allow microphone access");
  });

  it("explains a press that recorded nothing", () => {
    const state = run([{ type: "RECORDING_STARTED" }, { type: "RECORDING_STOPPED", sent: false }], OPEN_GEMINI);
    expect(state.awaitingReply).toBe(false);
    expect(state.notice?.code).toBe("nothing_recorded");
  });

  it("marks a slow reply and lets the user try again", () => {
    const slow = run([{ type: "TEXT_SENT" }, { type: "REPLY_SLOW" }], OPEN_GEMINI);
    expect(describeLiveStatus(slow).title).toBe("Still thinking...");
    expect(canSendText(slow)).toBe(true);
    expect(canTalk(slow)).toBe(true);
    // Any progress clears it.
    expect(liveReducer(slow, server({ type: "transcript", role: "assistant", text: "One moment" })).replySlow).toBe(false);
  });

  it("does not mark a finished reply as slow", () => {
    expect(liveReducer(OPEN_GEMINI, { type: "REPLY_SLOW" }).replySlow).toBe(false);
  });

  it("explains the 30-second limit", () => {
    const fromServer = run([{ type: "RECORDING_STARTED" }, server({ type: "error", code: "audio_too_long", message: "x" })], OPEN_GEMINI);
    expect(fromServer.recording).toBeNull();
    expect(fromServer.awaitingReply).toBe(true);
    expect(fromServer.notice?.code).toBe("audio_too_long");
    const local = run([{ type: "RECORDING_STARTED" }, { type: "RECORDING_STOPPED", sent: true }, { type: "RECORDING_LIMIT" }], OPEN_GEMINI);
    expect(local.notice?.code).toBe("audio_too_long");
  });

  it("stops playback state on `interrupted`", () => {
    const state = run([{ type: "PLAYBACK", playing: true }, server({ type: "interrupted" })], OPEN_GEMINI);
    expect(state.speaking).toBe(false);
  });
});

describe("microphone problems", () => {
  it.each([
    ["permission_denied", "blocked"],
    ["no_microphone", "unknown"],
    ["mic_busy", "unknown"],
    ["unsupported", "unknown"],
    ["mic_failed", "unknown"],
  ] as const)("%s stops recording and explains (mic %s)", (problem, micStatus) => {
    const state = run([{ type: "RECORDING_STARTED" }, { type: "MIC_REQUESTED" }, { type: "MIC_FAILED", problem }], OPEN_GEMINI);
    expect(state.recording).toBeNull();
    expect(state.micStatus).toBe(micStatus);
    expect(state.notice).toMatchObject({ tone: "error", code: problem });
    expect(noticeText(state.notice!)).toMatch(/type/i); // Always offers typing instead.
  });

  it("remembers a blocked microphone across sessions", () => {
    const blocked = run([{ type: "MIC_FAILED", problem: "permission_denied" }, { type: "CLOSED", code: 1000 }], OPEN_GEMINI);
    expect(liveReducer(blocked, { type: "CONNECT" }).micStatus).toBe("blocked");
  });
});

describe("confirmation gate", () => {
  it("Confirm marks the request as sent but keeps the card until the backend answers", () => {
    const state = liveReducer(WITH_PENDING, { type: "ACTION_REQUESTED", actionId: "ACT-AAAA0001", choice: "confirm" });
    expect(state.pending?.actionId).toBe("ACT-AAAA0001");
    expect(state.pendingRequest).toEqual({ actionId: "ACT-AAAA0001", choice: "confirm" });
    expect(canAnswerPending(state)).toBe(false); // no double submit
    expect(describeLiveStatus(state).title).toBe("Saving...");
  });

  it("ignores Confirm for an action that is not on the card", () => {
    expect(liveReducer(WITH_PENDING, { type: "ACTION_REQUESTED", actionId: "ACT-OTHER", choice: "confirm" })).toBe(WITH_PENDING);
    expect(liveReducer(OPEN_OFFLINE, { type: "ACTION_REQUESTED", actionId: "ACT-AAAA0001", choice: "confirm" })).toBe(OPEN_OFFLINE);
  });

  it("the assistant's words never resolve the card", () => {
    const state = run(
      [{ type: "TEXT_SENT" }, server({ type: "transcript", role: "assistant", text: "Done! I have saved it." }), server({ type: "turn_complete" })],
      WITH_PENDING,
    );
    expect(state.pending?.actionId).toBe("ACT-AAAA0001");
  });

  it("an unanswered request frees the buttons again, but keeps the card", () => {
    const state = run([{ type: "ACTION_REQUESTED", actionId: "ACT-AAAA0001", choice: "confirm" }, { type: "ACTION_REQUEST_TIMEOUT" }], WITH_PENDING);
    expect(state.pending?.actionId).toBe("ACT-AAAA0001");
    expect(state.pendingRequest).toBeNull();
    expect(state.notice?.code).toBe("action_no_answer");
  });

  it("action_not_pending after Confirm clears that stale card", () => {
    const state = run([{ type: "ACTION_REQUESTED", actionId: "ACT-AAAA0001", choice: "confirm" }, server({ type: "error", code: "action_not_pending", message: "x" })], WITH_PENDING);
    expect(state.pending).toBeNull();
    expect(state.pendingRequest).toBeNull();
  });

  it.each([
    ["expired", { outcome: "expired", action_id: "ACT-AAAA0001" }, "warning"],
    ["failed", { outcome: "failed", action_id: "ACT-AAAA0001", reasons: ["Stock cannot go below zero."] }, "error"],
  ] as const)("%s: the card closes and the outcome is explained", (outcome, result, tone) => {
    const state = liveReducer(WITH_PENDING, server({ type: "action_resolved", action_id: "ACT-AAAA0001", outcome, result }));
    expect(state.pending).toBeNull();
    expect(state.notice?.tone).toBe(tone);
    expect(state.entries.at(-1)).toMatchObject({ kind: "resolution", outcome });
    if (outcome === "failed") expect(noticeText(state.notice!)).toContain("Stock cannot go below zero.");
  });

  it("a newer proposal replaces the card (superseded)", () => {
    const newer = { ...PENDING, action: { ...PENDING.action, action_id: "ACT-AAAA0002" } };
    const state = run([server({ type: "action_resolved", action_id: "ACT-AAAA0001", outcome: "superseded", result: null }), server(newer)], WITH_PENDING);
    expect(state.pending?.actionId).toBe("ACT-AAAA0002");
    expect(state.entries.some((e) => e.kind === "resolution" && e.outcome === "superseded")).toBe(true);
  });

  it("a dropped connection clears the card and says nothing was saved", () => {
    const state = liveReducer(WITH_PENDING, { type: "CLOSED", code: 1006 });
    expect(state.pending).toBeNull();
    expect(state.failure).toBe("connection_lost");
    expect(state.entries.at(-1)).toMatchObject({ kind: "notice", code: "pending_dropped" });
  });
});

describe("connection outcomes", () => {
  it.each([
    ["disabled", CLOSE_CODES.disabled, "Live voice is turned off"],
    ["busy", CLOSE_CODES.busy, "Another session is active"],
    ["limit_reached", CLOSE_CODES.limitReached, "Voice session limit reached"],
    ["model_unavailable", CLOSE_CODES.modelUnavailable, "Assistant unavailable. Try again."],
  ] as const)("refused as %s: explained in the page's own words", (code, closeCode, title) => {
    const state = run([{ type: "CONNECT" }, server({ type: "error", code, message: "Could not open a Gemini Live session (DefaultCredentialsError)." }), { type: "CLOSED", code: closeCode }]);
    expect(state.connection).toBe("closed");
    expect(state.failure).toBe(code);
    const status = describeLiveStatus(state);
    expect(status.title).toBe(title);
    expect(`${status.title} ${status.detail}`).not.toContain("DefaultCredentialsError");
  });

  it("maps the close code when no error message arrived", () => {
    expect(run([{ type: "CONNECT" }, { type: "CLOSED", code: CLOSE_CODES.busy }]).failure).toBe("busy");
    expect(run([{ type: "CONNECT" }, { type: "CLOSED", code: CLOSE_CODES.limitReached }]).failure).toBe("limit_reached");
    expect(run([{ type: "CONNECT" }, { type: "CLOSED", code: 1006 }]).failure).toBe("unreachable");
    expect(run([{ type: "CONNECT" }, { type: "CLOSED", code: CLOSE_CODES.policy }]).failure).toBe("unreachable");
  });

  it("times out waiting for `ready`", () => {
    const state = run([{ type: "CONNECT" }, { type: "CONNECT_TIMEOUT" }, { type: "CLOSED", code: 1000 }]);
    expect(state.failure).toBe("timeout");
    expect(describeLiveStatus(state).title).toBe("Connection timed out. Try again.");
  });

  it("reports a drop mid-session as lost (and never reconnects by itself)", () => {
    const state = liveReducer(OPEN_GEMINI, { type: "CLOSED", code: 1006 });
    expect(state.failure).toBe("connection_lost");
    expect(state.connection).toBe("closed");
    expect(describeLiveStatus(state).detail).toContain("Nothing waiting for confirmation was saved");
  });

  it("treats a user-ended session that closed without `ended` as ended, not lost", () => {
    const state = run([{ type: "END_REQUESTED" }, { type: "CLOSED", code: 1000 }], OPEN_OFFLINE);
    expect(state.failure).toBeNull();
    expect(state.endReason).toBe("client_ended");
    const cancelled = run([{ type: "CONNECT" }, { type: "END_REQUESTED" }, { type: "CLOSED", code: 1000 }]);
    expect(cancelled.failure).toBeNull();
  });

  it.each([
    ["time_limit", "Session time limit reached", "after 10 min"],
    ["turn_limit", "Turn limit reached", "Start a new conversation"],
    ["model_closed", "Conversation ended", "Start a new conversation"],
    ["model_error", "Assistant stopped. Try again.", "Start a new conversation"],
  ])("explains the end reason %s", (reason, title, detail) => {
    const state = liveReducer(OPEN_GEMINI, server({ type: "ended", reason }));
    expect(describeLiveStatus(state)).toMatchObject({ phase: "ended", title, detail: expect.stringContaining(detail) });
  });

  it("reports unsupported browsers and a bad API URL before connecting", () => {
    expect(describeLiveStatus(liveReducer(INITIAL_LIVE_STATE, { type: "CONNECT_FAILED", failure: "unsupported" })).phase).toBe("error");
    expect(describeLiveStatus(liveReducer(INITIAL_LIVE_STATE, { type: "CONNECT_FAILED", failure: "invalid_url" })).title).toBe("Assistant isn't configured");
  });

  it("other rejected messages get a generic notice, never the backend's text", () => {
    const state = liveReducer(OPEN_OFFLINE, server({ type: "error", code: "invalid_message", message: "pydantic ValidationError at line 3" }));
    expect(noticeText(state.notice!)).toBe("That message couldn't be processed. Please try again.");
  });

  it("ignores messages from a closed session, and `ready` when not connecting", () => {
    const closed = liveReducer(OPEN_GEMINI, { type: "CLOSED", code: 1006 });
    expect(liveReducer(closed, server({ type: "transcript", role: "assistant", text: "late" }))).toBe(closed);
    expect(liveReducer(OPEN_GEMINI, server(READY_OFFLINE))).toBe(OPEN_GEMINI);
  });

  it("a new session starts with a clean transcript but keeps the mute choice", () => {
    const old = run([{ type: "SOUND", status: "muted" }, { type: "TEXT_SENT" }, server({ type: "transcript", role: "user", text: "hi" }), { type: "CLOSED", code: 1006 }], OPEN_GEMINI);
    const fresh = liveReducer(old, { type: "CONNECT" });
    expect(fresh.entries).toEqual([]);
    expect(fresh.sound).toBe("muted");
    expect(fresh.failure).toBeNull();
    expect(fresh.connection).toBe("connecting");
  });
});

describe("sound", () => {
  it("explains blocked and failed playback, and keeps the transcript", () => {
    expect(liveReducer(OPEN_GEMINI, { type: "SOUND", status: "blocked" }).notice?.code).toBe("sound_blocked");
    const failed = run([{ type: "PLAYBACK", playing: true }, { type: "SOUND", status: "failed" }], OPEN_GEMINI);
    expect(failed.notice?.code).toBe("sound_failed");
    expect(failed.speaking).toBe(false);
  });
});
