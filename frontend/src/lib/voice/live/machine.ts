import {
  CLOSE_CODES,
  type ActionResult,
  type EndReason,
  type InputKind,
  type LiveLanguage,
  type LiveMode,
  type PendingAction,
  type ServerMessage,
  type StockLookup,
} from "@/lib/voice/live/protocol";

/*
 * State of the live assistant page (pure, framework-free).
 *
 * The backend is the authority on everything that matters: what was heard, what the assistant
 * said, which action awaits confirmation and how it ended. This reducer only mirrors its messages
 * and adds what the browser alone knows (connection, microphone, playback). In particular a
 * pending action is cleared only by the backend's `action_resolved` (or the session ending):
 * pressing Confirm sends a request and waits, it never marks anything as done by itself.
 */

export type Connection = "idle" | "connecting" | "open" | "closing" | "closed";

/** Why a session could not start, or stopped without the backend saying why. */
export type Failure =
  | "unsupported"
  | "invalid_url"
  | "disabled"
  /** The backend is in Gemini mode: it refused, before any Gemini call, until billing is accepted. */
  | "billing_not_accepted"
  | "busy"
  /** The deployed demo's hourly or daily cap on billed Gemini sessions is reached. */
  | "limit_reached"
  | "model_unavailable"
  | "unreachable"
  | "timeout"
  | "connection_lost";

export type MicStatus = "unknown" | "requesting" | "ready" | "blocked";
export type MicProblem = "permission_denied" | "no_microphone" | "mic_busy" | "unsupported" | "mic_failed";
/** Spoken replies: playing normally, muted by the user, blocked by the browser, or not possible. */
export type SoundStatus = "on" | "muted" | "blocked" | "unavailable" | "failed";

export type SessionInfo = {
  sessionId: string;
  mode: LiveMode;
  /** The reply language the session was opened with (null from an older backend). */
  language: LiveLanguage | null;
  accepts: InputKind[];
  maxSessionSeconds: number;
};

export type TranscriptEntry =
  | { kind: "message"; id: number; role: "user" | "assistant"; text: string; turn: number }
  | { kind: "tool"; id: number; name: string; outcome: string; turn: number; stock: StockLookup | null }
  | {
      kind: "resolution";
      id: number;
      actionId: string;
      outcome: string;
      /** The action as it was shown on the card, if this page saw it. */
      action: PendingAction | null;
      result: ActionResult | null;
    }
  | { kind: "notice"; id: number; tone: "info" | "warning" | "error"; code: NoticeCode; turn?: number };

export type NoticeTone = "info" | "success" | "warning" | "error";

/** Every notice the page can show; the wording lives in copy.ts. */
export type NoticeCode =
  | MicProblem
  | "action_executed"
  | "action_cancelled"
  | "action_expired"
  | "action_failed"
  | "action_superseded"
  | "action_not_pending"
  | "pending_dropped"
  | "audio_too_long"
  | "nothing_recorded"
  | "text_not_supported"
  | "audio_not_supported"
  | "message_rejected"
  | "not_connected"
  | "action_no_answer"
  | "handoff_refused"
  | "sound_blocked"
  | "sound_failed"
  /** A spoken turn ended with no transcription of the user's words from the backend. */
  | "no_user_transcript";

export type Notice = { id: number; tone: NoticeTone; code: NoticeCode; detail: string | null };

export type LiveState = {
  connection: Connection;
  session: SessionInfo | null;
  failure: Failure | null;
  endReason: EndReason | "unknown" | null;
  /** Push-to-talk: null when not recording; "latched" after a tap (press again to send). */
  recording: "hold" | "latched" | null;
  micStatus: MicStatus;
  /** A request (typed or spoken) was sent and the reply is not complete yet. */
  awaitingReply: boolean;
  /** The reply is taking longer than expected. */
  replySlow: boolean;
  /** Increments on every sign of progress, so the hook can restart its reply timer. */
  activity: number;
  /** The spoken reply is playing. */
  speaking: boolean;
  sound: SoundStatus;
  pending: PendingAction | null;
  /** The user pressed Confirm or Cancel on `pending`; waiting for the backend's answer. */
  pendingRequest: { actionId: string; choice: "confirm" | "cancel" } | null;
  /** "Hand off to a person" was pressed; waiting for the backend's proposal card (or refusal). */
  handoffRequested: boolean;
  entries: TranscriptEntry[];
  notice: Notice | null;
  turn: number;
  turnOpen: boolean;
  /** The current (or last) turn was push-to-talk, so the backend should send what it heard. */
  turnSpoken: boolean;
  nextId: number;
};

