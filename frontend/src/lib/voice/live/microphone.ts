import type { MicProblem } from "@/lib/voice/live/machine";

/*
 * Microphone capture for push-to-talk. The stream is opened on the first press of the talk
 * button (never on page load) and kept for the session so later presses start instantly.
 * Audio is delivered to the caller continuously; the caller sends it only while the button is
 * held. `close()` releases the device (the browser's recording indicator turns off).
 */

/** What this browser can do, checked once on the client. */
export type LiveSupport = {
  websocket: boolean;
  microphone: boolean;
  audioOutput: boolean;
};

type WindowLike = {
  WebSocket?: unknown;
  AudioContext?: unknown;
  webkitAudioContext?: unknown;
  isSecureContext?: boolean;
  navigator?: { mediaDevices?: { getUserMedia?: unknown } };
};

export function detectLiveSupport(win: WindowLike): LiveSupport {
  const audio = typeof win.AudioContext === "function" || typeof win.webkitAudioContext === "function";
  return {
    websocket: typeof win.WebSocket === "function",
    // getUserMedia exists only in secure contexts (https, or http://localhost).
    microphone: audio && win.isSecureContext !== false && typeof win.navigator?.mediaDevices?.getUserMedia === "function",
    audioOutput: audio,
  };
}

export class MicError extends Error {
  constructor(readonly problem: MicProblem) {
    super(problem);
    this.name = "MicError";
  }
}

/** A getUserMedia (or audio setup) failure as one of the problems the page explains. */
export function classifyMicError(error: unknown): MicProblem {
  if (error instanceof MicError) return error.problem;
  const name = typeof error === "object" && error !== null && "name" in error ? String(error.name) : "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "permission_denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return "no_microphone";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "mic_busy";
    case "TypeError":
    case "NotSupportedError":
      return "unsupported";
    default:
      return "mic_failed";
  }
}

const PROCESSOR_NAME = "vaanidesk-pcm-capture";

/** AudioWorklet that posts mono Float32 chunks of 2048 samples to the main thread. */
export const CAPTURE_WORKLET_SOURCE = `
class VaaniDeskPcmCapture extends AudioWorkletProcessor {
  constructor() { super(); this.buffer = new Float32Array(2048); this.filled = 0; }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.buffer[this.filled++] = channel[i];
        if (this.filled === this.buffer.length) { this.port.postMessage(this.buffer.slice(0)); this.filled = 0; }
      }
    }
    return true;
  }
}
registerProcessor("${PROCESSOR_NAME}", VaaniDeskPcmCapture);
`;

export type CaptureHandlers = {
  /** A chunk of mono samples at `sampleRate` (the device rate). */
  onChunk: (samples: Float32Array, sampleRate: number) => void;
  /** The device stopped (unplugged, or permission revoked mid-session). */
  onEnded: () => void;
};

export class MicrophoneCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private nodes: AudioNode[] = [];
  private opening: Promise<void> | null = null;

  constructor(private readonly handlers: CaptureHandlers) {}

  get isOpen(): boolean {
    return this.stream !== null && this.context !== null;
  }

  /** Asks for the microphone (the browser may prompt). Throws MicError. */
  open(): Promise<void> {
    if (this.isOpen) return Promise.resolve();
    this.opening ??= this.start().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  close(): void {
    for (const node of this.nodes) {
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    this.nodes = [];
    this.stream?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    this.stream = null;
    this.context?.close().catch(() => {});
    this.context = null;
  }

  private async start(): Promise<void> {
    const support = detectLiveSupport(window as unknown as WindowLike);
    if (!support.microphone) throw new MicError("unsupported");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      throw new MicError(classifyMicError(error));
    }
    try {
      await this.connect(stream);
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      this.close();
      // Audio processing setup failed after access was granted: not a permission problem.
      throw error instanceof MicError ? error : new MicError("mic_failed");
    }
  }

  private async connect(stream: MediaStream): Promise<void> {
    const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
    const Ctor = w.AudioContext ?? w.webkitAudioContext;
    if (!Ctor) throw new MicError("unsupported");
    const context = new Ctor();
    this.context = context;
    this.stream = stream;
    await context.resume().catch(() => {});

    const source = context.createMediaStreamSource(stream);
    // Processing nodes only run when connected to the output; a silent gain keeps the
    // microphone out of the speakers.
    const silent = context.createGain();
    silent.gain.value = 0;
    silent.connect(context.destination);

    let processor: AudioNode;
    if (context.audioWorklet && typeof AudioWorkletNode === "function") {
      const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET_SOURCE], { type: "application/javascript" }));
      try {
        await context.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      const node = new AudioWorkletNode(context, PROCESSOR_NAME, { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
      node.port.onmessage = (event: MessageEvent<Float32Array>) => this.handlers.onChunk(event.data, context.sampleRate);
      processor = node;
    } else {
      // Older browsers without AudioWorklet.
      const node = context.createScriptProcessor(2048, 1, 1);
      node.onaudioprocess = (event) =>
        this.handlers.onChunk(new Float32Array(event.inputBuffer.getChannelData(0)), context.sampleRate);
      processor = node;
    }
    source.connect(processor);
    processor.connect(silent);
    this.nodes = [source, processor, silent];

    for (const track of stream.getAudioTracks()) {
      track.onended = () => {
        this.close();
        this.handlers.onEnded();
      };
    }
  }
}
