"use client";

import { useState } from "react";

import { ConfirmationCard } from "@/components/voice/live/confirmation-card";
import { LiveBanners, LiveHeaderBar, LiveVoiceControls } from "@/components/voice/live/live-stage";
import { LiveTranscript } from "@/components/voice/live/live-transcript";
import { MessageComposer } from "@/components/voice/live/message-composer";
import { canSendText, isOpen, type LiveState } from "@/lib/voice/live/machine";
import type { LiveSupport } from "@/lib/voice/live/microphone";
import type { PressInput } from "@/lib/voice/live/press";
import type { LiveLanguage } from "@/lib/voice/live/protocol";

export type LiveAssistantViewProps = {
  state: LiveState;
  support: LiveSupport | null;
  level: number;
  /** The reply language chosen for the next session. */
  language: LiveLanguage;
  /** Optional text prefilled from the Home page. */
  initialPrompt?: string;
  onLanguageChange: (language: LiveLanguage) => void;
  onStart: () => void;
  onStartBilled: () => void;
  onEnd: () => void;
  onSend: (text: string) => boolean;
  onPress: (input: PressInput) => void;
  onConfirm: (actionId: string) => void;
  onCancel: (actionId: string) => void;
  onRequestHandoff: () => void;
  onToggleMute: () => void;
  onEnableSound: () => void;
  onDismissNotice: () => void;
};

/**
 * Simplified voice assistant layout: one calm, focused conversation card with prominent voice control,
 * text input fallback, inline confirmation card, and collapsible technical diagnostics below.
 */
export function LiveAssistantView(props: LiveAssistantViewProps) {
  const { state } = props;
  const [draft, setDraft] = useState(props.initialPrompt ?? "");

  function handleSelectExample(text: string) {
    if (canSendText(state)) {
      props.onSend(text);
    } else {
      setDraft(text);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <section aria-label="Voice assistant conversation" className="flex flex-col overflow-hidden rounded-xl border bg-card shadow-xs">
        <LiveHeaderBar
          state={state}
          language={props.language}
          onLanguageChange={props.onLanguageChange}
          onEnd={props.onEnd}
          onRequestHandoff={props.onRequestHandoff}
          onToggleMute={props.onToggleMute}
          onEnableSound={props.onEnableSound}
        />

        <LiveBanners state={state} onDismissNotice={props.onDismissNotice} />

        <LiveTranscript state={state} onSelectExample={handleSelectExample} language={props.language} />

        {state.pending && (
          <ConfirmationCard
            key={state.pending.actionId}
            action={state.pending}
            request={state.pendingRequest?.actionId === state.pending.actionId ? state.pendingRequest.choice : null}
            enabled={isOpen(state)}
            onConfirm={props.onConfirm}
            onCancel={props.onCancel}
          />
        )}

        <div className="space-y-3 border-t bg-muted/20 px-4 py-4 sm:px-5">
          <LiveVoiceControls
            state={state}
            support={props.support}
            level={props.level}
            onStart={props.onStart}
            onStartBilled={props.onStartBilled}
            onPress={props.onPress}
          />

          <MessageComposer state={state} value={draft} onChange={setDraft} onSend={props.onSend} />
        </div>
      </section>
    </div>
  );
}
