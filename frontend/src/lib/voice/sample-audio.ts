import manifest from "@/lib/voice/sample-audio.json";

/*
 * Audio for the sample conversations: one file per conversation in public/audio/samples, voiced
 * with Gemini text-to-speech by backend/scripts/generate_sample_audio.py, which also writes the
 * manifest (duration and where each line starts and ends, in seconds).
 */

export type SampleAudioSegment = { messageId: string; start: number; end: number };
export type SampleAudio = { src: string; duration: number; segments: SampleAudioSegment[] };

const audio: Readonly<Record<string, SampleAudio>> = manifest;

/** The conversation's audio, or null when none was generated for it. */
export function getSampleAudio(sessionId: string): SampleAudio | null {
  return audio[sessionId] ?? null;
}

/** 0 → "0:00", 75.4 → "1:15". */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The line being spoken at `time`, or null between lines and before playback starts. */
export function activeSegment(segments: readonly SampleAudioSegment[], time: number): string | null {
  return segments.find((s) => time >= s.start && time < s.end)?.messageId ?? null;
}
