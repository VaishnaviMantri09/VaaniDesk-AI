"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  BadgeIndianRupee,
  Info,
  LoaderCircle,
  Mic,
  MicOff,
  RotateCcw,
  Square,
  UserRound,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { LANGUAGE_LABELS, LANGUAGE_NATIVE_LABELS } from "@/lib/domain/common";
import { cn } from "@/lib/utils";
import { BILLED_START_ARM_MS } from "@/lib/voice/live/controller";
import { describeLiveStatus, noticeText, type LivePhase } from "@/lib/voice/live/copy";
import {
  awaitsBillingAcceptance,
  canRequestHandoff,
  canStart,
  canTalk,
  isOpen,
  sessionTakesAudio,
  type LiveState,
} from "@/lib/voice/live/machine";
import type { LiveSupport } from "@/lib/voice/live/microphone";
import type { PressInput } from "@/lib/voice/live/press";
import { LIVE_LANGUAGES, type LiveLanguage } from "@/lib/voice/live/protocol";

const BARS = [0.45, 0.7, 1, 0.75, 0.5];

const STATUS_DOT: Record<LivePhase, string> = {
  idle: "bg-muted-foreground/50",
  connecting: "bg-primary animate-pulse",
  ready: "bg-success",
  listening: "bg-primary animate-pulse",
  thinking: "bg-primary animate-pulse",
  speaking: "bg-primary animate-pulse",
  waiting: "bg-warning",
  ended: "bg-muted-foreground/50",
  error: "bg-destructive",
};

const NOTICE_STYLES = {
  info: "border-border bg-muted/50",
  success: "border-success/35 bg-success/5",
  warning: "border-warning/35 bg-warning/5",
  error: "border-destructive/35 bg-destructive/5",
} as const;

export type LiveHeaderBarProps = {
  state: LiveState;
  language: LiveLanguage;
  onLanguageChange: (language: LiveLanguage) => void;
  onEnd: () => void;
  onRequestHandoff: () => void;
  onToggleMute: () => void;
  onEnableSound: () => void;
};

/** Compact top bar of the conversation card: mode indicator, language picker, and session actions. */
export function LiveHeaderBar({
  state,
  language,
  onLanguageChange,
  onEnd,
  onRequestHandoff,
  onToggleMute,
  onEnableSound,
}: LiveHeaderBarProps) {
  const open = isOpen(state);
  const status = describeLiveStatus(state);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/25 px-4 py-3 sm:px-5">
      <div className="flex min-w-0 flex-wrap items-center gap-2.5">
        <ModeBadge state={state} />
        <p role="status" data-live-status="" className="sr-only">
          <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full motion-reduce:animate-none", STATUS_DOT[status.phase])} />
          <span>{status.title}</span>
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <LanguageSelector state={state} language={language} onChange={onLanguageChange} />

        {(open || (state.sound !== "on" && state.sound !== "muted")) && (
          <SoundControl state={state} onToggleMute={onToggleMute} onEnableSound={onEnableSound} />
        )}

        {open && (
          <Button
            size="sm"
            variant="ghost"
            data-control="request-handoff"
            disabled={!canRequestHandoff(state)}
            focusableWhenDisabled
            onClick={onRequestHandoff}
            className="h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            {state.handoffRequested ? (
              <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />
            ) : (
              <UserRound aria-hidden="true" className="size-3.5" />
            )}
            <span className="hidden sm:inline">{state.handoffRequested ? "Preparing..." : "Hand off"}</span>
          </Button>
        )}

        {!canStart(state) && (
          <Button
            size="sm"
            variant="outline"
            data-control="end-session"
            disabled={state.connection === "closing"}
            focusableWhenDisabled
            onClick={onEnd}
            className="h-8 px-3 text-xs aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            {state.connection === "connecting" || state.connection === "closing" ? (
              <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />
            ) : (
              <Square aria-hidden="true" className="size-3" />
            )}
            {state.connection === "connecting" ? "Cancel" : state.connection === "closing" ? "Ending..." : "End"}
          </Button>
        )}
      </div>
    </div>
  );
}

/** User-facing alerts only (microphone problems, action results). No mode banners. */
export function LiveBanners({
  state,
  onDismissNotice,
}: {
  state: LiveState;
  onDismissNotice: () => void;
}) {
  return (
    <div className="space-y-2 px-4 pt-3 empty:hidden sm:px-5">
      {state.notice && (
        <div
          role={state.notice.tone === "error" ? "alert" : undefined}
          data-notice={state.notice.code}
          data-tone={state.notice.tone}
          className={cn(
            "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs text-foreground sm:text-sm",
            NOTICE_STYLES[state.notice.tone],
          )}
        >
          <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
          <p className="min-w-0 flex-1">{noticeText(state.notice)}</p>
          <button
            type="button"
            onClick={onDismissNotice}
            className="-m-1 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <X aria-hidden="true" className="size-3.5" />
            <span className="sr-only">Dismiss message</span>
          </button>
        </div>
      )}
    </div>
  );
}