export type LiveEvent =
  | { type: "CONNECT" }
  | { type: "CONNECT_FAILED"; failure: Failure }
  | { type: "SERVER"; message: ServerMessage }
  | { type: "CONNECT_TIMEOUT" }
  | { type: "CLOSED"; code: number }
  | { type: "END_REQUESTED" }
  | { type: "TEXT_SENT" }
  | { type: "RECORDING_STARTED" }
  | { type: "RECORDING_LATCHED" }
  | { type: "RECORDING_STOPPED"; sent: boolean }
  /** The 30-second turn limit was reached on this side; the turn was sent. */
  | { type: "RECORDING_LIMIT" }
  | { type: "MIC_REQUESTED" }
  | { type: "MIC_READY" }
  | { type: "MIC_FAILED"; problem: MicProblem }
  | { type: "REPLY_SLOW" }
  | { type: "ACTION_REQUESTED"; actionId: string; choice: "confirm" | "cancel" }
  /** Confirm/Cancel got no answer in time. The card stays: only the backend resolves it. */
  | { type: "ACTION_REQUEST_TIMEOUT" }
  /** "Hand off to a person" was sent. The backend answers with a card to confirm, or a refusal. */
  | { type: "HANDOFF_REQUESTED" }
  | { type: "PLAYBACK"; playing: boolean }
  | { type: "SOUND"; status: SoundStatus }
  | { type: "SEND_FAILED" }
  | { type: "DISMISS_NOTICE" };

export const INITIAL_LIVE_STATE: LiveState = {
  connection: "idle",
  session: null,
  failure: null,
  endReason: null,
  recording: null,
  micStatus: "unknown",
  awaitingReply: false,
  replySlow: false,
  activity: 0,
  speaking: false,
  sound: "on",
  pending: null,
  pendingRequest: null,
  handoffRequested: false,
  entries: [],
  notice: null,
  turn: 0,
  turnOpen: false,
  turnSpoken: false,
  nextId: 1,
};

/** The session is open and taking input. */
export function isOpen(state: LiveState): boolean {
  return state.connection === "open" && state.session !== null;
}

/** A new session can be started (none is running or starting). */
export function canStart(state: LiveState): boolean {
  return state.connection === "idle" || state.connection === "closed";
}

/**
 * The backend just said it is in Gemini mode and refused until billing is accepted. Only then
 * does the page offer (and the controller allow) a start that accepts billing.
 */
export function awaitsBillingAcceptance(state: LiveState): boolean {
  return canStart(state) && state.failure === "billing_not_accepted";
}

/** The assistant is busy with the last request (not counting a slow reply, which may be retried). */
function isProcessing(state: LiveState): boolean {
  return state.awaitingReply && !state.replySlow && !state.speaking;
}

export function canSendText(state: LiveState): boolean {
  return (
    isOpen(state) &&
    state.session!.accepts.includes("text") &&
    state.recording === null &&
    state.pendingRequest === null &&
    !isProcessing(state)
  );
}

/** Push-to-talk is possible in this session at all (Gemini mode; offline mode is typed only). */
export function sessionTakesAudio(state: LiveState): boolean {
  return state.session?.accepts.includes("audio") ?? false;
}

/** The talk button can be pressed now (or is held, so it can be released). */
export function canTalk(state: LiveState): boolean {
  if (state.recording !== null) return true;
  return (
    isOpen(state) &&
    sessionTakesAudio(state) &&
    state.micStatus !== "requesting" &&
    state.pendingRequest === null &&
    !isProcessing(state)
  );
}

export function canAnswerPending(state: LiveState): boolean {
  return isOpen(state) && state.pending !== null && state.pendingRequest === null;
}

/**
 * "Hand off to a person" can be pressed: the session is open, no other action awaits an answer
 * (a handoff proposal would replace it) and no handoff request is already on its way.
 */
export function canRequestHandoff(state: LiveState): boolean {
  return (
    isOpen(state) &&
    state.pending === null &&
    state.pendingRequest === null &&
    !state.handoffRequested &&
    state.recording === null
  );
}

// --- Reducer ---

