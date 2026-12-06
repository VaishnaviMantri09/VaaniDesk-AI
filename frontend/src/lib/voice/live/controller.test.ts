import { beforeEach, describe, expect, it } from "vitest";

import { LiveConnection } from "@/lib/voice/live/connection";
import { AUDIO_FRAME_BYTES, BILLED_START_ARM_MS, type ControllerDeps, LiveController, type MicrophonePort, TURN_LIMIT_MS } from "@/lib/voice/live/controller";
import { INITIAL_LIVE_STATE, liveReducer, type LiveEvent, type LiveState } from "@/lib/voice/live/machine";
import type { CaptureHandlers } from "@/lib/voice/live/microphone";
import { floatToPcm16 } from "@/lib/voice/live/pcm";
import { PcmPlayer } from "@/lib/voice/live/player";
import { FakeAudioContext, FakeSocket, FakeTimers, READY_MESSAGE } from "@/lib/voice/live/testing";

class FakeMicrophone implements MicrophonePort {
  isOpen = false;
  opens = 0;
  closes = 0;
  private release: (() => void) | null = null;

  constructor(
    readonly handlers: CaptureHandlers,
    private readonly behaviour: "grant" | "prompt" | Error,
  ) {}

  open(): Promise<void> {
    this.opens++;
    if (this.behaviour instanceof Error) return Promise.reject(this.behaviour);
    if (this.behaviour === "prompt") {
      return new Promise((resolve) => {
        this.release = () => {
          this.isOpen = true;
          resolve();
        };
      });
    }
    this.isOpen = true;
    return Promise.resolve();
  }

  /** The user answers the permission prompt. */
  allow(): void {
    this.release?.();
  }

  close(): void {
    this.isOpen = false;
    this.closes++;
  }

