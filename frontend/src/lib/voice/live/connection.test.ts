import { beforeEach, describe, expect, it } from "vitest";

import { END_GRACE_MS, LiveConnection, READY_TIMEOUT_MS } from "@/lib/voice/live/connection";
import type { ServerMessage } from "@/lib/voice/live/protocol";
import { FakeSocket, FakeTimers, READY_MESSAGE } from "@/lib/voice/live/testing";

function setup() {
  const timers = new FakeTimers();
  const log = { messages: [] as ServerMessage[], audio: [] as ArrayBuffer[], timeouts: 0, closes: [] as number[] };
  const connection = new LiveConnection(
    "ws://localhost:8000/api/v1/voice/live",
    {
      onMessage: (m) => log.messages.push(m),
      onAudio: (a) => log.audio.push(a),
      onTimeout: () => log.timeouts++,
      onClose: (code) => log.closes.push(code),
    },
    { createSocket: (url) => new FakeSocket(url), setTimer: timers.setTimer, clearTimer: timers.clearTimer },
  );
  connection.open();
  const socket = FakeSocket.instances.at(-1)!;
  return { connection, socket, timers, log };
}

beforeEach(() => {
  FakeSocket.instances = [];
});

describe("LiveConnection", () => {
  it("opens one socket to the URL, receiving binary as ArrayBuffer", () => {
    const { socket, connection } = setup();
    connection.open(); // Opening twice does nothing.
    expect(FakeSocket.instances).toHaveLength(1);
    expect(socket.url).toBe("ws://localhost:8000/api/v1/voice/live");
    expect(socket.binaryType).toBe("arraybuffer");
  });

  it("becomes ready on `ready` and passes messages on", () => {
    const { socket, connection, log } = setup();
    socket.serverOpens();
    expect(connection.isReady).toBe(false);
    socket.serverSends(READY_MESSAGE());
    expect(connection.isReady).toBe(true);
    socket.serverSends({ type: "transcript", role: "assistant", text: "Hello" });
    expect(log.messages.map((m) => m.type)).toEqual(["ready", "transcript"]);
  });

  it("ignores malformed or unknown frames", () => {
    const { socket, log } = setup();
    socket.serverOpens();
    socket.serverSends("{not json");
    socket.serverSends({ type: "mystery" });
    expect(log.messages).toEqual([]);
  });

  it("passes reply audio on only after `ready`", () => {
    const { socket, log } = setup();
    socket.serverOpens();
    socket.serverSends(new ArrayBuffer(4));
    expect(log.audio).toHaveLength(0);
    socket.serverSends(READY_MESSAGE());
    socket.serverSends(new ArrayBuffer(4));
    expect(log.audio).toHaveLength(1);
  });

  it("times out if `ready` never comes, and closes", () => {
    const { socket, timers, log } = setup();
    socket.serverOpens();
    timers.advance(READY_TIMEOUT_MS);
    expect(log.timeouts).toBe(1);
    expect(socket.closedWith).toBe(1000);
    expect(log.closes).toEqual([1000]);
  });

  it("does not time out once ready", () => {
    const { socket, timers, log } = setup();
    socket.serverOpens();
    socket.serverSends(READY_MESSAGE());
    timers.advance(READY_TIMEOUT_MS * 2);
    expect(log.timeouts).toBe(0);
  });

  it("reports the close code once, and never reconnects", () => {
    const { socket, log } = setup();
    socket.serverOpens();
    socket.serverSends({ type: "error", code: "disabled", message: "x" });
    socket.serverCloses(4403);
    socket.serverCloses(4403);
    expect(log.closes).toEqual([4403]);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("sends nothing before `ready`", () => {
    const { socket, connection } = setup();
    socket.serverOpens();
    expect(connection.sendText("hello")).toBe(false);
    expect(connection.startAudio()).toBe(false);
    expect(socket.sent).toEqual([]);
  });

  it("sends the protocol's control messages once ready", () => {
    const { socket, connection } = setup();
    socket.serverOpens();
    socket.serverSends(READY_MESSAGE());
    expect(connection.sendText("  stock of copper wire  ")).toBe(true);
    expect(connection.startAudio()).toBe(true);
    expect(connection.sendAudio(new ArrayBuffer(3200))).toBe(true);
    expect(connection.endAudio()).toBe(true);
    expect(connection.confirm("ACT-1")).toBe(true);
    expect(connection.cancel("ACT-2")).toBe(true);
    expect(socket.controls).toEqual([
      { type: "text", text: "stock of copper wire" },
      { type: "audio_start" },
      { type: "audio_end" },
      { type: "confirm_action", action_id: "ACT-1" },
      { type: "cancel_action", action_id: "ACT-2" },
    ]);
    expect(socket.audioFrames.map((f) => f.byteLength)).toEqual([3200]);
  });

  it("refuses frames the backend would reject", () => {
    const { socket, connection } = setup();
    socket.serverOpens();
    socket.serverSends(READY_MESSAGE());
    expect(connection.sendText("   ")).toBe(false);
    expect(connection.sendText("x".repeat(501))).toBe(false);
    expect(connection.sendAudio(new ArrayBuffer(3))).toBe(false); // Not whole samples.
    expect(connection.sendAudio(new ArrayBuffer(32_002))).toBe(false); // Over one second.
    expect(connection.confirm("")).toBe(false);
    expect(socket.sent).toEqual([]);
  });

  it("end: asks the backend to end, then closes if it has not within the grace period", () => {
    const { socket, connection, timers, log } = setup();
    socket.serverOpens();
    socket.serverSends(READY_MESSAGE());
    connection.end();
    expect(socket.controls.at(-1)).toEqual({ type: "end" });
    expect(log.closes).toEqual([]);
    timers.advance(END_GRACE_MS);
    expect(socket.closedWith).toBe(1000);
    expect(log.closes).toEqual([1000]);
  });

  it("end before `ready` just closes", () => {
    const { socket, connection, log } = setup();
    connection.end();
    expect(socket.closedWith).toBe(1000);
    expect(log.closes).toEqual([1000]);
  });

  it("close: closes now, and ignores anything the socket says afterwards", () => {
    const { socket, connection, log } = setup();
    socket.serverOpens();
    socket.serverSends(READY_MESSAGE());
    connection.close();
    socket.serverSends({ type: "transcript", role: "assistant", text: "late" });
    expect(log.messages.map((m) => m.type)).toEqual(["ready"]);
    expect(log.closes).toEqual([1000]);
    expect(connection.isReady).toBe(false);
  });
});
