/*
 * Test doubles for the live assistant's browser dependencies (WebSocket, Web Audio, timers).
 * Used only by *.test.ts files.
 */
import type { SocketLike } from "@/lib/voice/live/connection";
import type { PlaybackContext } from "@/lib/voice/live/player";

export class FakeSocket implements SocketLike {
  static instances: FakeSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  sent: (string | ArrayBuffer)[] = [];
  closedWith: number | null = null;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer): void {
    if (this.readyState !== 1) throw new Error("not open");
    this.sent.push(data);
  }

  close(code?: number): void {
    this.closedWith = code ?? 1005;
    this.readyState = 3;
  }

  // --- Driving it from a test ---

  serverOpens(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  serverSends(message: Record<string, unknown> | ArrayBuffer | string): void {
    const data = message instanceof ArrayBuffer || typeof message === "string" ? message : JSON.stringify(message);
    this.onmessage?.({ data });
  }

  serverCloses(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }

  /** The JSON control messages sent so far. */
  get controls(): Record<string, unknown>[] {
    return this.sent.filter((d): d is string => typeof d === "string").map((d) => JSON.parse(d));
  }

  get audioFrames(): ArrayBuffer[] {
    return this.sent.filter((d): d is ArrayBuffer => d instanceof ArrayBuffer);
  }
}

export const READY_MESSAGE = (overrides: Record<string, unknown> = {}) => ({
  type: "ready",
  session_id: "LIVE-TEST0001",
  mode: "gemini",
  accepts: ["audio", "text"],
  max_session_seconds: 600,
  input_sample_rate: 16000,
  output_sample_rate: 24000,
  ...overrides,
});

/** Manual timers: `advance(ms)` runs whatever is due. */
export class FakeTimers {
  private now = 0;
  private nextId = 1;
  private timers = new Map<number, { at: number; fn: () => void }>();

  setTimer = (fn: () => void, ms: number): unknown => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  };

  clearTimer = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };

  advance(ms: number): void {
    this.now += ms;
    for (const [id, timer] of [...this.timers].sort((a, b) => a[1].at - b[1].at)) {
      if (timer.at <= this.now && this.timers.has(id)) {
        this.timers.delete(id);
        timer.fn();
      }
    }
  }

  get pending(): number {
    return this.timers.size;
  }

  get time(): number {
    return this.now;
  }
}

type FakeSource = {
  buffer: { samples: Float32Array } | null;
  startedAt: number | null;
  stopped: boolean;
  onended: (() => void) | null;
};

export class FakeAudioContext implements PlaybackContext {
  currentTime = 0;
  state: string;
  destination = {};
  sources: FakeSource[] = [];
  bufferRates: number[] = [];
  closed = false;
  failCreateBuffer = false;

  constructor(private readonly resumes: "running" | "suspended" | "reject" = "running") {
    this.state = "suspended";
  }

  createBuffer(_channels: number, length: number, sampleRate: number) {
    if (this.failCreateBuffer) throw new Error("NotSupportedError");
    this.bufferRates.push(sampleRate);
    const samples = new Float32Array(length);
    return { samples, getChannelData: () => samples };
  }

  createBufferSource() {
    const source: FakeSource & {
      connect(): void;
      disconnect(): void;
      start(when?: number): void;
      stop(): void;
    } = {
      buffer: null,
      startedAt: null,
      stopped: false,
      onended: null,
      connect() {},
      disconnect() {},
      start(when = 0) {
        source.startedAt = when;
      },
      stop() {
        source.stopped = true;
      },
    };
    this.sources.push(source);
    return source as unknown as ReturnType<PlaybackContext["createBufferSource"]>;
  }

  async resume(): Promise<void> {
    if (this.resumes === "reject") throw new Error("NotAllowedError");
    this.state = this.resumes;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.state = "closed";
  }

  /** Finishes every source that has started (as the browser does when it has played). */
  finishAll(): void {
    for (const source of this.sources) if (source.startedAt !== null && !source.stopped) source.onended?.();
  }
}