export type LiveVoiceControlsProps = {
  state: LiveState;
  support: LiveSupport | null;
  level: number;
  onStart: () => void;
  onStartBilled: () => void;
  onPress: (input: PressInput) => void;
};

/**
 * Primary voice action area: Start talking (when idle), Billing confirmation (when required by Gemini mode),
 * or the prominent push-to-talk Microphone button (when an audio session is open).
 */
export function LiveVoiceControls({
  state,
  support,
  level,
  onStart,
  onStartBilled,
  onPress,
}: LiveVoiceControlsProps) {
  const open = isOpen(state);
  const status = describeLiveStatus(state);
  const billingDecision = awaitsBillingAcceptance(state);
  const takesAudio = sessionTakesAudio(state);
  const micUnavailable = support !== null && !support.microphone;

  return (
    <div data-live-phase={status.phase} className="flex flex-col items-center gap-2.5 text-center">
      {billingDecision ? (
        <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-xl border border-warning/45 bg-warning/5 p-4">
          <p className="text-xs text-pretty text-muted-foreground">{status.detail}</p>
          <BilledStartButton onStartBilled={onStartBilled} />
        </div>
      ) : canStart(state) ? (
        <>
          <Button
            size="lg"
            data-control="start-session"
            onClick={onStart}
            className="h-12 min-w-48 gap-2.5 rounded-full px-6 text-[15px] font-medium shadow-xs"
          >
            {state.connection === "idle" ? (
              <Mic aria-hidden="true" className="size-4" strokeWidth={2} />
            ) : (
              <RotateCcw aria-hidden="true" className="size-4" strokeWidth={2} />
            )}
            {state.connection === "idle" ? "Start talking" : "Start new conversation"}
          </Button>
          <p className={cn("max-w-md text-xs", status.phase === "error" ? "font-medium text-destructive" : "text-muted-foreground")}>
            {status.phase === "error" ? `${status.title} ${status.detail}` : status.detail}
          </p>
        </>
      ) : open && takesAudio ? (
        <TalkButton state={state} level={level} onPress={onPress} />
      ) : open && !takesAudio ? (
        <p data-talk-unavailable="" className="text-xs text-muted-foreground">
          {status.detail}
        </p>
      ) : (
        <p className="inline-flex items-center gap-2 py-1 text-sm text-muted-foreground">
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin text-primary motion-reduce:animate-none" />
          {status.title}
        </p>
      )}

      {micUnavailable && !billingDecision && (
        <p data-mic-status={state.micStatus} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <MicOff aria-hidden="true" className="size-3.5" />
          Microphone isn&apos;t available in this browser. You can still type below.
        </p>
      )}
    </div>
  );
}

function LanguageSelector({
  state,
  language,
  onChange,
}: {
  state: LiveState;
  language: LiveLanguage;
  onChange: (language: LiveLanguage) => void;
}) {
  const id = useId();
  const locked = !canStart(state);
  const shown = (locked ? state.session?.language : null) ?? language;

  return (
    <div
      role="radiogroup"
      aria-label="Reply language"
      data-language-selector=""
      data-language={shown}
      data-locked={locked}
      className="inline-flex rounded-lg border bg-card p-0.5"
    >
      {LIVE_LANGUAGES.map((code) => (
        <label
          key={code}
          className={cn(
            "relative rounded-md px-2 py-1 text-xs font-medium transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
            code === shown ? "bg-primary text-primary-foreground" : "text-muted-foreground",
            locked ? "cursor-not-allowed opacity-60" : "cursor-pointer",
            !locked && code !== shown && "hover:bg-muted hover:text-foreground",
          )}
        >
          <input
            type="radio"
            name={`${id}-language`}
            value={code}
            data-language-option={code}
            checked={code === shown}
            disabled={locked}
            onChange={() => onChange(code)}
            className="sr-only"
          />
          <span lang={code.slice(0, 2)}>{LANGUAGE_NATIVE_LABELS[code]}</span>
          <span className="sr-only"> ({LANGUAGE_LABELS[code]})</span>
        </label>
      ))}
    </div>
  );
}

function BilledStartButton({ onStartBilled }: { onStartBilled: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setArmed(true), BILLED_START_ARM_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <Button
      size="lg"
      data-control="start-billed-session"
      data-armed={armed}
      disabled={!armed}
      focusableWhenDisabled
      onClick={onStartBilled}
      className="h-10 min-w-44 bg-warning px-4 text-white hover:bg-warning/90 aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
    >
      <BadgeIndianRupee aria-hidden="true" className="size-4" />
      Start Gemini session
    </Button>
  );
}

function ModeBadge({ state }: { state: LiveState }) {
  const mode = state.session?.mode;
  const label =
    mode === "gemini"
      ? "Gemini Live"
      : mode === "offline"
        ? "Demo mode"
        : mode === "fake_audio"
          ? "Local audio test"
          : "Not connected";
  return (
    <span
      data-live-mode={mode ?? "unknown"}
      className="inline-flex items-center rounded-full border bg-card px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground"
    >
      {label}
    </span>
  );
}

