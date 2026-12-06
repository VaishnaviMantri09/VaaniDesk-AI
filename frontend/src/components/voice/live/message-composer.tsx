"use client";

import { useId } from "react";
import { SendHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import { canSendText, isOpen, type LiveState } from "@/lib/voice/live/machine";
import { MAX_TYPED_LENGTH } from "@/lib/voice/live/protocol";

export { DEMO_TASKS } from "@/lib/voice/live/examples";

type MessageComposerProps = {
  state: LiveState;
  value: string;
  onChange: (next: string) => void;
  /** Returns true if the message was sent. */
  onSend: (text: string) => boolean;
};

/**
 * Simple text input fallback for the voice assistant.
 */
export function MessageComposer({ state, value, onChange, onSend }: MessageComposerProps) {
  const id = useId();
  const open = isOpen(state);
  const enabled = canSendText(state);
  const canSubmit = enabled && value.trim().length > 0;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    if (onSend(value)) onChange("");
  }

  return (
    <form onSubmit={submit} className="flex w-full items-center gap-2">
      <label htmlFor={`${id}-input`} className="sr-only">
        Type a message to the assistant
      </label>
      <input
        id={`${id}-input`}
        type="text"
        value={value}
        maxLength={MAX_TYPED_LENGTH}
        autoComplete="off"
        enterKeyHint="send"
        disabled={!open}
        placeholder={open ? "Type a message..." : "Start talking above to send a message"}
        onChange={(event) => onChange(event.target.value)}
        className="h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-3.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60"
      />
      <Button
        type="submit"
        size="lg"
        variant="outline"
        data-control="send-text"
        disabled={!canSubmit}
        focusableWhenDisabled
        className="h-11 shrink-0 px-4 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      >
        <SendHorizontal aria-hidden="true" className="size-4" strokeWidth={1.75} />
        <span className="sr-only sm:not-sr-only">Send</span>
      </Button>
    </form>
  );
}
