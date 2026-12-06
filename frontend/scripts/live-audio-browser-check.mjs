#!/usr/bin/env node
/*
 * Real-browser check of the live assistant's audio path, against the backend's LOCAL AUDIO TEST
 * mode (LIVE_VOICE_MODE=fake_audio). No Gemini, no cloud, no cost.
 *
 * It starts its own backend (fake_audio mode, throwaway demo store, GOOGLE_CLOUD_PROJECT blanked
 * so Gemini could not open even by mistake) and its own `next dev`, then drives a real Chromium
 * over the DevTools protocol (no npm packages) through the actual /assistant/live page:
 * microphone permission granted / denied, push-to-talk by mouse, keyboard and tap, the audio
 * frames on the wire, transcripts, reply playback, sound blocked by the autoplay policy, and
 * releasing the microphone at the end of a session. A few browser limitations that Chromium
 * cannot produce for real (no microphone device, no Web Audio, no WebSocket, no media API) are
 * simulated by stubbing that API inside the real page, and reported as "simulated".
 *
 * The microphone is Chromium's built-in fake device (--use-fake-device-for-media-stream): the
 * computer's real microphone is never opened.
 *
 * Usage (from frontend/):
 *   node scripts/live-audio-browser-check.mjs
 * Options (environment variables):
 *   CHROME_PATH    Chromium/Chrome binary (default: Playwright's cached Chrome for Testing, then
 *                  /Applications/Google Chrome.app). Nothing is downloaded.
 *   BACKEND_PORT   default 8011       FRONTEND_PORT  default 3011
 *   HEADED=1       show the browser window (you will hear the test chime)
 */
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BACKEND_DIR = path.resolve(FRONTEND_DIR, "../backend");
const BACKEND_PORT = Number(process.env.BACKEND_PORT ?? 8011);
const FRONTEND_PORT = Number(process.env.FRONTEND_PORT ?? 3011);
const ORIGIN = `http://localhost:${FRONTEND_PORT}`;
const PAGE_URL = `${ORIGIN}/assistant/live`;
const HEADED = process.env.HEADED === "1";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const work = mkdtempSync(path.join(tmpdir(), "vaanidesk-audio-check-"));
const children = [];
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const child of children) child.kill("SIGKILL");
    process.exit(130);
  });
}

// --- Processes -----------------------------------------------------------------------------

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = path.join(homedir(), "Library/Caches/ms-playwright");
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()) {
      const candidate = path.join(cache, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
      if (existsSync(candidate)) return candidate;
      const x64 = path.join(cache, dir, "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
      if (existsSync(x64)) return x64;
    }
  }
  const system = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (existsSync(system)) return system;
  throw new Error("No Chromium found. Set CHROME_PATH (nothing is downloaded by this script).");
}

function start(name, command, args, options, readyPattern, timeoutMs) {
  const log = createWriteStream(path.join(work, `${name}.log`));
  const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  return new Promise((resolve, reject) => {
    let seen = "";
    const timer = setTimeout(() => reject(new Error(`${name} did not start in time. Log: ${path.join(work, `${name}.log`)}`)), timeoutMs);
    const onData = (data) => {
      log.write(data);
      seen += data;
      const match = seen.match(readyPattern);
      if (match) {
        clearTimeout(timer);
        resolve({ child, match });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`${name} exited (${code}). Log: ${path.join(work, `${name}.log`)}`));
    });
  });
}

function startBackend() {
  return start(
    "backend",
    path.join(BACKEND_DIR, ".venv/bin/uvicorn"),
    ["app.main:app", "--host", "127.0.0.1", "--port", String(BACKEND_PORT)],
    {
      cwd: BACKEND_DIR,
      env: {
        ...process.env,
        // Process variables override backend/.env (which is left untouched).
        ENVIRONMENT: "local",
        LIVE_VOICE_ENABLED: "true",
        LIVE_VOICE_MODE: "fake_audio",
        GOOGLE_CLOUD_PROJECT: "", // Gemini mode would refuse to open without it.
        CORS_ALLOWED_ORIGINS: ORIGIN,
        DEMO_STORE_PATH: path.join(work, "demo", "store.json"),
      },
    },
    /Application startup complete/,
    30_000,
  );
}

function startFrontend() {
  return start(
    "frontend",
    path.join(FRONTEND_DIR, "node_modules/.bin/next"),
    ["dev", "--port", String(FRONTEND_PORT)],
    {
      cwd: FRONTEND_DIR,
      env: { ...process.env, NEXT_PUBLIC_API_BASE_URL: `http://localhost:${BACKEND_PORT}`, NEXT_TELEMETRY_DISABLED: "1" },
    },
    /Ready in|ready started|Local:\s+http/i,
    90_000,
  );
}

async function startChrome() {
  const { match } = await start(
    "chrome",
    findChrome(),
    [
      ...(HEADED ? [] : ["--headless=new"]),
      "--remote-debugging-port=0",
      `--user-data-dir=${path.join(work, "chrome-profile")}`,
      "--use-fake-device-for-media-stream", // Chromium's fake microphone, never the real one.
      "--use-mock-keychain",
      "--password-store=basic",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-default-apps",
      "about:blank",
    ],
    {},
    /DevTools listening on (ws:\S+)/,
    30_000,
  );
  return match[1];
}

