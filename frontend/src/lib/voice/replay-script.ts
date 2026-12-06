import type { LiveState } from "@/lib/voice/session-machine";

/*
 * Deterministic replay of a recorded conversation.
 *
 * A recording becomes a fixed list of steps ("beats"). Each user message is one SPEAK beat
 * (the user talking, phase "listening"). Each assistant message is UNDERSTAND (thinking), then
 * PROCESS and VERIFY (thinking) when it carries a simulated action, then RESPOND (speaking).
 * Everything the UI shows for a given beat is derived by pure functions below, so the same
 * recording and beat always produce the same screen.
 */

export const PIPELINE_STAGES = ["speak", "understand", "process", "verify", "respond"] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export type ReplayBeat = {
  phase: LiveState;
  stage: PipelineStage;
  /** Index of the message this beat belongs to. */
  messageIndex: number;
  durationMs: number;
};

/** Step durations. Speaking time scales with message length within fixed bounds. */
export const REPLAY_TIMING = {
  connectMs: 900,
  speakBaseMs: 900,
  speakPerCharMs: 18,
  speakMaxMs: 3200,
  understandMs: 900,
  processMs: 1100,
  verifyMs: 800,
  respondBaseMs: 800,
  respondPerCharMs: 16,
  respondMaxMs: 4200,
} as const;

/** The minimal message shape the replay needs (satisfied by domain and view messages). */
export type ScriptMessage = { role: "user" | "assistant"; text: string; action: unknown };

const scaled = (base: number, perChar: number, max: number, text: string) =>
  Math.min(max, base + perChar * [...text].length);

export function buildReplayScript(messages: readonly ScriptMessage[]): ReplayBeat[] {
  const t = REPLAY_TIMING;
  const beats: ReplayBeat[] = [];
  messages.forEach((message, messageIndex) => {
    if (message.role === "user") {
      beats.push({ phase: "listening", stage: "speak", messageIndex, durationMs: scaled(t.speakBaseMs, t.speakPerCharMs, t.speakMaxMs, message.text) });
      return;
    }
    beats.push({ phase: "thinking", stage: "understand", messageIndex, durationMs: t.understandMs });
    if (message.action) {
      beats.push({ phase: "thinking", stage: "process", messageIndex, durationMs: t.processMs });
      beats.push({ phase: "thinking", stage: "verify", messageIndex, durationMs: t.verifyMs });
    }
    beats.push({ phase: "speaking", stage: "respond", messageIndex, durationMs: scaled(t.respondBaseMs, t.respondPerCharMs, t.respondMaxMs, message.text) });
  });
  return beats;
}

/** Total replay time, including the simulated connection step. */
export function replayDurationMs(script: readonly ReplayBeat[]): number {
  return script.reduce<number>((sum, beat) => sum + beat.durationMs, REPLAY_TIMING.connectMs);
}

export type ActionProgress = "hidden" | "running" | "verifying" | "done";

export type ReplayFrame = {
  /** Message indexes visible in the transcript, in order. */
  visible: number[];
  /** User message currently being spoken (shown as a "speaking…" placeholder), if any. */
  speakingIndex: number | null;
  /** Progress of each action-bearing assistant message's action card, by message index. */
  actions: Record<number, ActionProgress>;
  /** Pipeline stage of the current beat (null before the first beat or after the last). */
  stage: PipelineStage | null;
};

/**
 * What the transcript shows at a given beat. `beat` is -1 before the replay starts and
 * `script.length` once it has completed.
 */
export function frameAt(script: readonly ReplayBeat[], beat: number, messageCount: number): ReplayFrame {
  const firstBeatOf = (messageIndex: number, stage: PipelineStage) =>
    script.findIndex((b) => b.messageIndex === messageIndex && b.stage === stage);

  const visible: number[] = [];
  const actions: Record<number, ActionProgress> = {};
  for (let i = 0; i < messageCount; i++) {
    const speak = firstBeatOf(i, "speak");
    const respond = firstBeatOf(i, "respond");
    if (speak !== -1 && beat > speak) visible.push(i); // user line appears once spoken
    if (respond !== -1 && beat >= respond) visible.push(i); // assistant line appears as it speaks

    const process = firstBeatOf(i, "process");
    if (process !== -1) {
      const verify = firstBeatOf(i, "verify");
      actions[i] = beat < process ? "hidden" : beat === process ? "running" : beat === verify ? "verifying" : "done";
    }
  }

  const current = beat >= 0 && beat < script.length ? script[beat] : null;
  return {
    visible,
    speakingIndex: current?.stage === "speak" ? current.messageIndex : null,
    actions,
    stage: current?.stage ?? null,
  };
}

export type StageStatus = "upcoming" | "current" | "done" | "skipped";

/**
 * Status of each pipeline stage for the current turn (a turn starts at each SPEAK beat).
 * Stages a turn does not use (PROCESS and VERIFY when there is no action) show as skipped
 * once the turn has moved past them.
 */
export function stageStatuses(script: readonly ReplayBeat[], beat: number): Record<PipelineStage, StageStatus> {
  const result = Object.fromEntries(PIPELINE_STAGES.map((s) => [s, "upcoming"])) as Record<PipelineStage, StageStatus>;
  if (beat < 0 || script.length === 0) return result;

  const completed = beat >= script.length;
  const anchor = completed ? script.length - 1 : beat;
  let turnStart = anchor;
  while (turnStart > 0 && script[turnStart].stage !== "speak") turnStart--;
  let turnEnd = anchor;
  while (turnEnd + 1 < script.length && script[turnEnd + 1].stage !== "speak") turnEnd++;

  const currentOrder = completed ? PIPELINE_STAGES.length : PIPELINE_STAGES.indexOf(script[beat].stage);
  for (const [order, stage] of PIPELINE_STAGES.entries()) {
    const indexes: number[] = [];
    for (let i = turnStart; i <= turnEnd; i++) if (script[i].stage === stage) indexes.push(i);
    if (indexes.length === 0) result[stage] = order < currentOrder ? "skipped" : "upcoming";
    else if (indexes.includes(beat)) result[stage] = "current";
    else if (indexes.every((i) => i < beat)) result[stage] = "done";
    else result[stage] = "upcoming";
  }
  return result;
}
