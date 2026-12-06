import { Pcm16Decoder } from "@/lib/voice/live/pcm";
import { OUTPUT_SAMPLE_RATE } from "@/lib/voice/live/protocol";

/*
 * Plays the assistant's spoken reply: PCM16 chunks queued back to back on one AudioContext.
 *
 * Browsers only allow sound after a user gesture, so `unlock()` must be called from one (the
 * Start session click). If the browser still blocks sound, or cannot play it at all, the player
 * says so once through `onStatus` and drops audio; the transcript always carries the reply.
 */

type AudioBufferLike = { getChannelData(channel: number): Float32Array };

type BufferSourceLike = {
  buffer: AudioBufferLike | null;
  onended: (() => void) | null;
  connect(destination: unknown): unknown;
  disconnect(): void;
  start(when?: number): void;
  stop(when?: number): void;
};

/** The parts of AudioContext the player uses (so tests can pass a fake). */
export type PlaybackContext = {
  readonly currentTime: number;
  readonly state: string;
  readonly destination: unknown;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): BufferSourceLike;
  resume(): Promise<void>;
  close(): Promise<void>;
};

export type PlayerStatus = "on" | "muted" | "blocked" | "unavailable" | "failed";

export type PlayerOptions = {
  /** Returns a new context, or null when the browser has no Web Audio. */
  createContext: () => PlaybackContext | null;
  sampleRate?: number;
  onPlaying: (playing: boolean) => void;
  onStatus: (status: PlayerStatus) => void;
};

/** Delay before the first chunk after silence, so the next chunks arrive before it ends. */
const START_LEAD_SECONDS = 0.08;

/** The browser's AudioContext constructor, or null (server render, or no Web Audio). */
export function browserAudioContext(): (() => PlaybackContext) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: new () => unknown; webkitAudioContext?: new () => unknown };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  return Ctor ? () => new Ctor() as PlaybackContext : null;
}

export class PcmPlayer {
  private context: PlaybackContext | null = null;
  private readonly decoder = new Pcm16Decoder();
  private readonly sources = new Set<BufferSourceLike>();
  private nextStart = 0;
  private status: PlayerStatus = "on";
  private muted = false;
  private readonly sampleRate: number;

  constructor(private readonly options: PlayerOptions) {
    this.sampleRate = options.sampleRate ?? OUTPUT_SAMPLE_RATE;
  }

  get currentStatus(): PlayerStatus {
    return this.status;
  }

  /** Call from a user gesture: creates (or wakes) the audio context. */
  async unlock(): Promise<PlayerStatus> {
    if (this.status === "unavailable" || this.status === "failed") return this.status;
    if (this.context === null) {
      try {
        this.context = this.options.createContext();
      } catch {
        this.context = null;
      }
      if (this.context === null) return this.setStatus("unavailable");
    }
    try {
      await this.context.resume();
    } catch {
      // Reported below from the context's state.
    }
    if (this.muted) return this.setStatus("muted");
    return this.setStatus(this.context.state === "running" ? "on" : "blocked");
  }

  /** Queues one chunk of the spoken reply. */
  play(pcm: ArrayBuffer): void {
    const context = this.context;
    if (context === null || this.status !== "on") return;
    if (context.state !== "running") {
      this.setStatus("blocked");
      return;
    }
    const samples = this.decoder.decode(pcm);
    if (samples.length === 0) return;
    try {
      const buffer = context.createBuffer(1, samples.length, this.sampleRate);
      buffer.getChannelData(0).set(samples);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => this.ended(source);
      const startAt = Math.max(context.currentTime + (this.sources.size === 0 ? START_LEAD_SECONDS : 0), this.nextStart);
      source.start(startAt);
      this.nextStart = startAt + samples.length / this.sampleRate;
      this.sources.add(source);
      if (this.sources.size === 1) this.options.onPlaying(true);
    } catch {
      this.stop();
      this.setStatus("failed");
    }
  }

  /** Stops the reply now (the user interrupted, or the backend said `interrupted`). */
  stop(): void {
    const wasPlaying = this.sources.size > 0;
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
        source.disconnect();
      } catch {
        // Already stopped.
      }
    }
    this.sources.clear();
    this.nextStart = 0;
    this.decoder.reset();
    if (wasPlaying) this.options.onPlaying(false);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.stop();
      if (this.status === "on" || this.status === "blocked") this.setStatus("muted");
    } else if (this.status === "muted") {
      this.setStatus(this.context?.state === "running" ? "on" : this.context ? "blocked" : "on");
    }
  }

  async close(): Promise<void> {
    this.stop();
    const context = this.context;
    this.context = null;
    if (context) await context.close().catch(() => {});
  }

  private ended(source: BufferSourceLike): void {
    if (!this.sources.delete(source)) return;
    if (this.sources.size === 0) {
      this.nextStart = 0;
      this.options.onPlaying(false);
    }
  }

  private setStatus(status: PlayerStatus): PlayerStatus {
    if (status !== this.status) {
      this.status = status;
      this.options.onStatus(status);
    }
    return status;
  }
}
