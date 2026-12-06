import { describe, expect, it } from "vitest";

import { CAPTURE_WORKLET_SOURCE, classifyMicError, detectLiveSupport, MicError } from "@/lib/voice/live/microphone";

const domError = (name: string) => Object.assign(new Error(name), { name });

describe("classifyMicError", () => {
  it.each([
    ["NotAllowedError", "permission_denied"],
    ["PermissionDeniedError", "permission_denied"],
    ["SecurityError", "permission_denied"],
    ["NotFoundError", "no_microphone"],
    ["OverconstrainedError", "no_microphone"],
    ["NotReadableError", "mic_busy"],
    ["AbortError", "mic_busy"],
    ["TypeError", "unsupported"],
    ["SomethingNew", "mic_failed"],
  ])("%s → %s", (name, problem) => {
    expect(classifyMicError(domError(name))).toBe(problem);
  });

  it("keeps an already classified problem, and copes with non-errors", () => {
    expect(classifyMicError(new MicError("unsupported"))).toBe("unsupported");
    expect(classifyMicError("boom")).toBe("mic_failed");
    expect(classifyMicError(null)).toBe("mic_failed");
  });
});

describe("detectLiveSupport", () => {
  const full = {
    WebSocket: function WebSocket() {},
    AudioContext: function AudioContext() {},
    isSecureContext: true,
    navigator: { mediaDevices: { getUserMedia: () => {} } },
  };

  it("finds everything in a modern browser on localhost", () => {
    expect(detectLiveSupport(full)).toEqual({ websocket: true, microphone: true, audioOutput: true });
  });

  it("accepts the prefixed AudioContext (older Safari)", () => {
    expect(detectLiveSupport({ ...full, AudioContext: undefined, webkitAudioContext: function () {} }).audioOutput).toBe(true);
  });

  it("has no microphone on an insecure page or without getUserMedia", () => {
    expect(detectLiveSupport({ ...full, isSecureContext: false }).microphone).toBe(false);
    expect(detectLiveSupport({ ...full, navigator: {} }).microphone).toBe(false);
  });

  it("reports a browser without WebSocket or Web Audio", () => {
    expect(detectLiveSupport({})).toEqual({ websocket: false, microphone: false, audioOutput: false });
  });
});

describe("capture worklet", () => {
  it("registers the processor the capture code creates", () => {
    expect(CAPTURE_WORKLET_SOURCE).toContain('registerProcessor("vaanidesk-pcm-capture"');
    expect(CAPTURE_WORKLET_SOURCE).toContain("this.port.postMessage");
  });
});
