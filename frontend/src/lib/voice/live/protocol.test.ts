import { describe, expect, it } from "vitest";

import { RECORDED_MESSAGES } from "@/lib/voice/live/fixtures";
import {
  billedSocketUrl,
  CLOSE_CODES,
  encodeClientMessage,
  isSendableActionId,
  languageSocketUrl,
  liveSocketUrl,
  parseServerMessage,
  parseTimestamp,
} from "@/lib/voice/live/protocol";

/** Every backend message of a recorded offline session (see fixtures/index.ts). */
const RECORDED = RECORDED_MESSAGES;
const parse = (raw: unknown) => parseServerMessage(JSON.stringify(raw));

describe("parseServerMessage on a recorded offline session", () => {
  it("understands every message the backend sent", () => {
    for (const raw of RECORDED) expect(parse(raw), JSON.stringify(raw)).not.toBeNull();
  });

  it("reads `ready`", () => {
    expect(parse(RECORDED[0])).toEqual({
      type: "ready",
      sessionId: expect.stringMatching(/^LIVE-/),
      mode: "offline",
      // Recorded before the backend reported the reply language.
      language: null,
      accepts: ["text"],
      maxSessionSeconds: 600,
      inputSampleRate: 16000,
      outputSampleRate: 24000,
    });
  });

  it("reads a pending stock update with all its details", () => {
    const raw = RECORDED.find((m) => m.type === "pending_action" && (m.action as { kind: string }).kind === "stock_update");
    const message = parse(raw);
    expect(message?.type).toBe("pending_action");
    if (message?.type !== "pending_action") return;
    expect(message.action).toMatchObject({
      actionId: expect.stringMatching(/^ACT-/),
      kind: "stock_update",
      readback: expect.stringContaining("Stock goes from 64 coils to 84 coils"),
      details: {
        kind: "stock_update",
        productId: "PRD-002",
        sku: "WC-CU25-90",
        unit: "coil",
        adjustment: "received",
        quantity: 20,
        reason: "supplier delivery",
        previousQty: 64,
        resultingQty: 84,
        statusBefore: "in-stock",
        statusAfter: "in-stock",
      },
    });
    // Python isoformat with microseconds and an offset still parses.
    expect(message.action.expiresAtMs).toBe(Date.parse(String((raw!.action as { expires_at: string }).expires_at).replace(/(\.\d{3})\d+/, "$1")));
  });

  it("reads pending workflows (reorder with quantity, out-of-stock report without)", () => {
    const workflows = RECORDED.filter((m) => m.type === "pending_action" && (m.action as { kind: string }).kind === "workflow")
      .map(parse)
      .map((m) => (m?.type === "pending_action" ? m.action.details : null));
    expect(workflows).toEqual([
      expect.objectContaining({ kind: "workflow", workflow: "reorder_request", quantity: 100, sku: "WC-CU40-90" }),
      expect.objectContaining({ kind: "workflow", workflow: "report_out_of_stock", quantity: null, availableQty: 0 }),
    ]);
  });

  it("reads resolutions: executed (button and voice) and cancelled", () => {
    const resolved = RECORDED.filter((m) => m.type === "action_resolved").map(parse);
    expect(resolved).toEqual([
      expect.objectContaining({
        outcome: "executed",
        result: expect.objectContaining({ recordId: "ADJ-0001", confirmedVia: "button", execution: "local-demo" }),
      }),
      expect.objectContaining({ outcome: "cancelled", result: expect.objectContaining({ outcome: "cancelled" }) }),
      expect.objectContaining({
        outcome: "executed",
        result: expect.objectContaining({ recordId: "WF-0001", confirmedVia: "voice", execution: "simulated" }),
      }),
    ]);
  });

  it("drops the backend's error text and keeps only the code", () => {
    const errors = RECORDED.filter((m) => m.type === "error").map(parse);
    expect(errors).toEqual([
      { type: "error", code: "action_not_pending" },
      { type: "error", code: "audio_not_supported" },
    ]);
  });
});

describe("parseServerMessage for the local audio test mode", () => {
  it("reads a `fake_audio` ready that takes audio and text", () => {
    const raw = { type: "ready", session_id: "LIVE-FAKE0001", mode: "fake_audio", accepts: ["audio", "text"], max_session_seconds: 600, input_sample_rate: 16000, output_sample_rate: 24000 };
    expect(parse(raw)).toEqual({
      type: "ready",
      sessionId: "LIVE-FAKE0001",
      mode: "fake_audio",
      language: null,
      accepts: ["audio", "text"],
      maxSessionSeconds: 600,
      inputSampleRate: 16000,
      outputSampleRate: 24000,
    });
  });
});

