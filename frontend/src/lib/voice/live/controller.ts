import { LiveConnection, type ConnectionHandlers } from "@/lib/voice/live/connection";
import {
  awaitsBillingAcceptance,
  canAnswerPending,
  canRequestHandoff,
  canSendText,
  canStart,
  canTalk,
  INITIAL_LIVE_STATE,
  type LiveEvent,
  type LiveState,
} from "@/lib/voice/live/machine";
import { classifyMicError, detectLiveSupport, MicrophoneCapture, type CaptureHandlers, type LiveSupport } from "@/lib/voice/live/microphone";
import { FrameAssembler, floatToPcm16, levelOf, StreamResampler } from "@/lib/voice/live/pcm";
import { browserAudioContext, PcmPlayer, type PlayerStatus } from "@/lib/voice/live/player";
import { IDLE_PRESS, nextPress, type PressInput, type PressState } from "@/lib/voice/live/press";
import {
  billedSocketUrl,
  CLOSE_CODES,
  INPUT_SAMPLE_RATE,
  languageSocketUrl,
  type LiveLanguage,
  MAX_AUDIO_SECONDS_PER_TURN,
} from "@/lib/voice/live/protocol";

/*
 * The imperative side of the live assistant page, framework-free: it owns the WebSocket, the
 * microphone and the reply player, and reports everything as reducer events. The React hook
 * creates one controller, passes it `dispatch`, and keeps it in step with the latest state.
 *
 * What it guarantees:
 * - Nothing connects, records or plays without a user action (Start session, the talk button).
 * - A billed Gemini session needs its own button press: Start session never accepts billing, so
 *   a Gemini-mode backend refuses it (for free) and the page asks first.
 * - Microphone audio is sent only during a push-to-talk turn; `audio_start` goes out with the
 *   first audio frame, so a press that captured nothing sends nothing.
 * - Confirm and Cancel only *ask* the backend; the card changes when the backend answers.
 * - A dropped connection is never re-opened automatically (Gemini sessions are billed).
 * - The billed button is armed only `BILLED_START_ARM_MS` after the refusal that offered it, so
 *   the second click of a double-click on Start session cannot start a billed session.
 */

/** Audio frames of 100 ms (16 kHz × 2 bytes × 0.1 s). */
export const AUDIO_FRAME_BYTES = 3_200;
/** Stop a turn a little before the backend's 30-second limit, so it is sent whole. */
export const TURN_LIMIT_MS = MAX_AUDIO_SECONDS_PER_TURN * 1000 - 500;
/**
 * How long after a Gemini-mode refusal the "Start billed Gemini session" button stays inert. The
 * refusal comes back within milliseconds, into the same spot as Start session, so without this the
 * second click of a double-click on Start would land on the billed button.
 */
export const BILLED_START_ARM_MS = 1_500;

export type ConnectionPort = Pick<
  LiveConnection,
  | "open"
  | "isReady"
  | "sendText"
  | "startAudio"
  | "sendAudio"
  | "endAudio"
  | "confirm"
  | "cancel"
  | "requestHandoff"
  | "end"
  | "close"
>;
export type PlayerPort = {
  unlock(): Promise<PlayerStatus>;
  play(pcm: ArrayBuffer): void;
  stop(): void;
  setMuted(muted: boolean): void;
  close(): Promise<void>;
};
export type MicrophonePort = { readonly isOpen: boolean; open(): Promise<void>; close(): void };

