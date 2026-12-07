import { liveSubprotocols } from "@/lib/api/access";
import {
  encodeClientMessage,
  isSendableActionId,
  MAX_AUDIO_FRAME_BYTES,
  MAX_CONTROL_FRAME_BYTES,
  MAX_TYPED_LENGTH,
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from "@/lib/voice/live/protocol";

/** How long to wait for the backend's `ready` before giving up. */
export const READY_TIMEOUT_MS = 10_000;
/** How long to wait for the backend to close after `end` before closing from this side. */
export const END_GRACE_MS = 3_000;

export type ConnectionHandlers = {
  onMessage: (message: ServerMessage) => void;
  /** One binary frame of the spoken reply (PCM16 LE, 24 kHz). */
  onAudio: (pcm: ArrayBuffer) => void;
  /** No `ready` arrived in time; the socket has been closed. */
  onTimeout: () => void;
  /** The socket closed (from either side). Called once. */
  onClose: (code: number) => void;
};

/** The parts of the browser WebSocket this module uses (so tests can pass a fake). */
export type SocketLike = {
  readyState: number;
  binaryType: string;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  send(data: string | ArrayBuffer): void;
  close(code?: number): void;
};

export type ConnectionOptions = {
  createSocket?: (url: string) => SocketLike;
  readyTimeoutMs?: number;
  endGraceMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

const OPEN = 1;

/**
 * One live session's WebSocket. Never reconnects by itself: a new session is a deliberate
 * user action (in Gemini mode every session is billed), so a dropped connection is reported
 * and left closed.
 */
export class LiveConnection {
  private socket: SocketLike | null = null;
  private ready = false;
  private closed = false;
  private readyTimer: unknown = null;
  private endTimer: unknown = null;
  private readonly createSocket: (url: string) => SocketLike;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly readyTimeoutMs: number;
  private readonly endGraceMs: number;

  constructor(
    private readonly url: string,
    private readonly handlers: ConnectionHandlers,
    options: ConnectionOptions = {},
  ) {
    this.createSocket = options.createSocket ?? ((u) => new WebSocket(u, liveSubprotocols()) as unknown as SocketLike);
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.readyTimeoutMs = options.readyTimeoutMs ?? READY_TIMEOUT_MS;
    this.endGraceMs = options.endGraceMs ?? END_GRACE_MS;
  }

  /** Opens the socket. Throws only if the browser refuses the URL outright. */
  open(): void {
    if (this.socket || this.closed) return;
    const socket = this.createSocket(this.url);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.readyTimer = this.setTimer(() => {
      if (this.ready || this.closed) return;
      this.handlers.onTimeout();
      this.shutdown();
    }, this.readyTimeoutMs);

    socket.onmessage = (event) => {
      if (this.closed) return;
      const { data } = event;
      if (data instanceof ArrayBuffer) {
        if (this.ready) this.handlers.onAudio(data);
        return;
      }
      if (typeof data !== "string") return;
      const message = parseServerMessage(data);
      if (message === null) return; // Unknown or malformed frame: ignored, never acted on.
      if (message.type === "ready") {
        this.ready = true;
        this.clear("readyTimer");
      }
      this.handlers.onMessage(message);
    };
    // Errors always come with a close event; the close handler reports the outcome.
    socket.onerror = () => {};
    socket.onclose = (event) => this.finish(event.code);
  }

  get isReady(): boolean {
    return this.ready && !this.closed && this.socket?.readyState === OPEN;
  }

  sendText(text: string): boolean {
    const trimmed = text.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_TYPED_LENGTH) return false;
    return this.sendControl({ type: "text", text: trimmed });
  }

  startAudio(): boolean {
    return this.sendControl({ type: "audio_start" });
  }

  /** One frame of PCM16 LE 16 kHz audio (whole samples, at most one second). */
  sendAudio(frame: ArrayBuffer): boolean {
    if (!this.isReady || frame.byteLength === 0 || frame.byteLength % 2 || frame.byteLength > MAX_AUDIO_FRAME_BYTES) {
      return false;
    }
    this.socket!.send(frame);
    return true;
  }

  endAudio(): boolean {
    return this.sendControl({ type: "audio_end" });
  }

  confirm(actionId: string): boolean {
    return isSendableActionId(actionId) && this.sendControl({ type: "confirm_action", action_id: actionId });
  }

  cancel(actionId: string): boolean {
    return isSendableActionId(actionId) && this.sendControl({ type: "cancel_action", action_id: actionId });
  }

  /** The "Hand off to a person" button: the backend proposes a handoff (it still needs Confirm). */
  requestHandoff(): boolean {
    return this.sendControl({ type: "request_handoff" });
  }

  /**
   * Asks the backend to end the session (it cancels any unconfirmed action, says `ended` and
   * closes). Closes from this side if the backend has not closed within the grace period.
   */
  end(): void {
    if (this.closed) return;
    if (!this.sendControl({ type: "end" })) {
      this.shutdown();
      return;
    }
    this.endTimer = this.setTimer(() => this.shutdown(), this.endGraceMs);
  }

  /** Closes immediately (leaving the page). The backend treats it as a disconnect. */
  close(): void {
    this.shutdown();
  }

  private sendControl(message: ClientMessage): boolean {
    if (!this.isReady) return false;
    const frame = encodeClientMessage(message);
    if (new TextEncoder().encode(frame).length > MAX_CONTROL_FRAME_BYTES) return false;
    this.socket!.send(frame);
    return true;
  }

  private shutdown(): void {
    const socket = this.socket;
    if (socket && !this.closed) {
      try {
        socket.close(1000);
      } catch {
        // Already closing.
      }
    }
    // Report now rather than wait: a socket that never opened may not fire close promptly.
    this.finish(1000);
  }

  private finish(code: number): void {
    if (this.closed) return;
    this.closed = true;
    this.clear("readyTimer");
    this.clear("endTimer");
    if (this.socket) {
      this.socket.onmessage = null;
      this.socket.onclose = null;
      this.socket.onerror = null;
    }
    this.handlers.onClose(code);
  }

  private clear(timer: "readyTimer" | "endTimer"): void {
    if (this[timer] !== null) {
      this.clearTimer(this[timer]);
      this[timer] = null;
    }
  }
}
