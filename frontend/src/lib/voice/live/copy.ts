import { isLocalBackend } from "@/lib/api/access";
import { STOCK_STATUS_LABELS, type StockStatus } from "@/lib/domain/inventory";
import { formatQuantity } from "@/lib/format";
import type { Failure, LiveState, Notice, NoticeCode } from "@/lib/voice/live/machine";
import type { EndReason, PendingAction } from "@/lib/voice/live/protocol";

/*
 * Every user-visible sentence of the live assistant page. Built from codes only; free text
 * from the backend is limited to user-facing transcripts, read-backs, summaries and rule reasons,
 * never raw internal errors or stack traces.
 */

/** Drives the stage's look; the title and detail carry the meaning. */
export type LivePhase =
  | "idle"
  | "connecting"
  | "ready"
  | "listening"
  | "thinking"
  | "speaking"
  | "waiting"
  | "ended"
  | "error";

export type LiveStatus = { phase: LivePhase; title: string; detail: string };

export const FAILURE_COPY: Record<Failure, { title: string; detail: string }> = {
  unsupported: {
    title: "Browser not supported",
    detail: "Live sessions need WebSocket support. Use a recent version of Chrome, Edge, Firefox, or Safari.",
  },
  invalid_url: {
    title: "Assistant isn't configured",
    detail: "Check the API address in frontend/.env.local and restart the app.",
  },
  disabled: {
    title: "Live voice is turned off",
    detail: "Enable live voice on the backend to start a conversation.",
  },
  billing_not_accepted: {
    title: "Gemini voice is ready",
    detail: "Press Start Gemini session to begin.",
  },
  busy: {
    title: "Another session is active",
    detail: "Only one live session can run at a time. End the other session, then try again.",
  },
  limit_reached: {
    title: "Voice session limit reached",
    detail:
      "To keep this demo's costs down, only a limited number of Gemini voice sessions can start each hour and each day. Try again later; the rest of VaaniDesk keeps working.",
  },
  model_unavailable: {
    title: "Assistant unavailable. Try again.",
    detail: "The voice model could not start right now. Try again in a moment.",
  },
  unreachable: {
    title: "Couldn't connect. Try again.",
    detail: isLocalBackend()
      ? "Make sure the VaaniDesk backend is running, then try starting the conversation again."
      : "The VaaniDesk backend could not be reached. Wait a few seconds, then try starting the conversation again.",
  },
  timeout: {
    title: "Connection timed out. Try again.",
    detail: "The backend didn't respond in time. Check that it is running and try again.",
  },
  connection_lost: {
    title: "Connection lost. Try again.",
    detail: "Nothing waiting for confirmation was saved. Start a new conversation to continue.",
  },
};

function endCopy(reason: EndReason | "unknown", state: LiveState): { title: string; detail: string } {
  switch (reason) {
    case "client_ended":
      return { title: "Conversation ended", detail: "Start talking again whenever you're ready." };
    case "time_limit": {
      const minutes = Math.round((state.session?.maxSessionSeconds ?? 0) / 60);
      return {
        title: "Session time limit reached",
        detail: `Sessions end automatically${minutes > 0 ? ` after ${minutes} min` : ""}. Start a new conversation to continue.`,
      };
    }
    case "turn_limit":
      return {
        title: "Turn limit reached",
        detail: "Start a new conversation to continue.",
      };
    case "model_closed":
      return { title: "Conversation ended", detail: "Start a new conversation to continue." };
    case "model_error":
      return {
        title: "Assistant stopped. Try again.",
        detail: "Something went wrong. Start a new conversation to try again.",
      };
    default:
      return { title: "Conversation ended", detail: "Start a new conversation to continue." };
  }
}

