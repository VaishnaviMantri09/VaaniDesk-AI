"use client";

import { LiveAssistantView } from "@/components/voice/live/live-assistant-view";
import { useLiveAssistant } from "@/components/voice/live/use-live-assistant";

type LiveAssistantProps = {
  /** The backend's live WebSocket URL, or null if the API base URL is not usable. */
  socketUrl: string | null;
  /** Optional prompt carried over from the Home screen. */
  initialPrompt?: string;
};

/**
 * The live voice assistant: connects to `/api/v1/voice/live` only when the user starts a conversation.
 */
export function LiveAssistant({ socketUrl, initialPrompt }: LiveAssistantProps) {
  const live = useLiveAssistant(socketUrl);
  return (
    <LiveAssistantView
      state={live.state}
      support={live.support}
      level={live.level}
      language={live.language}
      initialPrompt={initialPrompt}
      onLanguageChange={live.setLanguage}
      onStart={live.start}
      onStartBilled={live.startBilled}
      onEnd={live.end}
      onSend={live.sendText}
      onPress={live.pressInput}
      onConfirm={live.confirm}
      onCancel={live.cancel}
      onRequestHandoff={live.requestHandoff}
      onToggleMute={() => live.setMuted(live.state.sound !== "muted")}
      onEnableSound={live.enableSound}
      onDismissNotice={live.dismissNotice}
    />
  );
}