// --- DevTools protocol ---------------------------------------------------------------------

class Cdp {
  static async connect(url) {
    const cdp = new Cdp(new WebSocket(url));
    await new Promise((resolve, reject) => {
      cdp.ws.onopen = resolve;
      cdp.ws.onerror = reject;
    });
    return cdp;
  }

  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.calls = new Map();
    this.listeners = new Set();
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== undefined) {
        const call = this.calls.get(message.id);
        this.calls.delete(message.id);
        if (message.error) call?.reject(new Error(`${call.method}: ${message.error.message}`));
        else call?.resolve(message.result);
      } else {
        for (const listener of this.listeners) listener(message);
      }
    };
  }

  send(method, params = {}, sessionId, timeoutMs = 30_000) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        reject(new Error(`${method}: no answer from the browser in ${timeoutMs / 1000} s`));
      }, timeoutMs);
      this.calls.set(id, {
        method,
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
    });
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** What the page script records: microphone streams it was given, and every UI state change. */
const OBSERVER = `
(() => {
  const vd = (window.__vd = { streams: [], gumCalls: 0, states: [] });
  const md = navigator.mediaDevices;
  if (md && typeof md.getUserMedia === "function" && !window.__vdStub) {
    const original = md.getUserMedia.bind(md);
    md.getUserMedia = async (constraints) => {
      vd.gumCalls++;
      vd.constraints = constraints;
      const stream = await original(constraints);
      vd.streams.push(stream);
      return stream;
    };
  }
  const snapshot = () => {
    const q = (s) => document.querySelector(s);
    const talk = q('[data-control="push-to-talk"]');
    const sound = q('[data-control="enable-sound"]') ? "blocked"
      : q("[data-sound]") ? q("[data-sound]").dataset.sound
      : q('[data-control="mute"]') ? (q('[data-control="mute"]').getAttribute("aria-pressed") === "true" ? "muted" : "on")
      : "none";
    return JSON.stringify({
      phase: q("[data-live-phase]")?.dataset.livePhase ?? null,
      mode: q("[data-live-mode]")?.dataset.liveMode ?? null,
      mic: q("[data-mic-status]")?.dataset.micStatus ?? null,
      notice: q("[data-notice]")?.dataset.notice ?? null,
      talk: talk ? (talk.getAttribute("aria-pressed") === "true" ? "pressed" : "idle") : "none",
      sound,
    });
  };
  let last = "";
  setInterval(() => {
    if (!document.body) return;
    const now = snapshot();
    if (now !== last) { last = now; vd.states.push({ t: performance.now(), ...JSON.parse(now) }); }
  }, 15);
})();
`;

const STUBS = {
  /** getUserMedia fails as on a computer with no microphone (simulated). */
  noDevice: `window.__vdStub = true; window.__vdGum = 0; if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { window.__vdGum++; throw new DOMException("Requested device not found", "NotFoundError"); };`,
  /** No media API at all, as on an insecure (non-https) address or an old browser (simulated). */
  noMediaApi: `window.__vdStub = true; Object.defineProperty(Navigator.prototype, "mediaDevices", { get: () => undefined, configurable: true });`,
  /** A browser without Web Audio (simulated). */
  noWebAudio: `delete window.AudioContext; delete window.webkitAudioContext;`,
};

