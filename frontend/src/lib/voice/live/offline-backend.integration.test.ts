/*
 * The live assistant page's logic against a real backend in OFFLINE mode (no Gemini, no cost).
 *
 * Skipped unless VAANIDESK_LIVE_WS_URL is set. To run it, start a backend in offline mode with a
 * throwaway demo store (so the confirmed test writes do not land in your demo data):
 *
 *   cd backend
 *   LIVE_VOICE_ENABLED=true LIVE_VOICE_MODE=offline DEMO_STORE_PATH=/tmp/vaanidesk-it/store.json \
 *     .venv/bin/uvicorn app.main:app --port 8011
 *
 *   cd frontend
 *   VAANIDESK_LIVE_WS_URL=ws://localhost:8011/api/v1/voice/live npx vitest run offline-backend
 *
 * The test refuses to continue if the session is not in offline mode.
 */
import { afterAll, describe, expect, it } from "vitest";

import { LiveConnection, type SocketLike } from "@/lib/voice/live/connection";
import { LiveController, type ControllerDeps } from "@/lib/voice/live/controller";
import { INITIAL_LIVE_STATE, liveReducer, type LiveState, type TranscriptEntry } from "@/lib/voice/live/machine";

const URL = process.env.VAANIDESK_LIVE_WS_URL;
const ORIGIN = process.env.VAANIDESK_LIVE_ORIGIN ?? "http://localhost:3000";

/** Node's WebSocket, sending the Origin header a browser on the frontend's address would send. */
type NodeWebSocket = new (url: string, init: { headers: Record<string, string> }) => SocketLike;

function connect() {
  const box = { state: INITIAL_LIVE_STATE as LiveState };
  const deps: ControllerDeps = {
    support: () => ({ websocket: true, microphone: false, audioOutput: false }),
    createConnection: (url, handlers) =>
      new LiveConnection(url, handlers, {
        createSocket: (u) => new (globalThis.WebSocket as unknown as NodeWebSocket)(u, { headers: { Origin: ORIGIN } }),
      }),
    createPlayer: () => ({ unlock: async () => "unavailable", play: () => {}, stop: () => {}, setMuted: () => {}, close: async () => {} }),
    createMicrophone: () => {
      throw new Error("no microphone in this test");
    },
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const controller: LiveController = new LiveController(
    URL!,
    (event) => {
      box.state = liveReducer(box.state, event);
      controller.sync(box.state);
    },
    () => {},
    deps,
  );
  return { controller, box };
}

async function until(box: { state: LiveState }, done: (s: LiveState) => boolean, what: string, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!done(box.state)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}. State: ${JSON.stringify(box.state, null, 1).slice(0, 1500)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const lastAssistant = (state: LiveState) =>
  [...state.entries].reverse().find((e): e is Extract<TranscriptEntry, { kind: "message" }> => e.kind === "message" && e.role === "assistant")?.text ?? "";
const resolutions = (state: LiveState) => state.entries.filter((e) => e.kind === "resolution");

describe.skipIf(!URL)("live assistant against a real offline backend", () => {
  const { controller, box } = connect();
  afterAll(() => controller.dispose());

  async function ask(text: string) {
    expect(controller.sendText(text)).toBe(true);
    await until(box, (s) => !s.awaitingReply, `the reply to "${text}"`);
  }

  it("connects in offline mode (and refuses to go on otherwise)", async () => {
    controller.start();
    await until(box, (s) => s.connection === "open" || s.failure !== null, "ready");
    expect(box.state.failure).toBeNull();
    if (box.state.session?.mode !== "offline") {
      controller.end();
      throw new Error("The backend is not in offline mode; stopping before any request.");
    }
    expect(box.state.session.accepts).toEqual(["text"]);
  });

  it("task 1: checks stock", async () => {
    await ask("stock of copper wire 2.5");
    expect(lastAssistant(box.state)).toMatch(/Copper wire 2\.5 .* coils available/);
    expect(box.state.entries.some((e) => e.kind === "tool" && e.name === "check_product_stock" && e.outcome === "found")).toBe(true);
  });

  it("task 2: answers a policy question from the documents", async () => {
    await ask("What is the return window?");
    expect(lastAssistant(box.state)).toContain("According to");
  });

  it("task 3: records a stock update only after the Confirm button", async () => {
    await ask("received 20 coils of 2.5 copper wire, supplier delivery");
    const pending = box.state.pending;
    expect(pending?.details).toMatchObject({ kind: "stock_update", adjustment: "received", quantity: 20 });
    if (pending?.details?.kind !== "stock_update") throw new Error("no stock update card");
    expect(pending.details.resultingQty).toBe(pending.details.previousQty + 20);
    controller.confirm(pending.actionId);
    expect(box.state.pendingRequest?.choice).toBe("confirm");
    await until(box, (s) => s.pending === null, "the backend's answer to Confirm");
    expect(resolutions(box.state).at(-1)).toMatchObject({
      outcome: "executed",
      result: { recordId: expect.stringMatching(/^ADJ-\d{4,}$/), confirmedVia: "button", execution: "local-demo" },
    });
  });

  it("task 4a: a reorder request is cancelled and nothing is saved", async () => {
    await ask("reorder 100 coils of 4 sq mm wire");
    const pending = box.state.pending;
    expect(pending?.details).toMatchObject({ kind: "workflow", workflow: "reorder_request", quantity: 100 });
    controller.cancel(pending!.actionId);
    await until(box, (s) => s.pending === null, "the backend's answer to Cancel");
    expect(resolutions(box.state).at(-1)).toMatchObject({ outcome: "cancelled" });
  });

  it("task 4b: an out-of-stock report is confirmed by a typed yes, through the backend's gate", async () => {
    await ask("report MCB 32 A out of stock");
    expect(box.state.pending?.details).toMatchObject({ kind: "workflow", workflow: "report_out_of_stock" });
    await ask("yes");
    expect(box.state.pending).toBeNull();
    expect(resolutions(box.state).at(-1)).toMatchObject({
      outcome: "executed",
      result: { recordId: expect.stringMatching(/^WF-\d{4,}$/), confirmedVia: "voice", execution: "simulated" },
    });
  });

  it("an unclear reply does not confirm", async () => {
    await ask("reorder 50 coils of 4 sq mm wire");
    const id = box.state.pending?.actionId;
    expect(id).toBeDefined();
    await ask("maybe later");
    expect(box.state.pending?.actionId).toBe(id);
    expect(box.state.entries.some((e) => e.kind === "tool" && e.outcome === "not_confirmed")).toBe(true);
  });

  it("ends cleanly; the unconfirmed request is cancelled by the backend", async () => {
    controller.end();
    await until(box, (s) => s.connection === "closed", "the session to close");
    expect(box.state.endReason).toBe("client_ended");
    expect(box.state.failure).toBeNull();
    expect(resolutions(box.state).at(-1)).toMatchObject({ outcome: "cancelled" });
  });
});
