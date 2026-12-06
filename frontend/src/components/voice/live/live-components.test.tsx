import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LiveAssistantView } from "@/components/voice/live/live-assistant-view";
import { ASSISTANT_EXAMPLES, EMPTY_CONVERSATION_COPY } from "@/components/voice/live/live-transcript";
import { RECORDED_MESSAGES, RECORDED_STEPS } from "@/lib/voice/live/fixtures";
import { INITIAL_LIVE_STATE, liveReducer, type LiveEvent, type LiveState } from "@/lib/voice/live/machine";
import type { LiveSupport } from "@/lib/voice/live/microphone";
import { type LiveLanguage, parseServerMessage } from "@/lib/voice/live/protocol";

const FULL_SUPPORT: LiveSupport = {
  websocket: true,
  microphone: true,
  audioOutput: true,
};
const noop = () => {};

const server = (raw: Record<string, unknown>): LiveEvent => ({
  type: "SERVER",
  message: parseServerMessage(JSON.stringify(raw))!,
});
const run = (events: LiveEvent[], from: LiveState = INITIAL_LIVE_STATE) => events.reduce(liveReducer, from);

const READY = {
  type: "ready",
  session_id: "LIVE-TEST0001",
  max_session_seconds: 600,
  input_sample_rate: 16000,
  output_sample_rate: 24000,
};
const OFFLINE = run([{ type: "CONNECT" }, server({ ...READY, mode: "offline", accepts: ["text"] })]);
const GEMINI = run([
  { type: "CONNECT" },
  server({ ...READY, mode: "gemini", accepts: ["audio", "text"] }),
  { type: "SOUND", status: "on" },
]);

const RECORDED = RECORDED_MESSAGES;
const firstPending = RECORDED.findIndex((m) => m.type === "pending_action");
const PENDING_STATE = run([{ type: "TEXT_SENT" }, ...RECORDED.slice(1, firstPending + 3).map(server)], OFFLINE);
const ACTION_ID = PENDING_STATE.pending!.actionId;

function render(
  state: LiveState,
  support: LiveSupport | null = FULL_SUPPORT,
  level = 0,
  language: LiveLanguage = "en-IN",
  initialDraft = "",
) {
  return renderMarkup(
    <LiveAssistantView
      state={state}
      support={support}
      level={level}
      language={language}
      initialPrompt={initialDraft}
      onLanguageChange={noop}
      onStart={noop}
      onStartBilled={noop}
      onEnd={noop}
      onSend={() => true}
      onPress={noop}
      onConfirm={noop}
      onCancel={noop}
      onRequestHandoff={noop}
      onToggleMute={noop}
      onEnableSound={noop}
      onDismissNotice={noop}
    />,
  );
}

const renderMarkup = (element: React.ReactElement) => renderToStaticMarkup(element).replace(/<!-- -->/g, "");
const tag = (html: string, attribute: string, element = "button") =>
  html.match(new RegExp(`<${element}[^>]*${attribute}[^>]*>`))?.[0] ?? "";