/** Concise, human-friendly status message for the current live assistant state. */
export function describeLiveStatus(state: LiveState): LiveStatus {
  if (state.failure === "billing_not_accepted") return { phase: "waiting", ...FAILURE_COPY[state.failure] };
  if (state.failure !== null) return { phase: "error", ...FAILURE_COPY[state.failure] };
  if (state.connection === "idle") {
    return {
      phase: "idle",
      title: "Ready to help",
      detail: "Start a conversation to speak or type. Nothing is recorded until you press the microphone.",
    };
  }
  if (state.connection === "connecting") {
    return { phase: "connecting", title: "Connecting...", detail: "Starting your conversation." };
  }
  if (state.endReason !== null) return { phase: "ended", ...endCopy(state.endReason, state) };
  if (state.connection !== "open") {
    return { phase: "ended", title: "Ending conversation...", detail: "Closing the connection." };
  }

  if (state.micStatus === "requesting") {
    return {
      phase: "listening",
      title: "Allow microphone access",
      detail: "Approve microphone permission in your browser to speak. Audio is sent only while talking.",
    };
  }
  if (state.recording !== null) {
    return {
      phase: "listening",
      title: "Listening...",
      detail: state.recording === "latched" ? "Tap the microphone again when done." : "Release the microphone to send.",
    };
  }
  if (state.pendingRequest !== null) {
    return {
      phase: "thinking",
      title: state.pendingRequest.choice === "confirm" ? "Saving..." : "Cancelling...",
      detail: "Waiting for confirmation from the backend.",
    };
  }
  if (state.speaking) {
    return {
      phase: "speaking",
      title: "Speaking...",
      detail: "Press the microphone anytime to interrupt.",
    };
  }
  if (state.awaitingReply) {
    return state.replySlow
      ? {
          phase: "thinking",
          title: "Still thinking...",
          detail: "This is taking a little longer than usual. You can keep waiting or end the conversation.",
        }
      : { phase: "thinking", title: "Thinking...", detail: "Checking your request." };
  }
  if (state.pending !== null) {
    return {
      phase: "waiting",
      title: "Waiting for your confirmation",
      detail: "Review the summary below and choose Confirm or Cancel.",
    };
  }
  const talks = state.session?.accepts.includes("audio") ?? false;
  return {
    phase: "ready",
    title: "Ready",
    detail: talks ? "Hold the microphone to speak, or type a message below." : "Type a message below, or tap an example.",
  };
}

/** The ended/failed session's copy, for the transcript footer. */
export function describeSessionEnd(state: LiveState): string | null {
  // Waiting for the Start Gemini session press is not an ended session: the header says so.
  if (state.failure === "billing_not_accepted") return null;
  if (state.failure !== null) return FAILURE_COPY[state.failure].title;
  if (state.endReason !== null) return endCopy(state.endReason, state).title;
  return null;
}

const NOTICE_COPY: Record<NoticeCode, string> = {
  permission_denied:
    "Microphone access is blocked. Allow microphone permission in your browser's address bar and try again, or type your message instead.",
  no_microphone: "No microphone was found. Connect a microphone or type your message instead.",
  mic_busy: "Your microphone is busy in another app. Close that app and try again, or type instead.",
  unsupported: "This browser can't record audio here. You can still type your message below.",
  mic_failed: "The microphone stopped unexpectedly. Try again, or type your message.",
  action_executed: "Saved to the local demo store.",
  action_cancelled: "Cancelled. Nothing was changed.",
  action_expired: "That request expired before it was confirmed. Nothing was changed.",
  action_failed: "That request couldn't be completed. Nothing was changed.",
  action_superseded: "Replaced by your newer request. Nothing was saved for the earlier one.",
  action_not_pending: "That request is no longer waiting for confirmation.",
  pending_dropped: "The pending request was not saved because the conversation ended.",
  audio_too_long: "Reached the 30-second limit for one turn and sent what you said.",
  nothing_recorded: "Nothing was heard. Hold the microphone while speaking, or tap to start and tap again to send.",
  text_not_supported: "This session takes voice input only. Hold the microphone to speak.",
  audio_not_supported: "Offline demo mode takes typed messages only. Type your request below.",
  message_rejected: "That message couldn't be processed. Please try again.",
  not_connected: "Not connected. Start a new conversation to continue.",
  handoff_refused: "A handoff is already recorded for this conversation.",
  action_no_answer: "Still waiting for a response, so nothing is confirmed yet. Try again, or say yes or no.",
  sound_blocked: "Browser blocked audio playback. Tap Enable sound to hear replies.",
  sound_failed: "Spoken audio couldn't be played. Replies still appear in the conversation.",
  no_user_transcript: "Your spoken words weren't transcribed for this turn.",
};

