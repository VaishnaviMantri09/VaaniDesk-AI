import { describe, expect, it } from "vitest";

import { floatToPcm16, FrameAssembler, levelOf, Pcm16Decoder, StreamResampler } from "@/lib/voice/live/pcm";

const int16s = (buffer: ArrayBuffer) => {
  const view = new DataView(buffer);
  return Array.from({ length: buffer.byteLength / 2 }, (_, i) => view.getInt16(i * 2, true));
};

describe("floatToPcm16", () => {
  it("writes 16-bit little-endian samples, clipping out-of-range values", () => {
    const buffer = floatToPcm16([0, 1, -1, 0.5, 2, -3, Number.NaN]);
    expect(buffer.byteLength).toBe(14);
    expect(int16s(buffer)).toEqual([0, 32767, -32768, 16384, 32767, -32768, 0]);
    // Little-endian byte order: 32767 = 0xFF 0x7F.
    expect(Array.from(new Uint8Array(buffer, 2, 2))).toEqual([0xff, 0x7f]);
  });
});

describe("StreamResampler", () => {
  it("downsamples 48 kHz to 16 kHz by averaging each window of three", () => {
    const out = new StreamResampler(48_000, 16_000).push(Float32Array.from([0.3, 0.6, 0.9, -0.3, -0.6, -0.9]));
    expect(Array.from(out).map((v) => Number(v.toFixed(4)))).toEqual([0.6, -0.6]);
  });

  it("produces the right number of samples across uneven chunks (44.1 kHz)", () => {
    const resampler = new StreamResampler(44_100, 16_000);
    let total = 0;
    for (let i = 0; i < 100; i++) total += resampler.push(new Float32Array(441)).length;
    // One second of input → one second of output, give or take the sample held back.
    expect(total).toBeGreaterThanOrEqual(15_999);
    expect(total).toBeLessThanOrEqual(16_000);
  });

  it("gives the same result whether the input comes in one chunk or many", () => {
    const input = Float32Array.from({ length: 960 }, (_, i) => Math.sin(i / 7));
    const whole = new StreamResampler(48_000, 16_000).push(input);
    const split = new StreamResampler(48_000, 16_000);
    const parts = [split.push(input.subarray(0, 100)), split.push(input.subarray(100, 517)), split.push(input.subarray(517))];
    const joined = Float32Array.from(parts.flatMap((p) => Array.from(p)));
    expect(joined.length).toBe(whole.length);
    joined.forEach((v, i) => expect(v).toBeCloseTo(whole[i], 6));
  });

  it("passes 16 kHz through and upsamples lower rates", () => {
    expect(Array.from(new StreamResampler(16_000, 16_000).push(Float32Array.from([0.25, -0.25])))).toEqual([0.25, -0.25]);
    const up = new StreamResampler(8_000, 16_000).push(Float32Array.from([0, 1, 0]));
    expect(Array.from(up)).toEqual([0, 0.5, 1, 0.5]);
  });

  it("rejects invalid rates", () => {
    expect(() => new StreamResampler(0, 16_000)).toThrow(RangeError);
  });
});

describe("FrameAssembler", () => {
  it("hands out exact frames and keeps the rest for later", () => {
    const frames = new FrameAssembler(4);
    expect(frames.push(new Uint8Array([1, 2, 3]).buffer)).toEqual([]);
    const out = frames.push(new Uint8Array([4, 5, 6, 7, 8, 9]).buffer);
    expect(out.map((f) => Array.from(new Uint8Array(f)))).toEqual([[1, 2, 3, 4], [5, 6, 7, 8]]);
    expect(frames.flush()).toBeNull(); // A lone byte is not a whole sample.
  });

  it("flushes whole samples only, then nothing", () => {
    const frames = new FrameAssembler(8);
    frames.push(new Uint8Array([1, 2, 3, 4, 5]).buffer);
    expect(Array.from(new Uint8Array(frames.flush()!))).toEqual([1, 2, 3, 4]);
    expect(frames.flush()).toBeNull();
  });

  it("requires even, positive frame sizes", () => {
    expect(() => new FrameAssembler(3)).toThrow(RangeError);
  });
});

describe("Pcm16Decoder", () => {
  it("decodes little-endian samples to floats", () => {
    const decoded = new Pcm16Decoder().decode(floatToPcm16([0, 0.5, -1]));
    expect(Array.from(decoded).map((v) => Number(v.toFixed(3)))).toEqual([0, 0.5, -1]);
  });

  it("carries a split sample over to the next chunk", () => {
    const bytes = new Uint8Array(floatToPcm16([0.25, -0.25]));
    const decoder = new Pcm16Decoder();
    const first = decoder.decode(bytes.slice(0, 3).buffer);
    const second = decoder.decode(bytes.slice(3).buffer);
    expect(first.length).toBe(1);
    expect(second.length).toBe(1);
    expect(second[0]).toBeCloseTo(-0.25, 3);
  });
});

describe("levelOf", () => {
  it("is 0 for silence and grows with loudness, capped at 1", () => {
    expect(levelOf([])).toBe(0);
    expect(levelOf(new Float32Array(10))).toBe(0);
    expect(levelOf(new Float32Array(10).fill(0.1))).toBeCloseTo(0.4);
    expect(levelOf(new Float32Array(10).fill(1))).toBe(1);
  });
});
