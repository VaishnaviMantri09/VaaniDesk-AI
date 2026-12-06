import { LANGUAGE_LABELS } from "@/lib/domain/common";
import type { ReplayBeat } from "@/lib/voice/replay-script";
import type { ReplaySession } from "@/lib/voice/replay-view";
import type { SessionState } from "@/lib/voice/session-machine";

export type StatusCopy = { title: string; detail: string };

/** Headline and explanation for the current session state (pure). */
export function describeStatus(
  state: SessionState,
  script: readonly ReplayBeat[],
  session: ReplaySession,
): StatusCopy {
  const language = LANGUAGE_LABELS[session.language];

  if (state.paused) {
    return { title: "Paused", detail: "Replay paused. Resume to continue from the current step." };
  }

  switch (state.status) {
    case "idle":
      return { title: "Ready", detail: `Start the session to replay a recorded ${language} conversation.` };
    case "connecting":
      return { title: "Connecting", detail: "Starting a simulated session. No microphone or audio is used." };
    case "error":
      return { title: "Connection interrupted", detail: state.errorMessage ?? "Simulated error." };
    case "ended":
      return state.endReason === "completed"
        ? { title: "Session complete", detail: `Recorded outcome: ${session.outcomeLabel}.` }
        : { title: "Session ended", detail: "Ended before the recording finished." };
    case "listening":
    case "thinking":
    case "speaking": {
      const beat = script[state.beat];
      const action = beat ? session.messages[beat.messageIndex]?.action : null;
      switch (beat?.stage) {
        case "speak":
          return { title: "Listening", detail: `${session.speaker.name} is speaking in ${language}` };
        case "understand":
          return { title: "Understanding", detail: `Recognising the ${language} request and its intent` };
        case "process":
          return { title: "Processing", detail: action?.processing ?? "Running a simulated step" };
        case "verify":
          return { title: "Verifying", detail: action?.verifying ?? "Checking the result" };
        case "respond":
          return { title: "Responding", detail: `Replying in ${language}` };
        default:
          return { title: "Listening", detail: language };
      }
    }
  }
}