/** A notice as one clear sentence (plus the backend's user-facing summary where available). */
export function noticeText(notice: Pick<Notice, "code" | "detail">): string {
  const base = NOTICE_COPY[notice.code];
  if (!notice.detail) return base;
  if (notice.code === "action_executed") return `${notice.detail.replace(/[.\s]+$/, "")}. ${base}`;
  if (notice.code === "action_failed") return `${base} ${notice.detail}`;
  return base;
}

export const TOOL_LABELS: Record<string, string> = {
  check_product_stock: "Checked stock",
  search_company_documents: "Searched business documents",
  propose_stock_update: "Prepared a stock update",
  propose_workflow: "Prepared a request",
  confirm_pending_action: "Checked confirmation",
  cancel_pending_action: "Cancelled request",
};

export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? "Checked information";
}

export const OUTCOME_LABELS: Record<string, string> = {
  found: "found",
  not_found: "not found",
  ambiguous: "needs clarification",
  needs_confirmation: "waiting for confirmation",
  executed: "saved",
  not_confirmed: "waiting for yes or no",
  cancelled: "cancelled",
  expired: "expired",
  rejected: "not allowed",
  failed: "failed",
  invalid_input: "details missing",
  unsupported_workflow: "not supported",
  no_pending_action: "nothing to confirm",
  superseded: "replaced",
  error: "failed",
};

export function outcomeLabel(outcome: string): string {
  return OUTCOME_LABELS[outcome] ?? "done";
}

/** Outcomes where the assistant could not do what was asked. */
export function isProblemOutcome(outcome: string): boolean {
  return ["not_found", "rejected", "failed", "invalid_input", "unsupported_workflow", "error", "expired"].includes(
    outcome,
  );
}

/** The card's heading for a proposed action. */
export function actionTitle(action: Pick<PendingAction, "kind" | "details">): string {
  if (action.details?.kind === "workflow") {
    return action.details.workflow === "reorder_request" ? "Reorder request" : "Report out of stock";
  }
  if (action.kind === "handoff") return "Hand off to a person";
  return action.kind === "stock_update" ? "Stock update" : "Action request";
}

export const RESOLUTION_LABELS: Record<string, string> = {
  executed: "Completed",
  cancelled: "Cancelled",
  expired: "Expired",
  failed: "Failed",
  superseded: "Replaced",
};

export function resolutionLabel(outcome: string): string {
  return RESOLUTION_LABELS[outcome] ?? "Closed";
}

/** "1:05" for 65 seconds; never negative. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const UNIT_WORDS: Record<string, [singular: string, plural: string]> = {
  pcs: ["piece", "pieces"],
  box: ["box", "boxes"],
  coil: ["coil", "coils"],
  pack: ["pack", "packs"],
};

/** "20 coils", "1 box", "1,450 pieces". */
export function quantityText(quantity: number, unit: string): string {
  const words = UNIT_WORDS[unit];
  const word = words ? words[quantity === 1 ? 0 : 1] : unit;
  return `${formatQuantity(quantity)} ${word}`.trim();
}

/** A stock status from the backend ("in-stock", "low", "out-of-stock") as the app labels it. */
export function stockStatusLabel(status: string): string {
  return status in STOCK_STATUS_LABELS ? STOCK_STATUS_LABELS[status as StockStatus] : status.replace(/-/g, " ");
}