class Page {
  static async open(cdp, { permission = "granted", stub = null } = {}) {
    const { browserContextId } = await cdp.send("Target.createBrowserContext", { disposeOnDetach: true });
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(cdp, sessionId, browserContextId, targetId);
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Network.enable");
    await page.send("WebAudio.enable");
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    if (stub) await page.send("Page.addScriptToEvaluateOnNewDocument", { source: STUBS[stub] });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: OBSERVER });
    await cdp.send("Browser.setPermission", { permission: { name: "microphone" }, setting: permission, origin: ORIGIN, browserContextId });
    await page.send("Page.navigate", { url: PAGE_URL });
    await page.waitFor(
      `(() => { const b = document.querySelector('[data-control="start-session"]'); return !!b && Object.keys(b).some((k) => k.startsWith("__reactFiber")); })()`,
      "the page to load and hydrate",
      90_000,
    );
    await page.waitUntilStable();
    return page;
  }

  constructor(cdp, sessionId, browserContextId, targetId) {
    Object.assign(this, { cdp, sessionId, browserContextId, targetId });
    this.voiceSockets = new Set();
    /** The URL of every live-voice WebSocket the page opened. */
    this.voiceSocketUrls = [];
    /** Every live-voice WebSocket frame: { dir: "sent"|"received", t, text?, bytes? } */
    this.frames = [];
    this.socketClosed = false;
    this.contexts = new Map(); // WebAudio contexts: id -> { state, nodes: Map<type, n>, destroyed }
    this.consoleErrors = [];
    /** console.error / console.warn output (React hydration warnings land here). */
    this.consoleMessages = [];
    this.remounts = 0;
    this.stopListening = cdp.on((message) => {
      if (message.sessionId !== sessionId) return;
      this.onEvent(message.method, message.params);
    });
  }

  send(method, params) {
    return this.cdp.send(method, params, this.sessionId);
  }

  onEvent(method, p) {
    switch (method) {
      case "Network.webSocketCreated":
        if (p.url.includes("/api/v1/voice/live")) {
          this.voiceSockets.add(p.requestId);
          this.voiceSocketUrls.push(p.url);
        }
        break;
      case "Network.webSocketFrameSent":
      case "Network.webSocketFrameReceived": {
        if (!this.voiceSockets.has(p.requestId)) break;
        const dir = method.endsWith("Sent") ? "sent" : "received";
        const { opcode, payloadData } = p.response;
        this.frames.push(opcode === 2 ? { dir, t: p.timestamp, bytes: Buffer.from(payloadData, "base64") } : { dir, t: p.timestamp, text: payloadData });
        break;
      }
      case "Network.webSocketClosed":
        if (this.voiceSockets.has(p.requestId)) this.socketClosed = true;
        break;
      case "WebAudio.contextCreated":
        this.contexts.set(p.context.contextId, { state: p.context.contextState, nodes: new Map(), destroyed: false });
        break;
      case "WebAudio.contextChanged": {
        const c = this.contexts.get(p.context.contextId);
        if (c) c.state = p.context.contextState;
        break;
      }
      case "WebAudio.contextWillBeDestroyed": {
        const c = this.contexts.get(p.contextId);
        if (c) c.destroyed = true;
        break;
      }
      case "WebAudio.audioNodeCreated": {
        const c = this.contexts.get(p.node.contextId);
        if (c) c.nodes.set(p.node.nodeType, (c.nodes.get(p.node.nodeType) ?? 0) + 1);
        break;
      }
      case "Runtime.consoleAPICalled":
        if (p.type === "error" || p.type === "warning") {
          this.consoleMessages.push(`${p.type}: ${p.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)}`);
        }
        break;
      case "Runtime.exceptionThrown":
        this.consoleErrors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
        break;
    }
  }

  async eval(expression, { userGesture = false } = {}) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture });
    if (result.exceptionDetails) throw new Error(`Page error: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    return result.result.value;
  }

  async waitFor(expression, what, timeoutMs = 8_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await this.eval(expression).catch(() => null);
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}. Last UI state: ${JSON.stringify(await this.uiState().catch(() => null))}`);
      await sleep(25);
    }
  }

  /**
   * Waits until the Start button has been the same DOM node for a while. Right after hydration
   * the dev page can re-render once more; a click in that window lands on a discarded button.
   */
  async waitUntilStable(quietMs = 1_000, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    await this.eval(`(() => { const b = document.querySelector('[data-control="start-session"]'); if (b) b.__vdMark = 1; })()`);
    let since = Date.now();
    for (;;) {
      await sleep(100);
      const same = await this.eval(`!!document.querySelector('[data-control="start-session"]')?.__vdMark`).catch(() => false);
      if (!same) {
        this.remounts++;
        await this.eval(`(() => { const b = document.querySelector('[data-control="start-session"]'); if (b) b.__vdMark = 1; })()`).catch(() => {});
        since = Date.now();
      } else if (Date.now() - since >= quietMs) {
        return;
      }
      if (Date.now() > deadline) throw new Error("The page kept re-rendering its Start button");
    }
  }

  uiState() {
    return this.eval("window.__vd.states.at(-1)");
  }

  async waitForUi(predicate, what, timeoutMs) {
    return this.waitFor(`(() => { const s = window.__vd.states.at(-1); return !!s && (${predicate})(s); })()`, what, timeoutMs);
  }

  /** Phases seen since state index `from`. */
  async phasesSince(from) {
    return this.eval(`[...new Set(window.__vd.states.slice(${from}).map((s) => s.phase))]`);
  }

  stateCount() {
    return this.eval("window.__vd.states.length");
  }

  async center(selector) {
    const point = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!point) throw new Error(`No element ${selector}`);
    return point;
  }

  async mouse(type, { x, y }) {
    await this.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  }

  /** A real (trusted) click: counts as a user gesture. */
  async click(selector) {
    const point = await this.center(selector);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await this.mouse("mousePressed", point);
    await this.mouse("mouseReleased", point);
  }

  async holdTalk(ms) {
    const point = await this.center('[data-control="push-to-talk"]');
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await this.mouse("mousePressed", point);
    await sleep(ms);
    const during = await this.uiState();
    await this.mouse("mouseReleased", point);
    return during;
  }

  async key(type, key) {
    const keys = { " ": { code: "Space", windowsVirtualKeyCode: 32 }, Enter: { code: "Enter", windowsVirtualKeyCode: 13, text: "\r" } };
    await this.send("Input.dispatchKeyEvent", { type, key, ...keys[key] });
  }

  async type(text) {
    await this.click('input[id$="-input"]');
    await this.send("Input.insertText", { text });
    await this.key("keyDown", "Enter");
    await this.key("keyUp", "Enter");
  }

  async close() {
    if (this.remounts || this.consoleMessages.length) {
      process.stdout.write(`  · page remounted its Start button ${this.remounts}× after hydration; console: ${this.consoleMessages.slice(0, 5).join(" | ") || "none"}\n`);
    }
    this.stopListening();
    await this.cdp.send("Target.closeTarget", { targetId: this.targetId }).catch(() => {});
    await this.cdp.send("Target.disposeBrowserContext", { browserContextId: this.browserContextId }).catch(() => {});
  }

  // --- Reading what happened on the wire ---

  controlsSent(from = 0) {
    return this.frames.slice(from).filter((f) => f.dir === "sent" && f.text).map((f) => JSON.parse(f.text));
  }

  messagesReceived(from = 0) {
    return this.frames.slice(from).filter((f) => f.dir === "received" && f.text).map((f) => JSON.parse(f.text));
  }

  binarySent(from = 0) {
    return this.frames.slice(from).filter((f) => f.dir === "sent" && f.bytes).map((f) => f.bytes);
  }

  binaryReceived(from = 0) {
    return this.frames.slice(from).filter((f) => f.dir === "received" && f.bytes).map((f) => f.bytes);
  }

  async waitForMessage(type, from, what = type, timeoutMs = 8_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.messagesReceived(from).find((m) => m.type === type);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for the backend's ${what}`);
      await sleep(20);
    }
  }

  /** The playback context: the Web Audio context that created AudioBufferSourceNodes. */
  playbackContexts() {
    return [...this.contexts.values()].filter((c) => c.nodes.has("AudioBufferSource"));
  }

  captureContexts() {
    return [...this.contexts.values()].filter((c) => c.nodes.has("MediaStreamAudioSource"));
  }

  bufferSources() {
    return this.playbackContexts().reduce((n, c) => n + c.nodes.get("AudioBufferSource"), 0);
  }
}