const statusText = (html: string) =>
  (html.match(/<p role="status"[^>]*>(.*?)<\/p>/)?.[1] ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const esc = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

describe("before a session", () => {
  const html = render(INITIAL_LIVE_STATE);

  it("offers Start talking and does not connect or record automatically", () => {
    expect(tag(html, 'data-control="start-session"')).not.toContain('aria-disabled="true"');
    expect(html).toContain("Start talking");
    expect(statusText(html)).toBe("Ready to help");
    expect(tag(html, 'data-control="push-to-talk"')).toBe("");
  });

  it("never offers the billed start before the backend has asked", () => {
    expect(tag(html, 'data-control="start-billed-session"')).toBe("");
  });

  it("shows clickable example commands and no technical details panel", () => {
    for (const example of ASSISTANT_EXAMPLES) {
      expect(html).toContain(`data-demo-task="${example.id}"`);
    }
    expect(html).not.toContain("data-diagnostics");
  });

  it("shows the empty conversation text and examples in the chosen language", () => {
    for (const language of ["mr-IN", "hi-IN", "en-IN"] as const) {
      const html = render(INITIAL_LIVE_STATE, FULL_SUPPORT, 0, language);
      const copy = EMPTY_CONVERSATION_COPY[language];
      expect(html).toContain(copy.start);
      expect(html).toContain(copy.intro);
      expect(html).toContain(copy.tryAsking);
      for (const example of ASSISTANT_EXAMPLES) expect(html).toContain(copy.examples[example.id]);
    }
    const marathi = render(INITIAL_LIVE_STATE, FULL_SUPPORT, 0, "mr-IN");
    expect(marathi).toContain("आपल्याकडे किती सीलिंग फॅन आहेत?");
    expect(marathi).not.toContain("Try asking");
    expect(marathi).not.toContain("How many ceiling fans do we have?");
    expect(render(INITIAL_LIVE_STATE, FULL_SUPPORT, 0, "hi-IN")).toContain("हमारे पास कितने सीलिंग फैन हैं?");
  });

  it("prefills the text input when initialDraft is provided", () => {
    const prefilled = render(INITIAL_LIVE_STATE, FULL_SUPPORT, 0, "en-IN", "How many ceiling fans do we have?");
    expect(prefilled).toContain('value="How many ceiling fans do we have?"');
  });

  it("explains a browser that cannot record audio", () => {
    const unsupported = render(INITIAL_LIVE_STATE, {
      websocket: true,
      microphone: false,
      audioOutput: true,
    });
    expect(unsupported).toContain("Microphone isn&#x27;t available in this browser. You can still type below.");
  });

  it("renders cleanly on the server with no browser support object yet", () => {
    expect(() => render(INITIAL_LIVE_STATE, null)).not.toThrow();
  });
});

describe("connection status and modes", () => {
  it("shows Connecting... with a Cancel button", () => {
    const html = render(run([{ type: "CONNECT" }]));
    expect(statusText(html)).toBe("Connecting...");
    expect(tag(html, 'data-control="end-session"')).not.toBe("");
  });

  it("offline demo session: clear demo pill and banner, typed input ready", () => {
    const html = render(OFFLINE);
    expect(html).toContain(">Demo mode<");
    // The connection status next to the mode badge is for screen readers only, not shown.
    expect(html).toContain('<p role="status" data-live-status="" class="sr-only">');
    expect(html).not.toContain("data-offline-stand-in");
    expect(tag(html, 'data-control="push-to-talk"')).toBe("");
    expect(tag(html, 'data-control="end-session"')).not.toBe("");
  });

  it("Gemini session: push-to-talk ready, billed indicator, sound control", () => {
    const html = render(GEMINI);
    expect(html).toContain(">Gemini Live<");
    expect(html).not.toContain("data-billed-session");
    const talk = tag(html, 'data-control="push-to-talk"');
    expect(talk).toContain('aria-pressed="false"');
    expect(talk).not.toContain('aria-disabled="true"');
    expect(tag(html, 'data-control="mute"')).toContain('aria-pressed="false"');
  });

  it("local audio test session: clearly labelled as local testing, never as Gemini", () => {
    const state = run([
      { type: "CONNECT" },
      server({ ...READY, mode: "fake_audio", accepts: ["audio", "text"] }),
      { type: "SOUND", status: "on" },
    ]);
    const html = render(state);
    expect(html).toContain('data-live-mode="fake_audio"');
    expect(html).toContain("Local audio test");
    expect(html).not.toContain("data-local-audio-test");
    expect(html).not.toContain(">Gemini Live<");
  });

  describe("billing confirmation guard", () => {
    const refused = run([
      { type: "CONNECT" },
      server({
        type: "error",
        code: "billing_not_accepted",
        message: "SECRET-INTERNAL-DETAIL",
      }),
      { type: "CLOSED", code: 4402 },
    ]);
    const html = render(refused);

    it("asks explicitly before starting a billed Gemini session and never leaks internal error details", () => {
      expect(statusText(html)).toBe("Gemini voice is ready");
      expect(html.split("Gemini voice is ready").length - 1).toBe(1); // header only, not repeated
      expect(html).toContain("Start Gemini session");
      expect(html).not.toMatch(/>[^<]*bill[^<]*</i); // no billing wording in visible text
      expect(tag(html, 'data-control="start-session"')).toBe("");
      expect(tag(html, 'data-control="start-billed-session"')).toContain('data-armed="false"');
      expect(tag(html, 'data-control="start-billed-session"')).toContain('aria-disabled="true"');
      expect(html).not.toContain("SECRET-INTERNAL-DETAIL");
    });
  });

  it("connection lost mid-session uses plain wording", () => {
    const html = render(liveReducer(GEMINI, { type: "CLOSED", code: 1006 }));
    expect(statusText(html)).toBe("Connection lost. Try again.");
    expect(html).toContain("data-session-end");
  });
});

describe("voice states: listening, thinking, speaking", () => {
  it("Listening... while holding push-to-talk", () => {
    const state = run([{ type: "RECORDING_STARTED" }, { type: "MIC_REQUESTED" }, { type: "MIC_READY" }], GEMINI);
    const html = render(state, FULL_SUPPORT, 0.8);
    expect(tag(html, 'data-control="push-to-talk"')).toContain('aria-pressed="true"');
    expect(statusText(html)).toBe("Listening...");
    expect(html).toContain("Release to send");
    expect(html).toContain('data-placeholder="user"');
  });

  it("Thinking... while waiting for the assistant reply", () => {
    const html = render(run([{ type: "RECORDING_STARTED" }, { type: "RECORDING_STOPPED", sent: true }], GEMINI));
    expect(statusText(html)).toBe("Thinking...");
    expect(html).toContain('data-placeholder="assistant"');
    expect(tag(html, 'data-control="push-to-talk"')).toContain('aria-disabled="true"');
  });

  it("Speaking... during playback", () => {
    const html = render(run([{ type: "PLAYBACK", playing: true }], GEMINI));
    expect(statusText(html)).toBe("Speaking...");
  });

  it("microphone permission denial shows an accessible alert with a dismiss button", () => {
    const html = render(run([{ type: "RECORDING_STARTED" }, { type: "MIC_FAILED", problem: "permission_denied" }], GEMINI));
    expect(html).toMatch(/<div role="alert"[^>]*data-notice="permission_denied"/);
    expect(html).toContain("Microphone access is blocked.");
    expect(html).toContain("Dismiss message");
  });
});

describe("conversation transcript and diagnostics separation", () => {
  it("shows clean messages without exposing raw tool names", () => {
    const stockTurn = RECORDED.slice(1, 5).map(server);
    const html = render(run([{ type: "TEXT_SENT" }, ...stockTurn], OFFLINE));
    const mainChat = html;

    expect(mainChat).toMatch(/data-message-role="user"[\s\S]*stock of copper wire 2\.5/);
    expect(mainChat).toMatch(/data-message-role="assistant"[\s\S]*64 coils available/);
    expect(mainChat).not.toContain("check_product_stock");
    expect(mainChat).not.toContain("as transcribed by the backend");
  });
});

describe("confirmation card", () => {
  const html = render(PENDING_STATE);
  const card = html.slice(html.indexOf(`data-pending-action="${ACTION_ID}"`));

  it("shows a concise summary with obvious Confirm and Cancel buttons", () => {
    expect(statusText(html)).toBe("Waiting for your confirmation");
    expect(card).toContain("Confirm before saving");
    expect(card).toContain("Stock update");
    expect(card).toContain(esc(PENDING_STATE.pending!.readback));
    expect(card).toContain("Copper wire 2.5 sq mm FR, 90 m coil");
    expect(card).toContain("Received +20 coils");
    expect(card).toMatch(/64 coils[\s\S]*aria-label="becomes"[\s\S]*84 coils/);
    expect(tag(card, 'data-control="confirm-action"')).not.toContain('aria-disabled="true"');
    expect(tag(card, 'data-control="cancel-action"')).not.toContain('aria-disabled="true"');
  });

  it("shows a concise confirmation in the transcript after the backend executes it", () => {
    const confirmStep = RECORDED_STEPS.find((s) => s.send?.type === "confirm_action")!;
    const state = run(
      [{ type: "ACTION_REQUESTED", actionId: ACTION_ID, choice: "confirm" }, ...confirmStep.receive.map(server)],
      PENDING_STATE,
    );
    const done = render(state);
    expect(done).not.toContain("data-pending-action");
    expect(done).toMatch(/data-entry="resolution"[^>]*data-outcome="executed"/);
    expect(done).toContain("Stock update · Completed");
    expect(done).toContain("Saved to the local demo store.");
  });

  it("shows nothing changed after cancellation", () => {
    const state = liveReducer(
      PENDING_STATE,
      server({
        type: "action_resolved",
        action_id: ACTION_ID,
        outcome: "cancelled",
        result: {
          outcome: "cancelled",
          action_id: ACTION_ID,
          reason: "cancelled",
        },
      }),
    );
    const done = render(state);
    expect(done).not.toContain("data-pending-action");
    expect(done).toMatch(/data-outcome="cancelled"[\s\S]*Nothing was changed\./);
  });
});

describe("reply language selector", () => {
  const option = (html: string, code: string) => tag(html, `data-language-option="${code}"`, "input");

  it("offers Marathi, Hindi, and English before a session and locks while active", () => {
    const idle = render(INITIAL_LIVE_STATE, FULL_SUPPORT, 0, "mr-IN");
    expect(option(idle, "mr-IN")).toContain("checked");
    expect(option(idle, "mr-IN")).not.toContain("disabled");

    const hindi = run([
      { type: "CONNECT" },
      server({
        ...READY,
        mode: "gemini",
        language: "hi-IN",
        accepts: ["audio", "text"],
      }),
    ]);
    const active = render(hindi, FULL_SUPPORT, 0, "en-IN");
    expect(option(active, "hi-IN")).toContain("checked");
    for (const code of ["mr-IN", "hi-IN", "en-IN"]) expect(option(active, code)).toContain("disabled");
  });
});

describe("handoff card scope", () => {
  it("clearly distinguishes local demo queue from configured webhook and states no transcript is attached", async () => {
    const { cardScope } = await import("@/components/voice/live/confirmation-card");
    const local = cardScope({
      kind: "handoff",
      details: {
        kind: "handoff",
        reason: "r",
        intent: "i",
        urgency: "normal",
        destination: "local_queue",
        pendingAction: null,
      },
    });
    const webhook = cardScope({
      kind: "handoff",
      details: {
        kind: "handoff",
        reason: "r",
        intent: "i",
        urgency: "normal",
        destination: "webhook",
        pendingAction: null,
      },
    });
    expect(local).toContain("no transcript");
    expect(local).toContain("Demo mode");
    expect(webhook).toContain("no transcript");
    expect(webhook).toContain("configured webhook");
  });
});
