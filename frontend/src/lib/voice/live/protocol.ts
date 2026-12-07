/*
 * The live voice WebSocket protocol (`/api/v1/voice/live`), mirrored from
 * backend/app/schemas/live.py. Keep the two in step.
 *
 * Browser → backend: JSON text frames (one ClientMessage each), and binary frames of push-to-talk
 * audio (16-bit little-endian mono PCM at 16 kHz) sent only between `audio_start` and `audio_end`.
 * Backend → browser: JSON text frames (one ServerMessage each), and binary frames of the spoken
 * reply (16-bit little-endian mono PCM at 24 kHz).
 *
 * Server frames are untrusted input: `parseServerMessage` checks every field it uses and returns
 * null for anything it does not recognise, so the UI never acts on a malformed frame.
 */

/** Longest typed message, in characters (MAX_TYPED_LENGTH). */
export const MAX_TYPED_LENGTH = 500;
/** Largest JSON frame the browser may send, in bytes (MAX_CONTROL_FRAME_BYTES). */
export const MAX_CONTROL_FRAME_BYTES = 4_096;
/** Largest audio frame, in bytes: one second of 16 kHz PCM16 (MAX_AUDIO_FRAME_BYTES). */
export const MAX_AUDIO_FRAME_BYTES = 32_000;
/** Longest push-to-talk turn, in seconds (MAX_AUDIO_SECONDS_PER_TURN). */
export const MAX_AUDIO_SECONDS_PER_TURN = 30;
/** Push-to-talk audio sample rate the backend expects (INPUT_AUDIO_RATE). */
export const INPUT_SAMPLE_RATE = 16_000;
/** Sample rate of the spoken reply (OUTPUT_AUDIO_RATE). */
export const OUTPUT_SAMPLE_RATE = 24_000;
/** Longest action id the backend accepts on Confirm/Cancel. */
const MAX_ACTION_ID_LENGTH = 40;

/** Close codes the backend uses (app/api/routes/voice.py). */
export const CLOSE_CODES = {
  normal: 1000,
  /** Origin not allowed or not a loopback connection: refused at the handshake. */
  policy: 1008,
  /** Gemini mode, and the URL did not accept billing: refused before anything reached Gemini. */
  billingNotAccepted: 4402,
  disabled: 4403,
  busy: 4409,
  /** Deployed demo: the hourly or daily cap on billed Gemini sessions is reached. */
  limitReached: 4429,
  modelUnavailable: 4503,
} as const;

/**
 * `fake_audio` is the backend's local audio test mode (backend/app/services/live/fake_audio.py):
 * it takes push-to-talk audio like Gemini mode but replies with a fixed transcript and a test
 * chime. No Gemini call, local testing only; the page labels it as such.
 */
export type LiveMode = "offline" | "gemini" | "fake_audio";
export type InputKind = "text" | "audio";

/**
 * The reply languages the user can choose on the page, in display order (LIVE_LANGUAGES). Sent as
 * the socket URL's `language` parameter; it holds for the whole session.
 */
export const LIVE_LANGUAGES = ["mr-IN", "hi-IN", "en-IN"] as const;
export type LiveLanguage = (typeof LIVE_LANGUAGES)[number];
/** Selected when the page opens. */
export const DEFAULT_LIVE_LANGUAGE: LiveLanguage = "en-IN";
export const isLiveLanguage = (value: unknown): value is LiveLanguage => LIVE_LANGUAGES.some((l) => l === value);

export type EndReason =
  | "client_ended"
  | "client_disconnected"
  | "time_limit"
  | "turn_limit"
  | "model_closed"
  | "model_error";

export type ErrorCode =
  | "disabled"
  | "billing_not_accepted"
  | "busy"
  /** The deployed demo's hourly or daily cap on billed Gemini sessions is reached. */
  | "limit_reached"
  | "model_unavailable"
  | "invalid_message"
  | "frame_too_large"
  | "text_not_supported"
  | "audio_not_supported"
  | "audio_outside_turn"
  | "audio_too_long"
  | "action_not_pending"
  /** The "Hand off to a person" button was refused (this conversation already has a handoff). */
  | "handoff_refused";