  /** `ms` of microphone audio at 48 kHz. */
  speak(ms: number, rate = 48_000): void {
    const total = (rate * ms) / 1000;
    for (let sent = 0; sent < total; sent += 2048) {
      this.handlers.onChunk(new Float32Array(Math.min(2048, total - sent)).fill(0.2), rate);
    }
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

type Options = {
  socketUrl?: string | null;
  mic?: "grant" | "prompt" | Error;
  websocket?: boolean;
  audio?: FakeAudioContext | null;
};

function setup({ socketUrl = "ws://localhost:8000/api/v1/voice/live", mic = "grant", websocket = true, audio = new FakeAudioContext() }: Options = {}) {
  const timers = new FakeTimers();
  const microphones: FakeMicrophone[] = [];
  const levels: number[] = [];
  const box = { state: INITIAL_LIVE_STATE as LiveState, events: [] as LiveEvent[] };
  const deps: ControllerDeps = {
    support: () => ({ websocket, microphone: true, audioOutput: audio !== null }),
    createConnection: (url, handlers) =>
      new LiveConnection(url, handlers, { createSocket: (u) => new FakeSocket(u), setTimer: timers.setTimer, clearTimer: timers.clearTimer }),
    createPlayer: (handlers) => new PcmPlayer({ createContext: () => audio, ...handlers }),
    createMicrophone: (handlers) => {
      const microphone = new FakeMicrophone(handlers, mic);
      microphones.push(microphone);
      return microphone;
    },
    now: () => timers.time,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  };
  // React's role: reduce each event and hand the controller the new state.
  const controller: LiveController = new LiveController(
    socketUrl,
    (event) => {
      box.events.push(event);
      box.state = liveReducer(box.state, event);
      controller.sync(box.state);
    },
    (level) => levels.push(level),
    deps,
  );
  const socket = () => FakeSocket.instances.at(-1)!;
  const connect = (ready: Record<string, unknown> = READY_MESSAGE()) => {
    controller.start();
    socket().serverOpens();
    socket().serverSends(ready);
  };
  return { controller, box, timers, microphones, levels, audio, socket, connect };
}

beforeEach(() => {
  FakeSocket.instances = [];
});

describe("starting a session", () => {
  it("connects only when Start is pressed", () => {
    const { controller, box, connect } = setup();
    expect(FakeSocket.instances).toHaveLength(0);
    connect();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(box.state.connection).toBe("open");
    expect(box.state.session?.mode).toBe("gemini");
    controller.start(); // Already running: no second socket.
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("unlocks sound on Start (a user gesture)", async () => {
    const { connect, audio } = setup();
    connect();
    await flush();
    expect(audio!.state).toBe("running");
  });

  it("explains an unsupported browser or a bad API URL without connecting", () => {
    const unsupported = setup({ websocket: false });
    unsupported.controller.start();
    expect(unsupported.box.state.failure).toBe("unsupported");
    const badUrl = setup({ socketUrl: null });
    badUrl.controller.start();
    expect(badUrl.box.state.failure).toBe("invalid_url");
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("times out when the backend never says ready", () => {
    const { controller, box, timers, socket } = setup();
    controller.start();
    socket().serverOpens();
    timers.advance(10_000);
    expect(box.state.failure).toBe("timeout");
    expect(box.state.connection).toBe("closed");
  });

  it("shows the refusal when live voice is disabled on the backend", () => {
    const { controller, box, socket } = setup();
    controller.start();
    socket().serverOpens();
    socket().serverSends({ type: "error", code: "disabled", message: "Live voice is turned off..." });
    socket().serverCloses(4403);
    expect(box.state.failure).toBe("disabled");
  });
});

describe("billed Gemini sessions need their own button", () => {
  const refuseForBilling = (s: ReturnType<typeof setup>) => {
    s.controller.start();
    s.socket().serverOpens();
    s.socket().serverSends({ type: "error", code: "billing_not_accepted", message: "..." });
    s.socket().serverCloses(4402);
  };

  it("Start session never accepts billing", () => {
    const { controller } = setup();
    controller.start();
    expect(FakeSocket.instances[0].url).toBe("ws://localhost:8000/api/v1/voice/live");
    expect(FakeSocket.instances[0].url).not.toContain("accept_billing");
  });

  it("a billed start is ignored unless the backend has just asked for it", () => {
    const fresh = setup();
    fresh.controller.start({ acceptBilling: true });
    expect(FakeSocket.instances).toHaveLength(0);
    expect(fresh.box.state.connection).toBe("idle");

    // After another kind of refusal, still ignored.
    const disabled = setup();
    disabled.controller.start();
    disabled.socket().serverOpens();
    disabled.socket().serverSends({ type: "error", code: "disabled", message: "..." });
    disabled.socket().serverCloses(4403);
    disabled.controller.start({ acceptBilling: true });
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("the refusal is shown and nothing reconnects by itself", () => {
    const s = setup();
    refuseForBilling(s);
    expect(s.box.state.failure).toBe("billing_not_accepted");
    expect(s.box.state.connection).toBe("closed");
    s.timers.advance(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("a billed click right after the refusal (a double-click on Start) is ignored", () => {
    const s = setup();
    refuseForBilling(s);
    s.timers.advance(BILLED_START_ARM_MS - 1);
    s.controller.start({ acceptBilling: true });
    expect(FakeSocket.instances).toHaveLength(1);
    expect(s.box.state.failure).toBe("billing_not_accepted");
    s.timers.advance(1);
    s.controller.start({ acceptBilling: true });
    expect(FakeSocket.instances).toHaveLength(2);
    expect(s.socket().url).toContain("accept_billing=gemini");
  });

  it("after the refusal, the billed button opens one session that accepts billing", () => {
    const s = setup();
    refuseForBilling(s);
    s.timers.advance(BILLED_START_ARM_MS);
    s.controller.start({ acceptBilling: true });
    expect(FakeSocket.instances).toHaveLength(2);
    expect(s.socket().url).toBe("ws://localhost:8000/api/v1/voice/live?accept_billing=gemini");
    s.socket().serverOpens();
    s.socket().serverSends(READY_MESSAGE());
    expect(s.box.state.session?.mode).toBe("gemini");
    expect(s.box.state.failure).toBeNull();
  });

  it("acceptance is one-shot: the next session asks again", () => {
    const s = setup();
    refuseForBilling(s);
    s.timers.advance(BILLED_START_ARM_MS);
    s.controller.start({ acceptBilling: true });
    s.socket().serverOpens();
    s.socket().serverSends(READY_MESSAGE());
    s.controller.end();
    s.socket().serverSends({ type: "ended", reason: "client_ended" });
    s.socket().serverCloses(1000);
    expect(s.box.state.endReason).toBe("client_ended");

    s.controller.start({ acceptBilling: true }); // No fresh refusal: ignored.
    expect(FakeSocket.instances).toHaveLength(2);
    s.controller.start(); // Start new session: plain URL, so a Gemini backend refuses again.
    expect(FakeSocket.instances).toHaveLength(3);
    expect(s.socket().url).not.toContain("accept_billing");
  });
});

describe("the chosen reply language", () => {
  it("goes in the socket URL of a plain start", () => {
    const { controller } = setup();
    controller.start({ language: "mr-IN" });
    expect(FakeSocket.instances[0].url).toBe("ws://localhost:8000/api/v1/voice/live?language=mr-IN");
  });

  it("goes in the socket URL of a billed start, next to the billing acceptance", () => {
    const s = setup();
    s.controller.start({ language: "hi-IN" });
    s.socket().serverOpens();
    s.socket().serverSends({ type: "error", code: "billing_not_accepted", message: "..." });
    s.socket().serverCloses(4402);
    s.timers.advance(BILLED_START_ARM_MS);
    s.controller.start({ acceptBilling: true, language: "hi-IN" });
    expect(s.socket().url).toBe("ws://localhost:8000/api/v1/voice/live?accept_billing=gemini&language=hi-IN");
  });
});

describe("push-to-talk", () => {
  it("hold: asks for the microphone, streams 16 kHz frames, and sends on release", async () => {
    const { controller, box, connect, socket, microphones, timers } = setup();
    connect();
    controller.pressInput("down");
    expect(box.state.recording).toBe("hold");
    expect(box.state.micStatus).toBe("requesting");
    await flush();
    expect(box.state.micStatus).toBe("ready");

    microphones[0].speak(1000);
    const frames = socket().audioFrames;
    expect(socket().controls).toEqual([{ type: "audio_start" }]); // Sent with the first frame.
    expect(frames.length).toBe(10); // 1 s of 16 kHz PCM16 in 100 ms frames.
    expect(frames.every((f) => f.byteLength === AUDIO_FRAME_BYTES)).toBe(true);

    timers.advance(1000);
    controller.pressInput("up");
    expect(socket().controls).toEqual([{ type: "audio_start" }, { type: "audio_end" }]);
    expect(box.state.recording).toBeNull();
    expect(box.state.awaitingReply).toBe(true);
  });

  it("sends audio only during a turn", async () => {
    const { controller, connect, socket, microphones, timers } = setup();
    connect();
    controller.pressInput("down");
    await flush();
    timers.advance(1000);
    controller.pressInput("up");
    const sentBefore = socket().sent.length;
    microphones[0].speak(500); // The microphone stays open, but nothing is sent.
    expect(socket().sent.length).toBe(sentBefore);
  });

  it("a press that captured no audio sends nothing at all", async () => {
    const { controller, box, connect, socket, timers } = setup();
    connect();
    controller.pressInput("down");
    await flush();
    timers.advance(800);
    controller.pressInput("up");
    expect(socket().sent).toEqual([]);
    expect(box.state.notice?.code).toBe("nothing_recorded");
  });

  it("tap: a short press keeps recording until the next press", async () => {
    const { controller, box, connect, socket, microphones, timers } = setup();
    connect();
    controller.pressInput("down");
    await flush();
    timers.advance(100);
    controller.pressInput("up");
    expect(box.state.recording).toBe("latched");
    microphones[0].speak(400);
    controller.pressInput("cancel"); // Focus moved: a latched turn carries on.
    expect(box.state.recording).toBe("latched");
    timers.advance(2000);
    controller.pressInput("down");
    expect(socket().controls.at(-1)).toEqual({ type: "audio_end" });
    expect(box.state.recording).toBeNull();
  });

  it("an assistive-technology click toggles a latched turn", async () => {
    const { controller, box, connect, socket, microphones } = setup();
    connect();
    controller.pressInput("click");
    expect(box.state.recording).toBe("latched");
    await flush();
    microphones[0].speak(300);
    controller.pressInput("click");
    expect(socket().controls.at(-1)).toEqual({ type: "audio_end" });
  });

  it("ends the turn at the 30-second limit and says so", async () => {
    const { controller, box, connect, socket, microphones, timers } = setup();
    connect();
    controller.pressInput("down");
    await flush();
    microphones[0].speak(1000);
    timers.advance(TURN_LIMIT_MS);
    expect(socket().controls.at(-1)).toEqual({ type: "audio_end" });
    expect(box.state.recording).toBeNull();
    expect(box.state.notice?.code).toBe("audio_too_long");
  });

  it("reuses the microphone for later turns and releases it when the session ends", async () => {
    const { controller, connect, socket, microphones, timers } = setup();
    connect();
    for (let turn = 0; turn < 2; turn++) {
      controller.pressInput("down");
      await flush();
      microphones[0].speak(300);
      timers.advance(1000);
      controller.pressInput("up");
      socket().serverSends({ type: "turn_complete" });
    }
    expect(microphones).toHaveLength(1);
    expect(microphones[0].opens).toBe(1);
    socket().serverCloses(1000);
    expect(microphones[0].closes).toBe(1);
  });

  it("a denied microphone is explained and nothing is sent", async () => {
    const denied = Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
    const { controller, box, connect, socket } = setup({ mic: denied });
    connect();
    controller.pressInput("down");
    await flush();
    expect(box.state.recording).toBeNull();
    expect(box.state.micStatus).toBe("blocked");
    expect(box.state.notice).toMatchObject({ tone: "error", code: "permission_denied" });
    expect(socket().sent).toEqual([]);
  });

  it("releasing during the permission prompt sends nothing; the microphone is then ready", async () => {
    const { controller, box, connect, socket, microphones, timers } = setup({ mic: "prompt" });
    connect();
    controller.pressInput("down");
    timers.advance(1500);
    controller.pressInput("cancel"); // The prompt took the pointer.
    microphones[0].allow();
    await flush();
    expect(box.state.micStatus).toBe("ready");
    expect(box.state.recording).toBeNull();
    expect(socket().sent).toEqual([]);
  });

  it("an unplugged microphone mid-turn stops the turn and explains", async () => {
    const { controller, box, connect, microphones } = setup();
    connect();
    controller.pressInput("down");
    await flush();
    microphones[0].handlers.onEnded();
    expect(box.state.recording).toBeNull();
    expect(box.state.notice?.code).toBe("mic_failed");
  });

  it("does nothing in offline mode (typed only)", () => {
    const { controller, box, connect, microphones } = setup();
    connect(READY_MESSAGE({ mode: "offline", accepts: ["text"] }));
    controller.pressInput("down");
    expect(box.state.recording).toBeNull();
    expect(microphones).toHaveLength(0);
  });

  it("reports the input level while recording and resets it after", async () => {
    const { controller, connect, microphones, levels, timers } = setup();
    connect();
    controller.pressInput("down");
    await flush();
    microphones[0].speak(100);
    timers.advance(1000);
    controller.pressInput("up");
    expect(Math.max(...levels)).toBeGreaterThan(0.5);
    expect(levels.at(-1)).toBe(0);
  });
});

describe("spoken replies", () => {
  /** `ms` of reply audio as the backend sends it (24 kHz PCM16). */
  const reply = (ms: number) => floatToPcm16(new Float32Array((24_000 * ms) / 1000).fill(0.1));

  it("plays reply audio and shows the speaking state until it finishes", async () => {
    const { box, connect, socket, audio } = setup();
    connect();
    await flush();
    socket().serverSends(reply(200));
    expect(audio!.sources).toHaveLength(1);
    expect(box.state.speaking).toBe(true);
    audio!.finishAll();
    expect(box.state.speaking).toBe(false);
  });

  it("stops playback when the backend says `interrupted`", async () => {
    const { box, connect, socket, audio } = setup();
    connect();
    await flush();
    socket().serverSends(reply(500));
    socket().serverSends({ type: "interrupted" });
    expect(audio!.sources[0].stopped).toBe(true);
    expect(box.state.speaking).toBe(false);
  });

  it("stops playback when the user starts talking over it", async () => {
    const { controller, connect, socket, audio } = setup();
    connect();
    await flush();
    socket().serverSends(reply(500));
    controller.pressInput("down");
    expect(audio!.sources[0].stopped).toBe(true);
  });

  it("keeps working, transcript only, when sound is blocked", async () => {
    const { box, connect, socket } = setup({ audio: new FakeAudioContext("suspended") });
    connect();
    await flush();
    expect(box.state.sound).toBe("blocked");
    socket().serverSends(reply(200));
    socket().serverSends({ type: "transcript", role: "assistant", text: "Sixty-four coils." });
    expect(box.state.entries.at(-1)).toMatchObject({ role: "assistant", text: "Sixty-four coils." });
  });

  it("works without Web Audio at all", async () => {
    const { box, connect, socket } = setup({ audio: null });
    connect();
    await flush();
    expect(box.state.sound).toBe("unavailable");
    socket().serverSends(reply(200));
    expect(box.state.speaking).toBe(false);
  });

  it("mute drops reply audio", async () => {
    const { controller, box, connect, socket, audio } = setup();
    connect();
    await flush();
    controller.setMuted(true);
    socket().serverSends(reply(200));
    expect(audio!.sources).toHaveLength(0);
    expect(box.state.sound).toBe("muted");
  });
});

describe("typed messages and the confirmation card", () => {
  const PENDING = {
    type: "pending_action",
    action: {
      action_id: "ACT-12AB34CD",
      kind: "workflow",
      readback: "Raise a reorder request for 100 coils of Copper wire 4 sq mm.",
      details: { workflow: "reorder_request", product_id: "PRD-003", sku: "WC-CU40-90", product_name: "Copper wire 4 sq mm", unit: "coil", quantity: 100, note: null, available_qty: 18, reorder_level: 20 },
      expires_at: "2026-12-05T20:00:00+05:30",
    },
  };

  function withPending() {
    const ctx = setup();
    ctx.connect(READY_MESSAGE({ mode: "offline", accepts: ["text"] }));
    expect(ctx.controller.sendText("reorder 100 coils of 4 sq mm wire")).toBe(true);
    ctx.socket().serverSends(PENDING);
    ctx.socket().serverSends({ type: "turn_complete" });
    return ctx;
  }

  it("sends typed text and waits for the reply", () => {
    const { controller, box, connect, socket } = setup();
    connect();
    expect(controller.sendText("stock of copper wire 2.5")).toBe(true);
    expect(socket().controls).toEqual([{ type: "text", text: "stock of copper wire 2.5" }]);
    expect(box.state.awaitingReply).toBe(true);
    expect(controller.sendText("again")).toBe(false); // One request at a time.
  });

  it("Confirm sends confirm_action once; only the backend's answer closes the card", () => {
    const { controller, box, socket } = withPending();
    controller.confirm("ACT-12AB34CD");
    controller.confirm("ACT-12AB34CD");
    expect(socket().controls.filter((c) => c.type === "confirm_action")).toEqual([{ type: "confirm_action", action_id: "ACT-12AB34CD" }]);
    expect(box.state.pending?.actionId).toBe("ACT-12AB34CD");
    socket().serverSends({
      type: "action_resolved",
      action_id: "ACT-12AB34CD",
      outcome: "executed",
      result: { outcome: "executed", action_id: "ACT-12AB34CD", kind: "workflow", record_id: "WF-0002", execution: "simulated", summary: "Reorder request for 100 coils", effects: [], confirmed_via: "button" },
    });
    expect(box.state.pending).toBeNull();
  });

  it("Cancel sends cancel_action", () => {
    const { controller, socket } = withPending();
    controller.cancel("ACT-12AB34CD");
    expect(socket().controls.at(-1)).toEqual({ type: "cancel_action", action_id: "ACT-12AB34CD" });
  });

  it("never sends Confirm for an action that is not on the card", () => {
    const { controller, socket } = withPending();
    controller.confirm("ACT-SOMETHING");
    expect(socket().controls.some((c) => c.type === "confirm_action")).toBe(false);
  });
});

describe("ending and dropping", () => {
  it("End session asks the backend to end; its `ended` and close finish the session", async () => {
    const { controller, box, connect, socket, microphones, timers } = setup();
    connect();
    controller.pressInput("down");
    await flush();
    controller.end();
    expect(socket().controls.at(-1)).toEqual({ type: "end" });
    socket().serverSends({ type: "ended", reason: "client_ended" });
    socket().serverCloses(1000);
    timers.advance(5000);
    expect(box.state.connection).toBe("closed");
    expect(box.state.endReason).toBe("client_ended");
    expect(box.state.failure).toBeNull();
    expect(microphones[0].closes).toBe(1);
  });

  it("a drop mid-turn stops recording, releases the microphone, and does not reconnect", async () => {
    const { controller, box, connect, socket, microphones } = setup();
    connect();
    controller.pressInput("down");
    await flush();
    microphones[0].speak(300);
    socket().serverCloses(1006);
    microphones[0].speak(300); // Nothing more is sent anywhere.
    expect(box.state.failure).toBe("connection_lost");
    expect(box.state.recording).toBeNull();
    expect(microphones[0].closes).toBe(1);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("can start a fresh session after a drop", () => {
    const { controller, box, connect, socket } = setup();
    connect();
    socket().serverCloses(1006);
    controller.start();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(box.state.connection).toBe("connecting");
    expect(box.state.failure).toBeNull();
  });

  it("leaving the page closes the socket, the microphone and sound; a remount can start again", async () => {
    const { controller, connect, socket, microphones, audio } = setup();
    connect();
    controller.pressInput("down");
    await flush();
    controller.dispose();
    await flush();
    expect(socket().closedWith).toBe(1000);
    expect(microphones[0].closes).toBe(1);
    expect(audio!.closed).toBe(true);
  });
});

describe("hand off to a person", () => {
  it("asks the backend for a handoff proposal, once, and never while another action awaits an answer", () => {
    const s = setup();
    s.connect();
    s.controller.requestHandoff();
    s.controller.requestHandoff(); // Already on its way: ignored.
    expect(s.socket().controls.filter((m) => m.type === "request_handoff")).toHaveLength(1);
    expect(s.box.state.handoffRequested).toBe(true);

    s.socket().serverSends({
      type: "pending_action",
      action: {
        action_id: "ACT-H1",
        kind: "handoff",
        readback: "Hand this conversation to a person. Reason: x.",
        details: { reason: "x", intent: "y", urgency: "normal", destination: "local_queue", pending_action: null },
        expires_at: "2026-12-06T12:00:00+05:30",
      },
    });
    expect(s.box.state.handoffRequested).toBe(false);
    expect(s.box.state.pending?.kind).toBe("handoff");
    s.controller.requestHandoff(); // A card is waiting: ignored.
    expect(s.socket().controls.filter((m) => m.type === "request_handoff")).toHaveLength(1);
  });

  it("a refusal clears the request and explains it", () => {
    const s = setup();
    s.connect();
    s.controller.requestHandoff();
    s.socket().serverSends({ type: "error", code: "handoff_refused", message: "..." });
    expect(s.box.state.handoffRequested).toBe(false);
    expect(s.box.state.notice?.code).toBe("handoff_refused");
  });
});