describe("the session's reply language", () => {
  const READY = { type: "ready", session_id: "LIVE-1", mode: "gemini", accepts: ["audio"], max_session_seconds: 600, input_sample_rate: 16000, output_sample_rate: 24000 };

  it.each(["mr-IN", "hi-IN", "en-IN"])("reads %s from `ready`", (language) => {
    expect(parse({ ...READY, language })).toMatchObject({ type: "ready", language });
  });

  it("keeps a ready with an unknown language, but without the language", () => {
    expect(parse({ ...READY, language: "fr-FR" })).toMatchObject({ type: "ready", language: null });
  });

  it("languageSocketUrl sets the language parameter and keeps billing acceptance", () => {
    const plain = liveSocketUrl("http://localhost:8000")!;
    expect(languageSocketUrl(plain, "mr-IN")).toBe("ws://localhost:8000/api/v1/voice/live?language=mr-IN");
    expect(languageSocketUrl(languageSocketUrl(plain, "mr-IN"), "hi-IN")).toBe("ws://localhost:8000/api/v1/voice/live?language=hi-IN");
    expect(languageSocketUrl(billedSocketUrl(plain), "en-IN")).toBe("ws://localhost:8000/api/v1/voice/live?accept_billing=gemini&language=en-IN");
  });
});

describe("parseServerMessage on unexpected input", () => {
  it.each([
    ["not JSON", "{oops"],
    ["an array", "[]"],
    ["an unknown type", JSON.stringify({ type: "surprise" })],
    ["ready with an unknown mode", JSON.stringify({ type: "ready", session_id: "X", mode: "cloud", accepts: [], max_session_seconds: 1, input_sample_rate: 1, output_sample_rate: 1 })],
    ["a transcript without text", JSON.stringify({ type: "transcript", role: "user" })],
    ["a transcript from someone else", JSON.stringify({ type: "transcript", role: "system", text: "hi" })],
    ["a pending action without an id", JSON.stringify({ type: "pending_action", action: { kind: "workflow", readback: "x" } })],
    ["a resolution without an id", JSON.stringify({ type: "action_resolved", outcome: "executed" })],
  ])("ignores %s", (_, frame) => {
    expect(parseServerMessage(frame)).toBeNull();
  });

  it("keeps a pending action whose details it does not know, without details", () => {
    const message = parseServerMessage(
      JSON.stringify({ type: "pending_action", action: { action_id: "ACT-1", kind: "workflow", readback: "Do it.", details: { odd: true }, expires_at: "never" } }),
    );
    expect(message).toEqual({
      type: "pending_action",
      action: { actionId: "ACT-1", kind: "workflow", readback: "Do it.", details: null, expiresAtMs: null },
    });
  });

  it("maps unknown error codes and end reasons to `unknown`", () => {
    expect(parseServerMessage(JSON.stringify({ type: "error", code: "kaboom", message: "Traceback ..." }))).toEqual({ type: "error", code: "unknown" });
    expect(parseServerMessage(JSON.stringify({ type: "ended", reason: "meteor" }))).toEqual({ type: "ended", reason: "unknown" });
  });
});

describe("client messages and URLs", () => {
  it("encodes client messages in the backend's field names", () => {
    expect(JSON.parse(encodeClientMessage({ type: "confirm_action", action_id: "ACT-1" }))).toEqual({ type: "confirm_action", action_id: "ACT-1" });
    expect(JSON.parse(encodeClientMessage({ type: "text", text: "hi" }))).toEqual({ type: "text", text: "hi" });
  });

  it("checks action ids against the backend's length limit", () => {
    expect(isSendableActionId("ACT-12345678")).toBe(true);
    expect(isSendableActionId("")).toBe(false);
    expect(isSendableActionId("A".repeat(41))).toBe(false);
  });

  it.each([
    ["http://localhost:8000", "ws://localhost:8000/api/v1/voice/live"],
    ["http://localhost:8000/", "ws://localhost:8000/api/v1/voice/live"],
    ["https://api.example.com", "wss://api.example.com/api/v1/voice/live"],
    ["https://example.com/backend/", "wss://example.com/backend/api/v1/voice/live"],
  ])("derives the socket URL from %s", (base, expected) => {
    expect(liveSocketUrl(base)).toBe(expected);
  });

  it.each(["", "localhost:8000", "ftp://example.com"])("rejects the base URL %j", (base) => {
    expect(liveSocketUrl(base)).toBeNull();
  });

  it("parses timestamps defensively", () => {
    expect(parseTimestamp("2026-12-05T19:57:44.115584+05:30")).toBe(Date.parse("2026-12-05T19:57:44.115+05:30"));
    expect(parseTimestamp("later")).toBeNull();
    expect(parseTimestamp(42)).toBeNull();
  });
});

describe("billed Gemini sessions", () => {
  it("understands the backend's billing refusal (error code and close code)", () => {
    expect(parse({ type: "error", code: "billing_not_accepted", message: "..." })).toEqual({
      type: "error",
      code: "billing_not_accepted",
    });
    expect(CLOSE_CODES.billingNotAccepted).toBe(4402);
  });

  it("billedSocketUrl adds accept_billing=gemini and nothing else", () => {
    const plain = liveSocketUrl("http://localhost:8000")!;
    expect(plain).not.toContain("accept_billing");
    expect(billedSocketUrl(plain)).toBe("ws://localhost:8000/api/v1/voice/live?accept_billing=gemini");
    expect(billedSocketUrl(billedSocketUrl(plain))).toBe("ws://localhost:8000/api/v1/voice/live?accept_billing=gemini");
  });
});