const END_REASONS: readonly EndReason[] = [
  "client_ended",
  "client_disconnected",
  "time_limit",
  "turn_limit",
  "model_closed",
  "model_error",
];
const ERROR_CODES: readonly ErrorCode[] = [
  "disabled",
  "billing_not_accepted",
  "busy",
  "limit_reached",
  "model_unavailable",
  "invalid_message",
  "frame_too_large",
  "text_not_supported",
  "audio_not_supported",
  "audio_outside_turn",
  "audio_too_long",
  "action_not_pending",
  "handoff_refused",
];

export type StockUpdateDetails = {
  kind: "stock_update";
  productId: string;
  sku: string;
  productName: string;
  unit: string;
  adjustment: "received" | "issued" | "correction";
  quantity: number;
  reason: string;
  previousQty: number;
  resultingQty: number;
  statusBefore: string;
  statusAfter: string;
};

export type WorkflowDetails = {
  kind: "workflow";
  workflow: "reorder_request" | "report_out_of_stock";
  productId: string;
  sku: string;
  productName: string;
  unit: string;
  quantity: number | null;
  note: string | null;
  availableQty: number;
  reorderLevel: number;
};

/** A handoff to a person (backend app/services/handoff.py HandoffPlan.details()). */
export type HandoffDetails = {
  kind: "handoff";
  reason: string;
  intent: string;
  urgency: "normal" | "urgent";
  /** local_queue: saved locally, nobody contacted. webhook: also POSTed once to HANDOFF_WEBHOOK_URL. */
  destination: "local_queue" | "webhook";
  /** Read-back of an action that was awaiting confirmation when the handoff was proposed. */
  pendingAction: string | null;
};

/** A proposed write awaiting the user's confirmation (the backend's PendingAction.view()). */
export type PendingAction = {
  actionId: string;
  kind: "stock_update" | "workflow" | "handoff";
  /** The backend's read-back, built from the validated proposal (not from the model's words). */
  readback: string;
  /** Structured details, or null if the backend sent a shape this page does not know. */
  details: StockUpdateDetails | WorkflowDetails | HandoffDetails | null;
  /** When the backend drops the action unconfirmed (epoch ms), or null if unreadable. */
  expiresAtMs: number | null;
};

/** What the backend says happened to a pending action (ActionExecuted, ActionFailed, ...). */
export type ActionResult = {
  outcome: string;
  recordId: string | null;
  summary: string | null;
  effects: string[];
  reasons: string[];
  confirmedVia: "voice" | "button" | null;
  execution: string | null;
};

/**
 * What the read-only stock lookup (`check_product_stock`) returned, as the backend sent it to the
 * model. Sample inventory, the same records as the Inventory page. Null for other tools.
 */
export type StockLookup =
  | {
      outcome: "found";
      product: {
        id: string;
        sku: string;
        name: string;
        unit: string;
        availableQty: number;
        reorderLevel: number;
        stockStatus: string;
      };
    }
  | { outcome: "ambiguous"; query: string; totalMatches: number; matches: { id: string; sku: string; name: string }[] }
  | { outcome: "not_found"; query: string }
  | { outcome: "invalid_input"; errors: string[] }
  | { outcome: "error"; message: string };

export type ServerMessage =
  | {
      type: "ready";
      sessionId: string;
      mode: LiveMode;
      /** The reply language the backend opened the session with (null from an older backend). */
      language: LiveLanguage | null;
      accepts: InputKind[];
      maxSessionSeconds: number;
      inputSampleRate: number;
      outputSampleRate: number;
    }
  | { type: "transcript"; role: "user" | "assistant"; text: string }
  | { type: "tool"; name: string; outcome: string; stock: StockLookup | null }
  | { type: "pending_action"; action: PendingAction }
  | { type: "action_resolved"; actionId: string; outcome: string; result: ActionResult | null }
  | { type: "turn_complete" }
  | { type: "interrupted" }
  | { type: "error"; code: ErrorCode | "unknown" }
  | { type: "ended"; reason: EndReason | "unknown" };

export type ClientMessage =
  | { type: "text"; text: string }
  | { type: "audio_start" }
  | { type: "audio_end" }
  | { type: "confirm_action"; action_id: string }
  | { type: "cancel_action"; action_id: string }
  | { type: "request_handoff" }
  | { type: "end" };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const int = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/**
 * Epoch ms of an ISO timestamp from Python's `isoformat()`, or null. Fractions longer than
 * milliseconds are trimmed first, since some browsers reject microsecond precision.
 */
export function parseTimestamp(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/(\.\d{3})\d+/, "$1");
  const ms = Date.parse(trimmed);
  return Number.isNaN(ms) ? null : ms;
}