// --- Checks -----------------------------------------------------------------------------------

const results = [];
let current = null;

function check(ok, label, detail = "") {
  current.checks.push({ ok: Boolean(ok), label, detail });
}

const ONLY = process.env.ONLY ?? "";

async function scenario(name, kind, body) {
  if (ONLY && !name.toLowerCase().includes(ONLY.toLowerCase())) return;
  current = { name, kind, checks: [], error: null };
  results.push(current);
  process.stdout.write(`\n▶ ${name} (${kind})\n`);
  let timer;
  try {
    await Promise.race([
      body(),
      new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("scenario took longer than 120 s")), 120_000))),
    ]);
  } catch (error) {
    current.error = error.message;
  } finally {
    clearTimeout(timer);
  }
  for (const c of current.checks) process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.label}${c.detail ? ` — ${c.detail}` : ""}\n`);
  if (current.error) process.stdout.write(`  ✗ stopped: ${current.error}\n`);
}

/** Refuses to go on unless the backend said it is the local audio test (never Gemini). */
async function startSession(page, { trusted = true } = {}) {
  const from = page.frames.length;
  if (trusted) await page.click('[data-control="start-session"]');
  else await page.eval(`document.querySelector('[data-control="start-session"]').click()`, { userGesture: false });
  const ready = await page.waitForMessage("ready", from, "ready message", 15_000).catch(async (error) => {
    const shot = await page.send("Page.captureScreenshot", { format: "png" }).catch(() => null);
    const file = path.join(work, `no-ready-${Date.now()}.png`);
    if (shot) writeFileSync(file, Buffer.from(shot.data, "base64"));
    const states = await page.eval("JSON.stringify(window.__vd.states.slice(-6))").catch((e) => e.message);
    throw new Error(`${error.message}. Sockets ${page.voiceSockets.size}, frames ${page.frames.length - from}, url ${await page.eval("location.href").catch(() => "?")}, states ${states}, errors ${page.consoleErrors.join(" | ")}, screenshot ${file}`);
  });
  if (ready.mode !== "fake_audio") {
    await page.close();
    throw new Error(`SAFETY STOP: the backend reported mode "${ready.mode}", not "fake_audio". Nothing more was sent.`);
  }
  await page.waitForUi((s) => s.phase === "ready", "the ready phase");
  return ready;
}

const pcmPeak = (bytes) => {
  let peak = 0;
  for (let i = 0; i + 1 < bytes.length; i += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)));
  return peak;
};

/** Checks one push-to-talk turn on the wire; returns its sent audio bytes. */
function checkTurnFrames(page, from, label, heldMs) {
  const sent = page.frames.slice(from).filter((f) => f.dir === "sent");
  const startIndex = sent.findIndex((f) => f.text && JSON.parse(f.text).type === "audio_start");
  const endIndex = sent.findIndex((f) => f.text && JSON.parse(f.text).type === "audio_end");
  const audio = sent.filter((f) => f.bytes).map((f) => f.bytes);
  const inside = sent.slice(startIndex + 1, endIndex).filter((f) => f.bytes).length;
  check(startIndex >= 0 && endIndex > startIndex, `${label}: audio_start … audio_end sent in order`);
  check(inside === audio.length && audio.length > 0, `${label}: every audio frame is inside the turn`, `${audio.length} frames`);
  const sizes = audio.map((b) => b.length);
  const body = sizes.slice(0, -1);
  check(body.every((n) => n === 3200) && sizes.at(-1) <= 3200 && sizes.at(-1) % 2 === 0, `${label}: 100 ms frames of 3,200 bytes (last ≤ 3,200, even)`, `sizes ${[...new Set(sizes)].join(", ")}`);
  const total = sizes.reduce((a, b) => a + b, 0);
  const seconds = total / 32000;
  check(seconds > 0.2 && seconds <= heldMs / 1000 + 0.35, `${label}: duration fits 16 kHz PCM16 for a ${heldMs} ms hold`, `${seconds.toFixed(2)} s from ${total} bytes`);
  const peak = Math.max(...audio.map(pcmPeak));
  check(peak > 500, `${label}: audio is not silent (fake microphone signal arrived)`, `peak ${peak}/32767`);
  return { frames: audio.length, total };
}

async function checkReply(page, from, label, turn) {
  const done = await page.waitForMessage("turn_complete", from, "turn_complete", 10_000);
  const messages = page.messagesReceived(from);
  const user = messages.filter((m) => m.type === "transcript" && m.role === "user").map((m) => m.text).join("");
  const assistant = messages.filter((m) => m.type === "transcript" && m.role === "assistant").map((m) => m.text).join("");
  if (turn) {
    const expected = `Local audio test: heard ${(turn.total / 32000).toFixed(1)} s of audio in ${turn.frames} frame${turn.frames === 1 ? "" : "s"}.`;
    check(user === expected, `${label}: backend measured exactly what was sent`, user);
  }
  check(assistant === "Local audio test reply. You should hear a short two-tone chime. No Gemini call was made.", `${label}: assistant transcript received`);
  const audio = page.binaryReceived(from);
  check(audio.length === 8 && audio.every((b) => b.length === 4800), `${label}: 8 reply audio chunks of 4,800 bytes (24 kHz PCM16)`, `${audio.length} chunks`);
  check(Boolean(done), `${label}: turn_complete received`);
  return { user, assistant };
}

async function transcriptText(page) {
  return page.eval(`document.querySelector('[role="log"]')?.innerText ?? ""`);
}

// --- Scenarios ----------------------------------------------------------------------------------

async function grantedScenario(cdp) {
  const page = await Page.open(cdp, { permission: "granted" });
  try {
    const before = await page.uiState();
    check(before.mode === "unknown" && page.voiceSockets.size === 0, "nothing connects before Start session");
    const ready = await startSession(page);
    check(ready.mode === "fake_audio" && ready.accepts.includes("audio"), "backend session is the local audio test", `mode ${ready.mode}`);
    check(
      page.voiceSocketUrls.length === 1 && !page.voiceSocketUrls[0].includes("accept_billing"),
      "Start session does not accept billing (only the billed-session button does)",
      page.voiceSocketUrls.join(" "),
    );
    check(!(await page.eval(`!!document.querySelector("[data-billed-session], [data-control='start-billed-session']")`)), "no billed-session banner or button in the local audio test");
    check(await page.eval(`!!document.querySelector("[data-local-audio-test]")`), "page shows the “Local testing only” banner");
    check((await page.eval(`document.querySelector("[data-live-mode]").textContent`)).includes("Local audio test · not Gemini"), "mode badge says “Local audio test · not Gemini”");
    check((await page.eval("window.__vd.gumCalls")) === 0, "microphone not requested before the talk button");

    // Turn 1: mouse hold (also opens the microphone).
    let from = page.frames.length;
    let mark = await page.stateCount();
    const during = await page.holdTalk(1500);
    check(during.talk === "pressed" && during.phase === "listening", "holding: talk button pressed, phase listening", JSON.stringify(during));
    check(during.mic === "ready", "holding: microphone ready (permission granted)");
    const constraints = await page.eval("window.__vd.constraints");
    check(constraints?.audio?.channelCount === 1 && constraints.audio.echoCancellation === true, "getUserMedia asked for mono audio with echo cancellation");
    await page.waitForMessage("turn_complete", from, "turn 1 reply", 10_000);
    const turn1 = checkTurnFrames(page, from, "Turn 1 (mouse hold)", 1500);
    await checkReply(page, from, "Turn 1", turn1);
    await page.waitForUi((s) => s.phase === "ready", "ready after the reply", 8_000);
    let phases = await page.phasesSince(mark);
    check(phases.includes("speaking"), "UI showed “Speaking…” while the chime played", phases.join(" → "));
    const playback = page.playbackContexts();
    check(playback.length === 1 && playback[0].state === "running", "reply played on a running AudioContext", JSON.stringify([...page.contexts.values()].map((c) => ({ state: c.state, nodes: Object.fromEntries(c.nodes) }))));
    check(page.bufferSources() === 8, "8 audio buffers scheduled for playback", `${page.bufferSources()}`);
    const log = await transcriptText(page);
    check(log.includes("Local audio test: heard") && log.includes("No Gemini call was made."), "transcript panel shows both sides");
    check(log.includes("Simulated · local audio test, not Gemini") && !log.includes("AI · "), "assistant replies are tagged “Simulated · local audio test, not Gemini”, never AI");
    check(page.binarySent().length === turn1.frames, "no audio is sent after the button is released");

    // Turn 2: keyboard (Space) hold. The microphone stays open; no second prompt.
    await page.eval(`document.querySelector('[data-control="push-to-talk"]').focus()`);
    from = page.frames.length;
    await page.key("keyDown", " ");
    await sleep(1200);
    const keyDuring = await page.uiState();
    await page.key("keyUp", " ");
    check(keyDuring.talk === "pressed", "Space held: recording");
    await page.waitForMessage("turn_complete", from, "turn 2 reply", 10_000);
    const turn2 = checkTurnFrames(page, from, "Turn 2 (Space hold)", 1200);
    check(turn2.total / 32000 > 0.8, "Turn 2: microphone already open, so the whole hold was captured", `${(turn2.total / 32000).toFixed(2)} s`);
    await checkReply(page, from, "Turn 2", turn2);
    await page.waitForUi((s) => s.phase === "ready", "ready after turn 2", 8_000);

    // Turn 3: tap to start, tap again to send.
    from = page.frames.length;
    const talk = await page.center('[data-control="push-to-talk"]');
    await page.mouse("mousePressed", talk);
    await page.mouse("mouseReleased", talk);
    await sleep(900);
    const latched = await page.uiState();
    check(latched.talk === "pressed" && latched.phase === "listening", "tap: recording stays on after release (latched)");
    await page.mouse("mousePressed", talk);
    await page.mouse("mouseReleased", talk);
    await page.waitForMessage("turn_complete", from, "turn 3 reply", 10_000);
    const turn3 = checkTurnFrames(page, from, "Turn 3 (tap, tap)", 1300);
    await checkReply(page, from, "Turn 3", turn3);
    await page.waitForUi((s) => s.phase === "ready", "ready after turn 3", 8_000);
    check((await page.eval("window.__vd.gumCalls")) === 1, "microphone was requested once for the whole session");
    check((await page.eval(`window.__vd.streams[0].getAudioTracks().every((t) => t.readyState === "live")`)) === true, "between turns the microphone stays open (reused, nothing sent)");

    // Interrupting the reply by talking over it.
    from = page.frames.length;
    await page.type("hello from the browser check");
    await page.waitForUi((s) => s.phase === "speaking", "the typed reply to start playing", 8_000);
    mark = await page.stateCount();
    const interruptFrom = page.frames.length;
    await page.holdTalk(700);
    const interrupted = await page.waitForMessage("interrupted", interruptFrom, "interrupted", 5_000).catch(() => null);
    check(page.controlsSent(from).some((c) => c.type === "text" && c.text === "hello from the browser check"), "typed message sent as a text frame");
    check(Boolean(interrupted), "talking over the reply: backend sent `interrupted`");
    phases = await page.phasesSince(mark);
    check(phases[0] === "listening" || phases.includes("listening"), "talking over the reply: playback stopped and listening began", phases.join(" → "));
    await page.waitForMessage("turn_complete", interruptFrom, "reply after interruption", 10_000);
    await page.waitForUi((s) => s.phase === "ready", "ready after interruption", 8_000);

    // Mute: the reply arrives as text, nothing is played.
    await page.click('[data-control="mute"]');
    await page.waitForUi((s) => s.sound === "muted", "muted");
    const sourcesBefore = page.bufferSources();
    from = page.frames.length;
    await page.type("muted test");
    await page.waitForMessage("turn_complete", from, "muted reply", 10_000);
    await sleep(300);
    check(page.bufferSources() === sourcesBefore, "Sound off: reply audio arrives but is not played", `${page.binaryReceived(from).length} chunks received, ${page.bufferSources() - sourcesBefore} played`);
    await page.click('[data-control="mute"]');
    await page.waitForUi((s) => s.sound === "on", "sound back on");

    // End session: the backend ends it, the microphone is released.
    from = page.frames.length;
    await page.click('[data-control="end-session"]');
    const ended = await page.waitForMessage("ended", from, "ended", 8_000);
    await page.waitForUi((s) => s.phase === "ended", "the ended phase", 8_000);
    await page.waitFor(`window.__vd.streams[0].getAudioTracks().every((t) => t.readyState === "ended")`, "the microphone track to stop", 5_000).catch(() => {});
    await sleep(300);
    check(page.controlsSent(from).some((c) => c.type === "end"), "End session sends `end`");
    check(ended.reason === "client_ended", "backend replies `ended: client_ended`");
    check(page.socketClosed, "WebSocket closed");
    check((await page.eval(`window.__vd.streams.every((s) => s.getAudioTracks().every((t) => t.readyState === "ended"))`)) === true, "microphone track stopped (device released)");
    const capture = page.captureContexts();
    check(capture.length === 1 && (capture[0].destroyed || capture[0].state === "closed"), "capture AudioContext closed", JSON.stringify(capture.map((c) => ({ state: c.state, destroyed: c.destroyed }))));
    const final = await page.uiState();
    check(final.talk === "none" && (await page.eval(`!!document.querySelector('[data-control="start-session"]')`)), "talk button gone, “Start new session” offered");
    check(page.consoleErrors.length === 0, "no uncaught page errors", page.consoleErrors.join(" | "));
  } finally {
    await page.close();
  }
}

async function deniedScenario(cdp) {
  const page = await Page.open(cdp, { permission: "denied" });
  try {
    await startSession(page);
    const from = page.frames.length;
    await page.holdTalk(800);
    await page.waitForUi((s) => s.notice === "permission_denied", "the permission notice", 8_000);
    const state = await page.uiState();
    check(state.mic === "blocked", "microphone status: blocked");
    check(state.notice === "permission_denied", "notice explains the permission was denied");
    check((await page.eval(`document.querySelector("[data-notice]").textContent`)).length > 20, "notice has explanatory text", await page.eval(`document.querySelector("[data-notice]").textContent`));
    check(!page.controlsSent(from).some((c) => c.type === "audio_start") && page.binarySent(from).length === 0, "no audio_start and no audio frames sent");
    check(state.phase === "ready", "session stays open");
    const typedFrom = page.frames.length;
    await page.type("typed instead of spoken");
    await checkReply(page, typedFrom, "Typed fallback", null);
    await page.waitForUi((s) => s.phase === "ready", "ready", 8_000);
    check(page.bufferSources() === 8, "reply still played without a microphone");
    await page.click('[data-control="end-session"]');
    await page.waitForUi((s) => s.phase === "ended", "ended", 8_000);
  } finally {
    await page.close();
  }
}

async function soundBlockedScenario(cdp) {
  const page = await Page.open(cdp, { permission: "granted" });
  try {
    // Start without a user gesture (a script click): the autoplay policy keeps sound suspended.
    await startSession(page, { trusted: false });
    await sleep(300);
    const contexts = [...page.contexts.values()];
    check(contexts.length === 1 && contexts[0].state === "suspended", "without a user gesture the browser keeps the AudioContext suspended", JSON.stringify(contexts.map((c) => c.state)));
    let from = page.frames.length;
    await page.type("sound blocked test");
    await page.waitForMessage("turn_complete", from, "reply", 10_000);
    await page.waitForUi((s) => s.sound === "blocked", "sound blocked", 5_000).catch(() => {});
    let state = await page.uiState();
    check(state.sound === "blocked", "page detects that sound is blocked and offers “Enable sound”", `sound ${state.sound}`);
    check(state.notice === "sound_blocked", "notice says sound is blocked", `notice ${state.notice}`);
    check(page.bufferSources() === 0, "nothing was played while blocked");
    check((await transcriptText(page)).includes("No Gemini call was made."), "reply still shown as text");
    await page.click('[data-control="enable-sound"]');
    await page.waitForUi((s) => s.sound === "on", "sound on after Enable sound", 5_000).catch(() => {});
    state = await page.uiState();
    check(state.sound === "on", "“Enable sound” (a real click) turns sound on", `sound ${state.sound}`);
    from = page.frames.length;
    await page.type("sound enabled test");
    await page.waitForMessage("turn_complete", from, "reply", 10_000);
    await page.waitForUi((s) => s.phase === "ready", "ready", 8_000);
    const playback = page.playbackContexts();
    check(page.bufferSources() === 8 && playback[0]?.state === "running", "next reply plays", `${page.bufferSources()} buffers, context ${playback[0]?.state}`);
    await page.click('[data-control="end-session"]');
    await page.waitForUi((s) => s.phase === "ended", "ended", 8_000);
  } finally {
    await page.close();
  }
}

async function leavePageScenario(cdp) {
  const page = await Page.open(cdp, { permission: "granted" });
  try {
    await startSession(page);
    const from = page.frames.length;
    await page.holdTalk(800);
    await page.waitForMessage("turn_complete", from, "reply", 10_000);
    check((await page.eval(`window.__vd.streams[0]?.getAudioTracks()[0]?.readyState`)) === "live", "microphone open during the session");
    // Client-side navigation away (the page's own back link): the component unmounts.
    await page.click('a[href="/assistant"]');
    await page.waitFor(`location.pathname === "/assistant"`, "navigation to /assistant", 30_000);
    await page.waitFor(`window.__vd.streams[0].getAudioTracks()[0].readyState === "ended"`, "the microphone track to stop", 5_000).catch(() => {});
    await sleep(500);
    check((await page.eval(`window.__vd.streams[0].getAudioTracks()[0].readyState`)) === "ended", "leaving the page stops the microphone");
    check(page.socketClosed, "leaving the page closes the WebSocket");
    check(page.contexts.size > 0 && [...page.contexts.values()].every((c) => c.destroyed || c.state === "closed"), "leaving the page closes every AudioContext", JSON.stringify([...page.contexts.values()].map((c) => ({ state: c.state, destroyed: c.destroyed }))));
  } finally {
    await page.close();
  }
}

async function noDeviceScenario(cdp) {
  const page = await Page.open(cdp, { permission: "granted", stub: "noDevice" });
  try {
    await startSession(page);
    const from = page.frames.length;
    await page.holdTalk(600);
    await page.waitForUi((s) => s.notice === "no_microphone", "the no-microphone notice", 8_000);
    const state = await page.uiState();
    check(state.notice === "no_microphone", "NotFoundError → “no microphone” notice", await page.eval(`document.querySelector("[data-notice]").textContent`));
    check(page.binarySent(from).length === 0 && !page.controlsSent(from).some((c) => c.type === "audio_start"), "no audio sent");
    check(state.phase === "ready", "session stays open for typing");
  } finally {
    await page.close();
  }
}

async function noMediaApiScenario(cdp) {
  const page = await Page.open(cdp, { permission: "granted", stub: "noMediaApi" });
  try {
    const micText = await page
      .waitFor(`(() => { const t = document.querySelector("[data-mic-status]")?.textContent ?? ""; return t.includes("not available") ? t : null; })()`, "the microphone support text", 5_000)
      .catch(() => page.eval(`document.querySelector("[data-mic-status]")?.textContent ?? ""`));
    check(micText.includes("Microphone not available here"), "before a session: “Microphone not available here”", micText);
    await startSession(page);
    const from = page.frames.length;
    const hasTalk = await page.eval(`!!document.querySelector('[data-control="push-to-talk"]')`);
    if (hasTalk) {
      await page.holdTalk(500);
      await page.waitForUi((s) => s.notice !== null, "a notice", 5_000).catch(() => {});
    }
    const state = await page.uiState();
    const unavailableText = await page.eval(`document.querySelector("[data-talk-unavailable]")?.textContent ?? ""`);
    check(!hasTalk || state.notice === "unsupported", hasTalk ? "pressing talk explains the browser can't record here" : "talk area explains the browser can't record here", hasTalk ? `notice ${state.notice}` : unavailableText);
    check(page.binarySent(from).length === 0, "no audio sent");
  } finally {
    await page.close();
  }
}

async function noWebAudioScenario(cdp) {
  const page = await Page.open(cdp, { permission: "granted", stub: "noWebAudio" });
  try {
    await startSession(page);
    await page.waitForUi((s) => s.sound === "unavailable", "sound unavailable", 5_000).catch(() => {});
    const state = await page.uiState();
    check(state.sound === "unavailable", "“Sound not supported in this browser” shown", `sound ${state.sound}`);
    const from = page.frames.length;
    await page.type("no web audio");
    await checkReply(page, from, "Text-only reply", null);
    check((await transcriptText(page)).includes("No Gemini call was made."), "reply shown as text");
    check(page.consoleErrors.length === 0, "no uncaught page errors", page.consoleErrors.join(" | "));
  } finally {
    await page.close();
  }
}

// --- Main ---------------------------------------------------------------------------------------

async function main() {
  process.stdout.write(`Local audio test (fake_audio backend, no Gemini). Work folder: ${work}\n`);
  await startBackend();
  process.stdout.write(`backend: fake_audio mode on 127.0.0.1:${BACKEND_PORT}\n`);
  await startFrontend();
  process.stdout.write(`frontend: next dev on ${ORIGIN}\n`);
  const cdp = await Cdp.connect(await startChrome());
  const version = await cdp.send("Browser.getVersion");
  process.stdout.write(`browser: ${version.product} (${HEADED ? "window" : "headless"}, fake microphone)\n`);

  await scenario("Microphone granted: push-to-talk, frames, transcript, playback, end", "real browser", () => grantedScenario(cdp));
  if (results.some((r) => r.error?.startsWith("SAFETY STOP"))) return;
  await scenario("Microphone permission denied", "real browser", () => deniedScenario(cdp));
  await scenario("Sound blocked by the autoplay policy", "real browser", () => soundBlockedScenario(cdp));
  await scenario("Leaving the page mid-session", "real browser", () => leavePageScenario(cdp));
  await scenario("No microphone device (getUserMedia → NotFoundError)", "simulated in a real browser", () => noDeviceScenario(cdp));
  await scenario("No media API (insecure address or old browser)", "simulated in a real browser", () => noMediaApiScenario(cdp));
  await scenario("No Web Audio (sound unsupported)", "simulated in a real browser", () => noWebAudioScenario(cdp));
  await cdp.send("Browser.close").catch(() => {});

  const backendLog = readFileSync(path.join(work, "backend.log"), "utf8");
  const turns = backendLog.split("\n").filter((l) => l.includes("Local audio test turn:"));
  process.stdout.write(`\nBackend measured ${turns.length} spoken turns:\n${turns.map((l) => `  ${l.replace(/^.*Local audio test turn: /, "")}`).join("\n")}\n`);
  if (/gemini/i.test(backendLog.replace(/Gemini call/g, ""))) process.stdout.write("  (note: the backend log mentions Gemini; check it)\n");
}

let exitCode = 0;
try {
  await main();
} catch (error) {
  process.stdout.write(`\nFAILED: ${error.message}\n`);
  exitCode = 1;
} finally {
  for (const child of children) child.kill("SIGTERM");
  await sleep(500);
  for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
}

const failed = results.flatMap((r) => [...r.checks.filter((c) => !c.ok).map((c) => `${r.name}: ${c.label}`), ...(r.error ? [`${r.name}: ${r.error}`] : [])]);
const passed = results.reduce((n, r) => n + r.checks.filter((c) => c.ok).length, 0);
process.stdout.write(`\n${passed} checks passed, ${failed.length} failed.\n${failed.map((f) => `  ✗ ${f}`).join("\n")}\n`);
if (failed.length === 0 && exitCode === 0) rmSync(work, { recursive: true, force: true });
else process.stdout.write(`Logs kept in ${work}\n`);
process.exit(failed.length || exitCode ? 1 : 0);
