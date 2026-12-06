/*
 * PCM audio helpers for the live assistant (pure, no Web Audio).
 *
 * Microphone audio arrives as Float32 samples at the device rate (usually 44.1 or 48 kHz) and is
 * sent to the backend as 16-bit little-endian mono PCM at 16 kHz. Spoken replies arrive as 16-bit
 * little-endian mono PCM at 24 kHz and are played as Float32.
 */

/** Float samples in [-1, 1] as 16-bit little-endian PCM bytes (out-of-range values are clipped). */
export function floatToPcm16(samples: ArrayLike<number>): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, Number.isFinite(samples[i]) ? samples[i] : 0));
    view.setInt16(i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }
  return buffer;
}

/**
 * Converts a stream of Float32 chunks from `inputRate` to `outputRate`, keeping its position
 * between chunks so chunk boundaries add no clicks or drift. Downsampling averages each output
 * sample's window of input samples (a simple low-pass that keeps speech intelligible);
 * upsampling interpolates linearly.
 */
export class StreamResampler {
  private readonly ratio: number;
  private carry: Float32Array = new Float32Array(0);
  /** Position of the next output sample, in input samples from the start of `carry`. */
  private position = 0;

  constructor(
    readonly inputRate: number,
    readonly outputRate: number,
  ) {
    if (!(inputRate > 0) || !(outputRate > 0)) throw new RangeError("Sample rates must be positive.");
    this.ratio = inputRate / outputRate;
  }

  push(chunk: Float32Array): Float32Array {
    if (this.ratio === 1) return chunk.slice();
    const input = new Float32Array(this.carry.length + chunk.length);
    input.set(this.carry);
    input.set(chunk, this.carry.length);

    const out: number[] = [];
    let pos = this.position;
    if (this.ratio > 1) {
      while (pos + this.ratio <= input.length) {
        const start = Math.floor(pos);
        const end = Math.max(start + 1, Math.floor(pos + this.ratio));
        let sum = 0;
        for (let i = start; i < end; i++) sum += input[i];
        out.push(sum / (end - start));
        pos += this.ratio;
      }
    } else {
      while (pos + 1 < input.length) {
        const i = Math.floor(pos);
        const frac = pos - i;
        out.push(input[i] * (1 - frac) + input[i + 1] * frac);
        pos += this.ratio;
      }
    }
    const keepFrom = Math.min(Math.floor(pos), input.length);
    this.carry = input.slice(keepFrom);
    this.position = pos - keepFrom;
    return Float32Array.from(out);
  }

  reset(): void {
    this.carry = new Float32Array(0);
    this.position = 0;
  }
}

/**
 * Collects PCM bytes and hands them out in frames of exactly `frameBytes` (the last one, on
 * `flush`, may be shorter). Frames are whole 16-bit samples, as the backend requires.
 */
export class FrameAssembler {
  private pending: Uint8Array = new Uint8Array(0);

  constructor(readonly frameBytes: number) {
    if (frameBytes <= 0 || frameBytes % 2) throw new RangeError("Frames must be a positive, even number of bytes.");
  }

  push(bytes: ArrayBuffer): ArrayBuffer[] {
    const merged = new Uint8Array(this.pending.length + bytes.byteLength);
    merged.set(this.pending);
    merged.set(new Uint8Array(bytes), this.pending.length);
    const frames: ArrayBuffer[] = [];
    let offset = 0;
    while (merged.length - offset >= this.frameBytes) {
      frames.push(merged.slice(offset, offset + this.frameBytes).buffer);
      offset += this.frameBytes;
    }
    this.pending = merged.slice(offset);
    return frames;
  }

  /** The remaining bytes as one frame (trimmed to whole samples), or null if there are none. */
  flush(): ArrayBuffer | null {
    const usable = this.pending.length - (this.pending.length % 2);
    const frame = usable > 0 ? this.pending.slice(0, usable).buffer : null;
    this.pending = new Uint8Array(0);
    return frame;
  }
}

/**
 * Decodes 16-bit little-endian PCM into Float32 samples. A chunk with an odd number of bytes
 * keeps its last byte for the next chunk, so a split sample is never misread.
 */
export class Pcm16Decoder {
  private leftover: number | null = null;

  decode(bytes: ArrayBuffer): Float32Array {
    let data = new Uint8Array(bytes);
    if (this.leftover !== null) {
      const joined = new Uint8Array(data.length + 1);
      joined[0] = this.leftover;
      joined.set(data, 1);
      data = joined;
      this.leftover = null;
    }
    if (data.length % 2) {
      this.leftover = data[data.length - 1];
      data = data.subarray(0, data.length - 1);
    }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const samples = new Float32Array(data.length / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 0x8000;
    return samples;
  }

  reset(): void {
    this.leftover = null;
  }
}

/** Loudness of a chunk in [0, 1] (RMS, scaled so normal speech fills most of the range). */
export function levelOf(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}