function parseHandoffDetails(raw: Json): HandoffDetails | null {
  const reason = str(raw.reason);
  const intent = str(raw.intent);
  const { urgency, destination } = raw;
  if (
    reason === null ||
    intent === null ||
    (urgency !== "normal" && urgency !== "urgent") ||
    (destination !== "local_queue" && destination !== "webhook")
  ) {
    return null;
  }
  return { kind: "handoff", reason, intent, urgency, destination, pendingAction: str(raw.pending_action) };
}

function parseDetails(kind: PendingAction["kind"], raw: unknown): PendingAction["details"] {
  if (!isObject(raw)) return null;
  if (kind === "handoff") return parseHandoffDetails(raw);
  const productId = str(raw.product_id);
  const sku = str(raw.sku);
  const productName = str(raw.product_name);
  const unit = str(raw.unit);
  if (productId === null || sku === null || productName === null || unit === null) return null;

  if (kind === "stock_update") {
    const adjustment = raw.adjustment;
    const quantity = int(raw.quantity);
    const previousQty = int(raw.previous_qty);
    const resultingQty = int(raw.resulting_qty);
    const statusBefore = str(raw.status_before);
    const statusAfter = str(raw.status_after);
    if (
      (adjustment !== "received" && adjustment !== "issued" && adjustment !== "correction") ||
      quantity === null ||
      previousQty === null ||
      resultingQty === null ||
      statusBefore === null ||
      statusAfter === null
    ) {
      return null;
    }
    return {
      kind,
      productId,
      sku,
      productName,
      unit,
      adjustment,
      quantity,
      reason: str(raw.reason) ?? "",
      previousQty,
      resultingQty,
      statusBefore,
      statusAfter,
    };
  }

  const workflow = raw.workflow;
  const availableQty = int(raw.available_qty);
  const reorderLevel = int(raw.reorder_level);
  if (
    (workflow !== "reorder_request" && workflow !== "report_out_of_stock") ||
    availableQty === null ||
    reorderLevel === null
  ) {
    return null;
  }
  return {
    kind,
    workflow,
    productId,
    sku,
    productName,
    unit,
    quantity: int(raw.quantity),
    note: str(raw.note),
    availableQty,
    reorderLevel,
  };
}

function parsePendingAction(raw: unknown): PendingAction | null {
  if (!isObject(raw)) return null;
  const actionId = str(raw.action_id);
  const readback = str(raw.readback);
  const kind = raw.kind;
  if (!actionId || readback === null || (kind !== "stock_update" && kind !== "workflow" && kind !== "handoff")) {
    return null;
  }
  return {
    actionId,
    kind,
    readback,
    details: parseDetails(kind, raw.details),
    expiresAtMs: parseTimestamp(raw.expires_at),
  };
}

function parseActionResult(raw: unknown): ActionResult | null {
  if (!isObject(raw)) return null;
  const outcome = str(raw.outcome);
  if (outcome === null) return null;
  const via = raw.confirmed_via;
  return {
    outcome,
    recordId: str(raw.record_id),
    summary: str(raw.summary),
    effects: strings(raw.effects),
    reasons: strings(raw.reasons),
    confirmedVia: via === "voice" || via === "button" ? via : null,
    execution: str(raw.execution),
  };
}

const STOCK_TOOL = "check_product_stock";

/** A `check_product_stock` result, or null if absent or in a shape this page does not know. */
export function parseStockLookup(raw: unknown): StockLookup | null {
  if (!isObject(raw)) return null;
  switch (raw.outcome) {
    case "found": {
      const p = isObject(raw.product) ? raw.product : null;
      if (p === null) return null;
      const [id, sku, name, unit, stockStatus] = [p.id, p.sku, p.name, p.unit, p.stock_status].map(str);
      const availableQty = int(p.available_qty);
      const reorderLevel = int(p.reorder_level);
      if (id === null || sku === null || name === null || unit === null || stockStatus === null) return null;
      if (availableQty === null || reorderLevel === null) return null;
      return { outcome: "found", product: { id, sku, name, unit, availableQty, reorderLevel, stockStatus } };
    }
    case "ambiguous": {
      const matches = (Array.isArray(raw.matches) ? raw.matches : []).flatMap((m) => {
        if (!isObject(m)) return [];
        const [id, sku, name] = [m.id, m.sku, m.name].map(str);
        return id === null || sku === null || name === null ? [] : [{ id, sku, name }];
      });
      return { outcome: "ambiguous", query: str(raw.query) ?? "", totalMatches: int(raw.total_matches) ?? matches.length, matches };
    }
    case "not_found":
      return { outcome: "not_found", query: str(raw.query) ?? "" };
    case "invalid_input":
      return { outcome: "invalid_input", errors: strings(raw.errors) };
    case "error":
      return { outcome: "error", message: str(raw.message) ?? "" };
    default:
      return null;
  }
}

