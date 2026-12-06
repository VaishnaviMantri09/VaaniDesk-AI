"use client";

import { type ComponentProps, useRef, useState } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatClock } from "@/lib/voice/sample-audio";
import { cn } from "@/lib/utils";

/** The one element playing right now: starting another pauses it, so only one plays at a time. */
let playingElement: HTMLAudioElement | null = null;

/**
 * Native <audio> playback state. Render `<audio {...audioProps} />` and drive it with `toggle` and
 * `seek`. `knownDuration` (from the manifest) shows before the file's metadata has loaded.
 */
export function useAudio(src: string, knownDuration: number, preload: "none" | "metadata" = "metadata") {
  const ref = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(knownDuration);
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const ended = started && !playing && current >= duration - 0.05;

  function toggle() {
    const element = ref.current;
    if (!element) return;
    if (!element.paused) {
      element.pause();
      return;
    }
    if (element.ended) element.currentTime = 0;
    setStarted(true);
    setFailed(false);
    // AbortError only means a pause interrupted the start; anything else means it cannot play.
    element.play().catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === "AbortError")) setFailed(true);
    });
  }

  function seek(time: number) {
    const element = ref.current;
    if (!element) return;
    element.currentTime = time;
    setCurrent(time);
    setStarted(true);
  }

  const audioProps: ComponentProps<"audio"> = {
    ref,
    src,
    preload,
    onPlay: (event) => {
      if (playingElement && playingElement !== event.currentTarget) playingElement.pause();
      playingElement = event.currentTarget;
      setPlaying(true);
    },
    onPause: (event) => {
      if (playingElement === event.currentTarget) playingElement = null;
      setPlaying(false);
    },
    onTimeUpdate: (event) => setCurrent(event.currentTarget.currentTime),
    onDurationChange: (event) => {
      if (Number.isFinite(event.currentTarget.duration)) setDuration(event.currentTarget.duration);
    },
    onEnded: (event) => setCurrent(event.currentTarget.duration),
    onError: () => {
      setFailed(true);
      setPlaying(false);
    },
  };

  return { audioProps, playing, current, duration, started, ended, failed, toggle, seek };
}

export type AudioState = ReturnType<typeof useAudio>;

/** Play, Pause or Replay, named for the conversation so each row's button is distinct. */
export function PlayButton({ audio, title, className }: { audio: AudioState; title: string; className?: string }) {
  const [label, Icon] = audio.playing ? ["Pause", Pause] : audio.ended ? ["Replay", RotateCcw] : ["Play", Play];
  return (
    <Button
      type="button"
      size="icon-lg"
      onClick={audio.toggle}
      aria-label={`${label} ${title}`}
      data-play-button={audio.playing ? "pause" : audio.ended ? "replay" : "play"}
      className={cn("size-10 rounded-full", className)}
    >
      <Icon aria-hidden="true" className={cn("size-4", label === "Play" && "translate-x-px")} fill={label === "Replay" ? "none" : "currentColor"} />
    </Button>
  );
}

/** Seekable progress bar with the playback position and the duration. */
export function AudioProgress({ audio, title, className }: { audio: AudioState; title: string; className?: string }) {
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <input
        type="range"
        min={0}
        max={audio.duration}
        step={0.1}
        value={Math.min(audio.current, audio.duration)}
        onChange={(event) => audio.seek(Number(event.target.value))}
        aria-label={`Playback position, ${title}`}
        aria-valuetext={`${formatClock(audio.current)} of ${formatClock(audio.duration)}`}
        className="h-1.5 min-w-0 flex-1 cursor-pointer accent-primary"
      />
      <span data-audio-time="" className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatClock(audio.current)} / {formatClock(audio.duration)}
      </span>
    </div>
  );
}

/** Shown when the browser cannot load or play the file. */
export function AudioFailed() {
  return (
    <p role="alert" className="text-xs text-destructive">
      This recording could not be played.
    </p>
  );
}