export type ControllerDeps = {
  support: () => LiveSupport;
  createConnection: (url: string, handlers: ConnectionHandlers) => ConnectionPort;
  createPlayer: (handlers: { onPlaying: (playing: boolean) => void; onStatus: (status: PlayerStatus) => void }) => PlayerPort;
  createMicrophone: (handlers: CaptureHandlers) => MicrophonePort;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

export function browserDeps(): ControllerDeps {
  return {
    support: () => detectLiveSupport(window as unknown as Parameters<typeof detectLiveSupport>[0]),
    createConnection: (url, handlers) => new LiveConnection(url, handlers),
    createPlayer: (handlers) => new PcmPlayer({ createContext: browserAudioContext() ?? (() => null), ...handlers }),
    createMicrophone: (handlers) => new MicrophoneCapture(handlers),
    now: () => performance.now(),
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
  };
}

type Capture = {
  /** Audio is being collected for the current turn. */
  active: boolean;
  /** `audio_start` was sent (with the first frame). */
  started: boolean;
  resampler: StreamResampler | null;
  frames: FrameAssembler;
  limitTimer: unknown;
};

export class LiveController {
  private state: LiveState = INITIAL_LIVE_STATE;
  private connection: ConnectionPort | null = null;
  private player: PlayerPort | null = null;
  private microphone: MicrophonePort | null = null;
  private capture: Capture | null = null;
  private pressState: PressState = IDLE_PRESS;
  private disposed = false;
  /** When the backend last refused a session for billing (the billed button's arming clock). */
  private billingOfferedAt: number | null = null;

  constructor(
    private readonly socketUrl: string | null,
    private readonly dispatch: (event: LiveEvent) => void,
    private readonly onLevel: (level: number) => void,
    private readonly deps: ControllerDeps,
  ) {}

  /** The latest reducer state, for the guards below. */
  sync(state: LiveState): void {
    this.state = state;
  }

  get press(): PressState {
    return this.pressState;
  }

  // --- Session ---

  /**
   * Start session (a user gesture: it also unlocks sound). `acceptBilling` is the "Start billed
   * Gemini session" button: it is honoured only right after the backend refused because it is in
   * Gemini mode, and only for that one attempt (the next session is refused and asks again).
   * `language` is the reply language chosen on the page; it holds for the whole session.
   */
  start(options: { acceptBilling?: boolean; language?: LiveLanguage } = {}): void {
    if (!canStart(this.state) || this.connection) return;
    const acceptBilling = options.acceptBilling === true;
    if (acceptBilling && !awaitsBillingAcceptance(this.state)) return;
    if (acceptBilling && !this.billedStartArmed()) return;
    this.disposed = false;
    if (!this.deps.support().websocket) {
      this.dispatch({ type: "CONNECT_FAILED", failure: "unsupported" });
      return;
    }
    let url: string;
    try {
      if (!this.socketUrl) throw new Error("no socket URL");
      url = acceptBilling ? billedSocketUrl(this.socketUrl) : this.socketUrl;
      if (options.language) url = languageSocketUrl(url, options.language);
    } catch {
      this.dispatch({ type: "CONNECT_FAILED", failure: "invalid_url" });
      return;
    }
    this.dispatch({ type: "CONNECT" });
    void this.getPlayer().unlock();

    const connection = this.deps.createConnection(url, {
      onMessage: (message) => {
        if (this.connection !== connection) return;
        if (message.type === "error" && message.code === "billing_not_accepted") this.billingOfferedAt = this.deps.now();
        if (message.type === "interrupted") this.player?.stop();
        if (message.type === "ended" || (message.type === "error" && message.code === "audio_too_long")) {
          this.dropCapture();
        }
        this.dispatch({ type: "SERVER", message });
      },
      onAudio: (pcm) => {
        if (this.connection === connection) this.player?.play(pcm);
      },
      onTimeout: () => {
        if (this.connection === connection) this.dispatch({ type: "CONNECT_TIMEOUT" });
      },
      onClose: (code) => {
        if (this.connection !== connection) return;
        if (code === CLOSE_CODES.billingNotAccepted) this.billingOfferedAt = this.deps.now();
        this.connection = null;
        this.dropCapture();
        this.releaseMicrophone();
        this.dispatch({ type: "CLOSED", code });
      },
    });
    this.connection = connection;
    try {
      connection.open();
    } catch {
      this.connection = null;
      this.dispatch({ type: "CONNECT_FAILED", failure: "invalid_url" });
    }
  }

  /** End session: the backend cancels anything unconfirmed and closes. */
  end(): void {
    this.dropCapture();
    this.player?.stop();
    this.dispatch({ type: "END_REQUESTED" });
    this.connection?.end();
  }

  /** The billed button may act: a refusal offered it, at least BILLED_START_ARM_MS ago. */
  billedStartArmed(): boolean {
    return this.billingOfferedAt !== null && this.deps.now() - this.billingOfferedAt >= BILLED_START_ARM_MS;
  }

  /** "Hand off to a person": asks the backend to propose a handoff, shown as a card to confirm. */
  requestHandoff(): void {
    if (!canRequestHandoff(this.state) || !this.connection) return;
    this.dispatch(this.connection.requestHandoff() ? { type: "HANDOFF_REQUESTED" } : { type: "SEND_FAILED" });
  }

  sendText(text: string): boolean {
    if (!canSendText(this.state) || !this.connection) return false;
    if (!this.connection.sendText(text)) {
      if (!this.connection.isReady) this.dispatch({ type: "SEND_FAILED" });
      return false;
    }
    this.player?.stop();
    this.dispatch({ type: "TEXT_SENT" });
    return true;
  }

  // --- Confirmation card ---

  confirm(actionId: string): void {
    this.answer(actionId, "confirm");
  }

  cancel(actionId: string): void {
    this.answer(actionId, "cancel");
  }

  private answer(actionId: string, choice: "confirm" | "cancel"): void {
    if (!canAnswerPending(this.state) || this.state.pending?.actionId !== actionId || !this.connection) return;
    const sent = choice === "confirm" ? this.connection.confirm(actionId) : this.connection.cancel(actionId);
    this.dispatch(sent ? { type: "ACTION_REQUESTED", actionId, choice } : { type: "SEND_FAILED" });
  }

  // --- Sound ---

  setMuted(muted: boolean): void {
    this.getPlayer().setMuted(muted);
  }

  /** Enable sound after the browser blocked it (a user gesture). */
  enableSound(): void {
    void this.getPlayer().unlock();
  }

  // --- Push-to-talk ---

  /** One input on the talk button: pointer/key down or up, a lost press, or an assistive click. */
  pressInput(input: PressInput): void {
    if ((input === "down" || input === "click") && this.pressState.phase === "idle" && !canTalk(this.state)) return;
    const { state, action } = nextPress(this.pressState, input, this.deps.now());
    this.pressState = state;
    if (action === "start") void this.beginTurn();
    else if (action === "stop") this.finishTurn(false);
    else if (action === "latch" && this.capture?.active) this.dispatch({ type: "RECORDING_LATCHED" });
    // An assistive click starts a turn that is latched from the outset.
    if (input === "click" && action === "start") this.dispatch({ type: "RECORDING_LATCHED" });
  }

  private async beginTurn(): Promise<void> {
    if (!this.connection?.isReady) {
      this.pressState = IDLE_PRESS;
      this.dispatch({ type: "SEND_FAILED" });
      return;
    }
    this.player?.stop();
    const capture: Capture = {
      active: true,
      started: false,
      resampler: null,
      frames: new FrameAssembler(AUDIO_FRAME_BYTES),
      limitTimer: null,
    };
    this.capture = capture;
    this.dispatch({ type: "RECORDING_STARTED" });

    const microphone = this.getMicrophone();
    if (!microphone.isOpen) {
      this.dispatch({ type: "MIC_REQUESTED" });
      try {
        await microphone.open();
      } catch (error) {
        if (this.capture === capture) {
          this.capture = null;
          this.pressState = IDLE_PRESS;
        }
        this.dispatch({ type: "MIC_FAILED", problem: classifyMicError(error) });
        return;
      }
      if (this.disposed || !this.connection) {
        this.releaseMicrophone();
        return;
      }
      this.dispatch({ type: "MIC_READY" });
    }
    // The turn may already be over (released during the permission prompt).
    if (this.capture === capture && capture.active) {
      capture.limitTimer = this.deps.setTimer(() => this.finishTurn(true), TURN_LIMIT_MS);
    }
  }

  /** Microphone audio (device rate). Sent only while a turn is active. */
  private onChunk(samples: Float32Array, sampleRate: number): void {
    const capture = this.capture;
    if (!capture?.active || !this.connection) return;
    this.onLevel(levelOf(samples));
    if (capture.resampler === null || capture.resampler.inputRate !== sampleRate) {
      capture.resampler = new StreamResampler(sampleRate, INPUT_SAMPLE_RATE);
    }
    const pcm = floatToPcm16(capture.resampler.push(samples));
    for (const frame of capture.frames.push(pcm)) {
      if (!this.sendFrame(capture, frame)) return;
    }
  }

  private sendFrame(capture: Capture, frame: ArrayBuffer): boolean {
    const connection = this.connection;
    if (!connection) return false;
    if (!capture.started) {
      if (!connection.startAudio()) {
        this.failCapture();
        return false;
      }
      capture.started = true;
    }
    if (!connection.sendAudio(frame)) {
      this.failCapture();
      return false;
    }
    return true;
  }

  private finishTurn(limitReached: boolean): void {
    const capture = this.capture;
    if (!capture?.active) return;
    capture.active = false;
    this.capture = null;
    this.pressState = IDLE_PRESS;
    if (capture.limitTimer !== null) this.deps.clearTimer(capture.limitTimer);
    this.onLevel(0);

    const tail = capture.frames.flush();
    if (capture.started && tail) this.sendFrame(capture, tail);
    const sent = capture.started && (this.connection?.endAudio() ?? false);
    this.dispatch({ type: "RECORDING_STOPPED", sent });
    if (sent && limitReached) this.dispatch({ type: "RECORDING_LIMIT" });
  }

  /** The socket refused audio (it closed): stop the turn; the close event explains why. */
  private failCapture(): void {
    this.dropCapture();
    this.dispatch({ type: "SEND_FAILED" });
  }

  /** Ends a turn locally without sending anything more (the backend already ended it). */
  private dropCapture(): void {
    const capture = this.capture;
    this.capture = null;
    this.pressState = IDLE_PRESS;
    if (capture) {
      capture.active = false;
      if (capture.limitTimer !== null) this.deps.clearTimer(capture.limitTimer);
      this.onLevel(0);
    }
  }

  // --- Resources ---

  private getPlayer(): PlayerPort {
    this.player ??= this.deps.createPlayer({
      onPlaying: (playing) => this.dispatch({ type: "PLAYBACK", playing }),
      onStatus: (status) => this.dispatch({ type: "SOUND", status }),
    });
    return this.player;
  }

  private getMicrophone(): MicrophonePort {
    this.microphone ??= this.deps.createMicrophone({
      onChunk: (samples, rate) => this.onChunk(samples, rate),
      onEnded: () => {
        this.microphone = null;
        const wasRecording = this.capture?.active ?? false;
        this.dropCapture();
        if (wasRecording || this.connection) this.dispatch({ type: "MIC_FAILED", problem: "mic_failed" });
      },
    });
    return this.microphone;
  }

  private releaseMicrophone(): void {
    this.microphone?.close();
    this.microphone = null;
  }

  /** Leaving the page: close everything now. */
  dispose(): void {
    this.disposed = true;
    this.dropCapture();
    const connection = this.connection;
    this.connection = null;
    connection?.close();
    this.releaseMicrophone();
    void this.player?.close();
    this.player = null;
  }
}
