import { describe, expect, it } from "vitest";

import { floatToPcm16 } from "@/lib/voice/live/pcm";
import { PcmPlayer, type PlayerStatus } from "@/lib/voice/live/player";
import { FakeAudioContext } from "@/lib/voice/live/testing";

function setup(context: FakeAudioContext | null = new FakeAudioContext()) {
  const log = { playing: [] as boolean[], statuses: [] as PlayerStatus[] };
  const player = new PcmPlayer({
    createContext: () => context,
    onPlaying: (p) => log.playing.push(p),
    onStatus: (s) => log.statuses.push(s),
  });
  return { player, context, log };
}

/** `ms` of 24 kHz PCM16 audio. */
const chunk = (ms: number) => floatToPcm16(new Float32Array((24_000 * ms) / 1000).fill(0.1));

describe("PcmPlayer", () => {
  it("plays chunks back to back at 24 kHz and reports when it starts and stops", async () => {
    const { player, context, log } = setup();
    expect(await player.unlock()).toBe("on");
    player.play(chunk(100));
    player.play(chunk(200));
    expect(context!.bufferRates).toEqual([24_000, 24_000]);
    const [first, second] = context!.sources;
    expect(first.startedAt).toBeCloseTo(0.08); // Small lead before the first chunk.
    expect(second.startedAt).toBeCloseTo(0.18); // Right after the first.
    expect(log.playing).toEqual([true]);
    first.onended?.();
    expect(log.playing).toEqual([true]);
    second.onended?.();
    expect(log.playing).toEqual([true, false]);
  });

  it("stops immediately when interrupted", async () => {
    const { player, context, log } = setup();
    await player.unlock();
    player.play(chunk(500));
    player.play(chunk(500));
    player.stop();
    expect(context!.sources.every((s) => s.stopped)).toBe(true);
    expect(log.playing).toEqual([true, false]);
    // A fresh reply after the interruption starts from now, not after the old queue.
    context!.currentTime = 2;
    player.play(chunk(100));
    expect(context!.sources.at(-1)!.startedAt).toBeCloseTo(2.08);
  });

  it("drops audio while muted, and resumes when unmuted", async () => {
    const { player, context, log } = setup();
    await player.unlock();
    player.setMuted(true);
    player.play(chunk(100));
    expect(context!.sources).toHaveLength(0);
    player.setMuted(false);
    player.play(chunk(100));
    expect(context!.sources).toHaveLength(1);
    expect(log.statuses).toEqual(["muted", "on"]);
  });

  it("reports sound blocked by the browser, then plays once enabled", async () => {
    const context = new FakeAudioContext("suspended");
    const { player, log } = setup(context);
    expect(await player.unlock()).toBe("blocked");
    player.play(chunk(100));
    expect(context.sources).toHaveLength(0);
    // "Enable sound": the browser now allows it.
    (context as unknown as { resumes: string }).resumes = "running";
    expect(await player.unlock()).toBe("on");
    player.play(chunk(100));
    expect(context.sources).toHaveLength(1);
    expect(log.statuses).toEqual(["blocked", "on"]);
  });

  it("treats a rejected resume as blocked", async () => {
    const { player } = setup(new FakeAudioContext("reject"));
    expect(await player.unlock()).toBe("blocked");
  });

  it("reports unavailable when there is no Web Audio", async () => {
    const { player, log } = setup(null);
    expect(await player.unlock()).toBe("unavailable");
    player.play(chunk(100)); // Harmless.
    expect(log.statuses).toEqual(["unavailable"]);
  });

  it("reports a playback failure once and stops trying", async () => {
    const { player, context, log } = setup();
    await player.unlock();
    context!.failCreateBuffer = true;
    player.play(chunk(100));
    player.play(chunk(100));
    expect(log.statuses).toEqual(["failed"]);
  });

  it("ignores empty chunks and closes its context", async () => {
    const { player, context } = setup();
    await player.unlock();
    player.play(new ArrayBuffer(0));
    expect(context!.sources).toHaveLength(0);
    await player.close();
    expect(context!.closed).toBe(true);
  });
});