function SoundControl({
  state,
  onToggleMute,
  onEnableSound,
}: {
  state: LiveState;
  onToggleMute: () => void;
  onEnableSound: () => void;
}) {
  if (state.session?.mode === "offline") return null;
  if (state.sound === "unavailable" || state.sound === "failed") {
    return (
      <span data-sound={state.sound} className="inline-flex items-center gap-1 text-xs text-muted-foreground">
        <VolumeX aria-hidden="true" className="size-3.5" />
        <span className="sr-only">Sound unavailable</span>
      </span>
    );
  }
  if (state.sound === "blocked") {
    return (
      <Button variant="outline" size="sm" data-control="enable-sound" onClick={onEnableSound} className="h-8 px-2.5 text-xs">
        <Volume2 aria-hidden="true" className="size-3.5" />
        Enable sound
      </Button>
    );
  }
  const muted = state.sound === "muted";
  return (
    <Button
      variant="ghost"
      size="sm"
      data-control="mute"
      aria-pressed={muted}
      aria-label={muted ? "Unmute assistant voice" : "Mute assistant voice"}
      onClick={onToggleMute}
      className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
    >
      {muted ? <VolumeX aria-hidden="true" className="size-3.5" /> : <Volume2 aria-hidden="true" className="size-3.5" />}
      <span className="hidden sm:inline">{muted ? "Muted" : "Sound"}</span>
    </Button>
  );
}

type TalkButtonProps = { state: LiveState; level: number; onPress: (input: PressInput) => void };

function TalkButton({ state, level, onPress }: TalkButtonProps) {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const lastPressEnd = useRef(-Infinity);

  useEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body || active.getAttribute("data-control") === "end-session") {
      buttonRef.current?.focus();
    }
  }, []);

  const recording = state.recording !== null;
  const enabled = canTalk(state);
  const requesting = state.micStatus === "requesting";

  const label = requesting
    ? "Allow microphone..."
    : state.recording === "latched"
      ? "Tap to send"
      : state.recording === "hold"
        ? "Release to send"
        : "Hold to talk";

  const hint = recording
    ? "Listening... release or tap again to send."
    : enabled
      ? "Hold to speak, or tap once to start and tap again to send."
      : "Wait for the assistant to finish.";

  const isTalkKey = (key: string) => key === " " || key === "Enter";

  return (
    <div className="flex flex-col items-center gap-2 py-1">
      <button
        ref={buttonRef}
        type="button"
        data-control="push-to-talk"
        aria-pressed={recording}
        aria-disabled={!enabled || undefined}
        aria-describedby={`${id}-hint`}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || !enabled) return;
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture?.(event.pointerId);
          onPress("down");
        }}
        onPointerUp={(event) => {
          if (!event.isPrimary) return;
          lastPressEnd.current = event.timeStamp;
          onPress("up");
        }}
        onPointerCancel={() => onPress("cancel")}
        onKeyDown={(event) => {
          if (!isTalkKey(event.key)) return;
          event.preventDefault();
          if (!event.repeat && enabled) onPress("down");
        }}
        onKeyUp={(event) => {
          if (!isTalkKey(event.key)) return;
          event.preventDefault();
          lastPressEnd.current = event.timeStamp;
          onPress("up");
        }}
        onBlur={() => onPress("cancel")}
        onClick={(event) => {
          if (event.detail !== 0 || event.timeStamp - lastPressEnd.current < 400 || !enabled) return;
          onPress("click");
        }}
        onContextMenu={(event) => event.preventDefault()}
        className={cn(
          "relative grid size-16 touch-none place-items-center rounded-full shadow-sm transition-[background-color,transform,box-shadow] duration-150 outline-none select-none [-webkit-touch-callout:none] focus-visible:ring-4 focus-visible:ring-ring/50 sm:size-[4.5rem]",
          recording
            ? "scale-105 bg-destructive text-white ring-4 ring-destructive/25"
            : "bg-primary text-primary-foreground hover:bg-primary/90",
          !enabled && !recording && "cursor-not-allowed opacity-50",
        )}
      >
        {requesting ? (
          <LoaderCircle aria-hidden="true" className="size-7 animate-spin motion-reduce:animate-none" />
        ) : (
          <Mic aria-hidden="true" className="size-7" strokeWidth={1.75} />
        )}
        <span className="sr-only">Hold to talk</span>
      </button>

      <div className="flex items-center gap-2">
        <p aria-hidden="true" className="text-sm font-medium text-foreground">
          {label}
        </p>
        {recording && (
          <div aria-hidden="true" data-level="" className="flex h-4 items-center gap-0.5">
            {BARS.map((weight, index) => (
              <span
                key={index}
                className="w-1 rounded-full bg-destructive transition-[height] duration-75"
                style={{ height: `${Math.round(16 * Math.max(0.2, Math.min(1, level * weight * 1.6)))}px` }}
              />
            ))}
          </div>
        )}
      </div>

      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
    </div>
  );
}
