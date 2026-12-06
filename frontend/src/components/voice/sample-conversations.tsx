"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";

import { AudioFailed, AudioProgress, PlayButton, useAudio } from "@/components/voice/audio-player";
import { LANGUAGE_LABELS, type LanguageCode } from "@/lib/domain/common";
import { sampleConversationHref } from "@/lib/navigation";
import type { ReplaySession } from "@/lib/voice/replay-view";
import { activeSegment, formatClock, type SampleAudio } from "@/lib/voice/sample-audio";
import { cn } from "@/lib/utils";

export type SampleConversationItem = {
  id: string;
  title: string;
  language: LanguageCode;
  /** The caller's opening question, in English. */
  description: string;
  audio: SampleAudio | null;
};

/** The sample conversations: each row plays in place, and the row opens the conversation. */
export function SampleConversationList({ items }: { items: readonly SampleConversationItem[] }) {
  return (
    <ul data-sample-conversations="" className="divide-y overflow-hidden rounded-xl border bg-card shadow-xs">
      {items.map((item) => (
        <ConversationRow key={item.id} item={item} />
      ))}
    </ul>
  );
}

function ConversationRow({ item }: { item: SampleConversationItem }) {
  return (
    <li data-conversation={item.id} className="relative flex items-start gap-4 px-4 py-4 transition-colors hover:bg-muted/25 sm:px-5">
      {item.audio ? <RowAudio item={item} audio={item.audio} /> : <RowText item={item} note="No audio" />}
    </li>
  );
}

function RowAudio({ item, audio: file }: { item: SampleConversationItem; audio: SampleAudio }) {
  const audio = useAudio(file.src, file.duration, "none");
  return (
    <>
      <audio {...audio.audioProps} />
      <PlayButton audio={audio} title={item.title} className="relative z-10 shrink-0" />
      <div className="min-w-0 flex-1">
        <RowText item={item} note={formatClock(file.duration)} />
        {audio.started && <AudioProgress audio={audio} title={item.title} className="relative z-10 mt-3" />}
        {audio.failed && <AudioFailed />}
      </div>
    </>
  );
}

function RowText({ item, note }: { item: SampleConversationItem; note: string }) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline justify-between gap-3">
        {/* The link covers the row (after:inset-0); the play controls sit above it. */}
        <Link
          href={sampleConversationHref(item.id)}
          className="group inline-flex items-center gap-1 rounded-sm font-medium text-pretty text-foreground after:absolute after:inset-0 hover:text-primary"
        >
          {item.title}
          <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/60 group-hover:text-primary" />
        </Link>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{note}</span>
      </div>
      <p className="mt-0.5 text-sm text-pretty text-muted-foreground">
        <span className="font-medium text-foreground/80">{LANGUAGE_LABELS[item.language]}</span> · {item.description}
      </p>
    </div>
  );
}

/** One conversation: its player, then the transcript with the line being spoken highlighted. */
export function ConversationDetail({ session, audio: file }: { session: ReplaySession; audio: SampleAudio | null }) {
  return file ? (
    <PlayerAndTranscript session={session} file={file} />
  ) : (
    <>
      <p className="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground">No audio is available for this conversation.</p>
      <ConversationTranscript session={session} active={null} />
    </>
  );
}

function PlayerAndTranscript({ session, file }: { session: ReplaySession; file: SampleAudio }) {
  const audio = useAudio(file.src, file.duration);
  const active = audio.started ? activeSegment(file.segments, audio.current) : null;
  return (
    <>
      <section aria-label="Player" data-player="" className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-xs sm:p-5">
        <div className="flex items-center gap-4">
          <audio {...audio.audioProps} />
          <PlayButton audio={audio} title={session.title} className="size-12" />
          <AudioProgress audio={audio} title={session.title} className="min-w-0 flex-1" />
        </div>
        {audio.failed && <AudioFailed />}
      </section>
      <ConversationTranscript session={session} active={active} />
    </>
  );
}

function ConversationTranscript({ session, active }: { session: ReplaySession; active: string | null }) {
  return (
    <section aria-label="Transcript">
      <ol className="flex flex-col gap-3">
        {session.messages.map((message) => {
          const user = message.role === "user";
          const speaking = active === message.id;
          return (
            <li
              key={message.id}
              data-message-id={message.id}
              data-message-role={message.role}
              aria-current={speaking ? "true" : undefined}
              className={cn(
                "rounded-xl border-l-2 px-4 py-3 transition-colors",
                speaking ? "border-primary bg-primary/[0.06]" : "border-transparent",
                !speaking && (user ? "bg-muted/50" : "bg-card"),
              )}
            >
              <p className="text-xs font-medium text-muted-foreground">{user ? session.speaker.name : "VaaniDesk"}</p>
              <p lang={message.language} className="mt-1 text-[15px] leading-relaxed text-foreground">
                {message.text}
              </p>
              {message.translation && (
                <p lang="en-IN" className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  {message.translation}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