function withNotice(state: LiveState, tone: NoticeTone, code: NoticeCode, detail: string | null = null): LiveState {
  return { ...state, notice: { id: state.nextId, tone, code, detail }, nextId: state.nextId + 1 };
}

function addEntry(state: LiveState, entry: DistributiveOmit<TranscriptEntry, "id">, index?: number): LiveState {
  const full = { ...entry, id: state.nextId } as TranscriptEntry;
  const entries = [...state.entries];
  entries.splice(index ?? entries.length, 0, full);
  return { ...state, entries, nextId: state.nextId + 1 };
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Starts a new turn if the last one is complete (e.g. the assistant speaks after a notice). */
function openTurn(state: LiveState): LiveState {
  return state.turnOpen ? state : { ...state, turn: state.turn + 1, turnOpen: true, turnSpoken: false };
}

const isUserLine = (e: TranscriptEntry, turn: number) => e.kind === "message" && e.role === "user" && e.turn === turn;
const isMissingNotice = (e: TranscriptEntry, turn: number) =>
  e.kind === "notice" && e.code === "no_user_transcript" && e.turn === turn;

/** Where the user's line for `turn` goes: above the first reply, tool or notice of that turn. */
function userLineIndex(state: LiveState, turn: number): number | undefined {
  const first = state.entries.findIndex((e) => "turn" in e && e.turn === turn);
  return first >= 0 ? first : undefined;
}

/**
 * The transcription of a spoken turn can arrive after the reply finished (Gemini sends it
 * independently of the reply). It still belongs to that turn, and replaces the "nothing was
 * transcribed" notice if one was shown.
 */
function addLateUserTranscript(state: LiveState, text: string): LiveState {
  const turn = state.turn;
  const notice = state.entries.findIndex((e) => isMissingNotice(e, turn));
  if (notice >= 0) {
    const entries = [...state.entries];
    entries[notice] = { kind: "message", id: entries[notice].id, role: "user", text, turn };
    return { ...state, entries };
  }
  const line = state.entries.findIndex((e) => isUserLine(e, turn));
  if (line >= 0) {
    const entries = [...state.entries];
    const entry = entries[line] as Extract<TranscriptEntry, { kind: "message" }>;
    entries[line] = { ...entry, text: entry.text + text };
    return { ...state, entries };
  }
  return addEntry(state, { kind: "message", role: "user", text, turn }, userLineIndex(state, turn));
}

/** A spoken turn completed: say so if the backend never sent what it heard. */
function markUntranscribed(state: LiveState, s: LiveState): LiveState {
  const turn = state.turn;
  if (!state.turnOpen || !state.turnSpoken || turn === 0) return s;
  if (s.entries.some((e) => isUserLine(e, turn) || isMissingNotice(e, turn))) return s;
  return addEntry(s, { kind: "notice", tone: "info", code: "no_user_transcript", turn }, userLineIndex(s, turn));
}

/**
 * Adds a transcript chunk. Chunks of the same role in the same turn are joined exactly as
 * received (Gemini's chunks carry their own spacing; the backend joins them the same way).
 * The user's words always stay above the reply of their turn, even when the transcription
 * arrives after the assistant has started answering.
 */
function addTranscript(state: LiveState, role: "user" | "assistant", text: string): LiveState {
  if (text.length === 0) return state;
  // A new user turn always opens with the talk button or a typed message; user words arriving
  // while no turn is open are the late transcription of the last spoken turn.
  if (role === "user" && !state.turnOpen && state.turnSpoken && state.turn > 0) {
    return addLateUserTranscript(state, text);
  }
  const s = openTurn(state);
  const index = s.entries.findIndex((e) => e.kind === "message" && e.role === role && e.turn === s.turn);
  if (index >= 0) {
    const entries = [...s.entries];
    const entry = entries[index] as Extract<TranscriptEntry, { kind: "message" }>;
    entries[index] = { ...entry, text: entry.text + text };
    return { ...s, entries };
  }
  let at: number | undefined;
  if (role === "user") {
    const firstReply = s.entries.findIndex((e) => e.kind !== "notice" && "turn" in e && e.turn === s.turn);
    at = firstReply >= 0 ? firstReply : undefined;
  }
  return addEntry(s, { kind: "message", role, text, turn: s.turn }, at);
}

const progress = (state: LiveState): LiveState => ({ ...state, activity: state.activity + 1, replySlow: false });

function onResolved(state: LiveState, message: Extract<ServerMessage, { type: "action_resolved" }>): LiveState {
  const shown = state.pending?.actionId === message.actionId ? state.pending : null;
  let s: LiveState = {
    ...state,
    pending: shown ? null : state.pending,
    pendingRequest: state.pendingRequest?.actionId === message.actionId ? null : state.pendingRequest,
  };
  s = addEntry(s, {
    kind: "resolution",
    actionId: message.actionId,
    outcome: message.outcome,
    action: shown,
    result: message.result,
  });
  switch (message.outcome) {
    case "executed":
      return withNotice(s, "success", "action_executed", message.result?.summary ?? null);
    case "cancelled":
      return withNotice(s, "info", "action_cancelled");
    case "expired":
      return withNotice(s, "warning", "action_expired");
    case "failed":
      return withNotice(s, "error", "action_failed", message.result?.reasons.join(" ") || null);
    case "superseded":
      return withNotice(s, "info", "action_superseded");
    default:
      return s;
  }
}

function onServer(state: LiveState, message: ServerMessage): LiveState {
  if (message.type === "ready") {
    if (state.connection !== "connecting") return state;
    const { sessionId, mode, language, accepts, maxSessionSeconds } = message;
    return { ...state, connection: "open", session: { sessionId, mode, language, accepts, maxSessionSeconds } };
  }
  // Nothing else is expected before `ready` or after the socket closed, except the refusal
  // errors and `ended`, handled below.
  if (state.connection === "idle" || state.connection === "closed") return state;

  switch (message.type) {
    case "transcript":
      return addTranscript(progress(state), message.role, message.text);
    case "tool": {
      const s = openTurn(progress(state));
      return addEntry(s, { kind: "tool", name: message.name, outcome: message.outcome, turn: s.turn, stock: message.stock });
    }
    case "pending_action":
      return { ...progress(state), pending: message.action, pendingRequest: null, handoffRequested: false };
    case "action_resolved":
      return onResolved(progress(state), message);
    case "turn_complete":
      return markUntranscribed(state, { ...progress(state), awaitingReply: false, replySlow: false, turnOpen: false });
    case "interrupted":
      return { ...progress(state), speaking: false };
    case "error":
      return onError(state, message.code);
    case "ended":
      return {
        ...state,
        connection: "closing",
        endReason: message.reason,
        recording: null,
        awaitingReply: false,
        replySlow: false,
        pendingRequest: null,
        handoffRequested: false,
      };
  }
}

function onError(state: LiveState, code: Extract<ServerMessage, { type: "error" }>["code"]): LiveState {
  switch (code) {
    case "disabled":
    case "billing_not_accepted":
    case "busy":
    case "limit_reached":
    case "model_unavailable":
      // The backend refuses the session, then closes the socket.
      return { ...state, failure: code };
    case "action_not_pending": {
      const requested = state.pendingRequest?.actionId;
      const stale = requested !== undefined && state.pending?.actionId === requested;
      return withNotice(
        { ...state, pendingRequest: null, pending: stale ? null : state.pending },
        "warning",
        "action_not_pending",
      );
    }
    case "audio_too_long":
      return withNotice({ ...state, recording: null, awaitingReply: true, replySlow: false }, "warning", "audio_too_long");
    case "handoff_refused":
      return withNotice({ ...state, handoffRequested: false }, "warning", "handoff_refused");
    case "text_not_supported":
    case "audio_not_supported":
      return withNotice({ ...state, awaitingReply: false, recording: null }, "warning", code);
    default:
      return withNotice({ ...state, awaitingReply: false, replySlow: false }, "error", "message_rejected");
  }
}

function onClosed(state: LiveState, code: number): LiveState {
  if (state.connection === "idle" || state.connection === "closed") return state;
  let failure = state.failure;
  // "closing" without an end reason: the user ended the session and the backend closed (or
  // was closed after the grace period) without its `ended` message. Still a deliberate end.
  const endReason = state.endReason ?? (failure === null && state.connection === "closing" ? "client_ended" : null);
  if (failure === null && endReason === null) {
    if (state.session !== null) failure = "connection_lost";
    else if (code === CLOSE_CODES.disabled) failure = "disabled";
    else if (code === CLOSE_CODES.billingNotAccepted) failure = "billing_not_accepted";
    else if (code === CLOSE_CODES.busy) failure = "busy";
    else if (code === CLOSE_CODES.limitReached) failure = "limit_reached";
    else if (code === CLOSE_CODES.modelUnavailable) failure = "model_unavailable";
    else failure = "unreachable";
  }
  let s: LiveState = {
    ...state,
    connection: "closed",
    failure,
    endReason,
    recording: null,
    awaitingReply: false,
    replySlow: false,
    pendingRequest: null,
    pending: null,
    handoffRequested: false,
    micStatus: state.micStatus === "requesting" ? "unknown" : state.micStatus,
  };
  // The backend cancels an unconfirmed action whenever a session ends. If the connection
  // dropped before it could say so, say it here: nothing was saved.
  if (state.pending !== null) s = addEntry(s, { kind: "notice", tone: "warning", code: "pending_dropped" });
  return s;
}

export function liveReducer(state: LiveState, event: LiveEvent): LiveState {
  switch (event.type) {
    case "CONNECT":
      if (!canStart(state)) return state;
      return {
        ...INITIAL_LIVE_STATE,
        connection: "connecting",
        micStatus: state.micStatus === "blocked" ? "blocked" : "unknown",
        sound: state.sound === "muted" ? "muted" : "on",
        nextId: state.nextId,
      };
    case "CONNECT_FAILED":
      return { ...state, connection: "closed", failure: event.failure };
    case "SERVER":
      return onServer(state, event.message);
    case "CONNECT_TIMEOUT":
      if (state.connection !== "connecting") return state;
      return { ...state, connection: "closed", failure: "timeout" };
    case "CLOSED":
      return onClosed(state, event.code);
    case "END_REQUESTED":
      return state.connection === "open" || state.connection === "connecting"
        ? { ...state, connection: "closing", recording: null }
        : state;
    case "TEXT_SENT":
      return { ...state, awaitingReply: true, replySlow: false, turn: state.turn + 1, turnOpen: true, turnSpoken: false };
    case "RECORDING_STARTED":
      if (!isOpen(state)) return state;
      return { ...state, recording: "hold", speaking: false, turn: state.turn + 1, turnOpen: true, turnSpoken: true };
    case "RECORDING_LATCHED":
      return state.recording === "hold" ? { ...state, recording: "latched" } : state;
    case "RECORDING_STOPPED": {
      if (state.recording === null) return state;
      const s: LiveState = { ...state, recording: null };
      return event.sent
        ? { ...s, awaitingReply: true, replySlow: false, activity: s.activity + 1 }
        : withNotice({ ...s, turnOpen: false }, "info", "nothing_recorded");
    }
    case "RECORDING_LIMIT":
      return withNotice(state, "warning", "audio_too_long");
    case "MIC_REQUESTED":
      return { ...state, micStatus: "requesting" };
    case "MIC_READY":
      return { ...state, micStatus: "ready" };
    case "MIC_FAILED":
      return withNotice(
        { ...state, recording: null, micStatus: event.problem === "permission_denied" ? "blocked" : "unknown" },
        "error",
        event.problem,
      );
    case "REPLY_SLOW":
      return state.awaitingReply ? { ...state, replySlow: true } : state;
    case "ACTION_REQUESTED":
      if (!canAnswerPending(state) || state.pending!.actionId !== event.actionId) return state;
      return { ...state, pendingRequest: { actionId: event.actionId, choice: event.choice } };
    case "HANDOFF_REQUESTED":
      return canRequestHandoff(state) ? { ...state, handoffRequested: true } : state;
    case "ACTION_REQUEST_TIMEOUT":
      return state.pendingRequest === null
        ? state
        : withNotice({ ...state, pendingRequest: null }, "warning", "action_no_answer");
    case "PLAYBACK":
      return event.playing ? { ...progress(state), speaking: true } : { ...state, speaking: false };
    case "SOUND": {
      const s: LiveState = { ...state, sound: event.status, speaking: event.status === "on" && state.speaking };
      if (event.status === "blocked") return withNotice(s, "warning", "sound_blocked");
      if (event.status === "failed") return withNotice(s, "warning", "sound_failed");
      return s;
    }
    case "SEND_FAILED":
      return withNotice({ ...state, recording: null }, "error", "not_connected");
    case "DISMISS_NOTICE":
      return { ...state, notice: null };
  }
}