/** One JSON text frame from the backend, or null if it is not a message this page understands. */
export function parseServerMessage(frame: string): ServerMessage | null {
  let data: unknown;
  try {
    data = JSON.parse(frame);
  } catch {
    return null;
  }
  if (!isObject(data)) return null;

  switch (data.type) {
    case "ready": {
      const sessionId = str(data.session_id);
      const mode = data.mode;
      const accepts = strings(data.accepts).filter((k): k is InputKind => k === "text" || k === "audio");
      const maxSessionSeconds = int(data.max_session_seconds);
      const inputSampleRate = int(data.input_sample_rate);
      const outputSampleRate = int(data.output_sample_rate);
      if (
        !sessionId ||
        (mode !== "offline" && mode !== "gemini" && mode !== "fake_audio") ||
        maxSessionSeconds === null ||
        inputSampleRate === null ||
        outputSampleRate === null
      ) {
        return null;
      }
      const language = isLiveLanguage(data.language) ? data.language : null;
      return { type: "ready", sessionId, mode, language, accepts, maxSessionSeconds, inputSampleRate, outputSampleRate };
    }
    case "transcript": {
      const text = str(data.text);
      if ((data.role !== "user" && data.role !== "assistant") || text === null) return null;
      return { type: "transcript", role: data.role, text };
    }
    case "tool": {
      const name = str(data.name);
      const outcome = str(data.outcome);
      if (name === null || outcome === null) return null;
      return { type: "tool", name, outcome, stock: name === STOCK_TOOL ? parseStockLookup(data.result) : null };
    }
    case "pending_action": {
      const action = parsePendingAction(data.action);
      return action ? { type: "pending_action", action } : null;
    }
    case "action_resolved": {
      const actionId = str(data.action_id);
      const outcome = str(data.outcome);
      if (!actionId || outcome === null) return null;
      return { type: "action_resolved", actionId, outcome, result: parseActionResult(data.result) };
    }
    case "turn_complete":
      return { type: "turn_complete" };
    case "interrupted":
      return { type: "interrupted" };
    case "error": {
      // The backend's message text is deliberately not kept: the page shows its own wording
      // for each code, so internal details (exception names, settings) never reach the screen.
      const code = ERROR_CODES.find((c) => c === data.code) ?? "unknown";
      return { type: "error", code };
    }
    case "ended": {
      const reason = END_REASONS.find((r) => r === data.reason) ?? "unknown";
      return { type: "ended", reason };
    }
    default:
      return null;
  }
}

/** A client message as the JSON text frame to send. */
export function encodeClientMessage(message: ClientMessage): string {
  return JSON.stringify(message);
}

/** True when `id` can be sent back on Confirm/Cancel (the backend's own length limit). */
export function isSendableActionId(id: string): boolean {
  return id.length > 0 && id.length <= MAX_ACTION_ID_LENGTH;
}

/**
 * The WebSocket URL of the live endpoint for an API base URL: http → ws, https → wss.
 * Returns null if the base URL is not an absolute http(s) URL.
 */
export function liveSocketUrl(apiBaseUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(apiBaseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/api/v1/voice/live`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

/**
 * The live socket URL that accepts a billed Gemini session (`?accept_billing=gemini`). The
 * backend in Gemini mode refuses any connection without it, before anything reaches Gemini; in
 * the free modes it is ignored. Only the page's "Start billed Gemini session" button uses it.
 */
export function billedSocketUrl(socketUrl: string): string {
  const url = new URL(socketUrl);
  url.searchParams.set("accept_billing", "gemini");
  return url.toString();
}

/** The live socket URL with the chosen reply language (`?language=mr-IN`, `hi-IN` or `en-IN`). */
export function languageSocketUrl(socketUrl: string, language: LiveLanguage): string {
  const url = new URL(socketUrl);
  url.searchParams.set("language", language);
  return url.toString();
}
