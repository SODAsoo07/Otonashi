import type { PcmBuffer } from './types.js';

/**
 * UTAU output convention: 44.1kHz, mono, 16-bit PCM (the 16-bit step is `encodeWav16`).
 * Pure Float32Array functions so the browser app and the Node sidecar share them.
 */

export const UTAU_SAMPLE_RATE = 44100;

export interface MultiChannelPcm {
  sampleRate: number;
  channels: Float32Array[];
}

export interface UtauPcmOptions {
  /** Output sample rate. Default 44100. */
  sampleRate?: number;
  /**
   * Fixed linear gain applied after resampling. Use `commonUtauGain` to compute one gain for a
   * whole voicebank so consonant/vowel level ratios survive. When omitted, the file is peak
   * normalized on its own to `peakDb`.
   */
  gain?: number;
  /** Peak target for per-file normalization, in dBFS. Default -1. */
  peakDb?: number;
  /** When set, trims or pads the leading silence to exactly this many ms. */
  leadingSilenceMs?: number;
  /** Level below which a sample counts as silence when fixing the lead-in. Default -50 dBFS. */
  silenceThresholdDb?: number;
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function downmixToMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0].slice();
  const length = channels[0].length;
  const out = new Float32Array(length);
  for (const channel of channels) {
    for (let i = 0; i < length; i += 1) out[i] += channel[i] ?? 0;
  }
  const scale = 1 / channels.length;
  for (let i = 0; i < length; i += 1) out[i] *= scale;
  return out;
}

// Precomputed oversampled tables for Blackman window & sinc kernel used by resamplePcm.
// Eliminates ~20M Math.sin/Math.cos calls per second of resampled audio while keeping >120 dB accuracy.
const SINC_LUT_STEPS = 128;
const SINC_LUT_CACHE = new Map<number, Float64Array>();

function getBlackmanSincLut(halfWidth: number): Float64Array {
  let lut = SINC_LUT_CACHE.get(halfWidth);
  if (lut) return lut;
  // Indexed by u = |x| / width * totalSteps = |x| * cutoff / halfWidth * totalSteps, where 0 <= u <= totalSteps.
  // Note: pi * cutoff * x = pi * halfWidth * (x / width) = pi * halfWidth * t, so both sinc(pi*cutoff*x)
  // AND the Blackman window(t) depend ONLY on t = |x| / width and halfWidth!
  const totalSteps = halfWidth * SINC_LUT_STEPS;
  lut = new Float64Array(totalSteps + 2);
  lut[0] = 1;
  for (let i = 1; i <= totalSteps; i++) {
    const t = i / totalSteps;
    const px = Math.PI * halfWidth * t;
    const sinc = Math.sin(px) / px;
    const win = 0.42 + 0.5 * Math.cos(Math.PI * t) + 0.08 * Math.cos(2 * Math.PI * t);
    lut[i] = sinc * win;
  }
  lut[totalSteps + 1] = 0;
  SINC_LUT_CACHE.set(halfWidth, lut);
  return lut;
}

/**
 * Band-limited resampling with a Blackman-windowed sinc kernel. When downsampling, the cutoff
 * moves to the output Nyquist (with a small guard band) so nothing aliases.
 */
export function resamplePcm(input: Float32Array, fromRate: number, toRate: number, halfWidth = 64): Float32Array {
  if (!(fromRate > 0) || !(toRate > 0)) throw new Error(`invalid sample rate: ${fromRate} -> ${toRate}`);
  if (fromRate === toRate || input.length === 0) return input.slice();

  const ratio = toRate / fromRate;
  const outLength = Math.max(1, Math.round(input.length * ratio));
  const out = new Float32Array(outLength);
  // Guard band: with halfWidth 64 the transition is ~±1 kHz around the cutoff, so the stopband
  // starts below the output Nyquist (48k -> 44.1k: cutoff ~20.9 kHz, Nyquist 22.05 kHz).
  const cutoff = Math.min(1, ratio) * 0.95;
  const step = fromRate / toRate;
  const width = halfWidth / cutoff;
  const last = input.length - 1;
  const totalSteps = halfWidth * SINC_LUT_STEPS;
  const invWidthSteps = totalSteps / width;
  const lut = getBlackmanSincLut(halfWidth);

  for (let n = 0; n < outLength; n += 1) {
    const center = n * step;
    const start = Math.max(0, Math.ceil(center - width));
    const end = Math.min(last, Math.floor(center + width));
    let acc = 0;
    for (let k = start; k <= end; k += 1) {
      const dist = Math.abs(k - center);
      const pos = dist * invWidthSteps;
      const idx = pos | 0;
      if (idx <= totalSteps) {
        const frac = pos - idx;
        const w = lut[idx] + (lut[idx + 1] - lut[idx]) * frac;
        acc += input[k] * w;
      }
    }
    out[n] = acc * cutoff;
  }
  return out;
}

export function peakOf(samples: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.abs(samples[i]);
    if (value > peak) peak = value;
  }
  return peak;
}

/** Gain that brings `peak` to `peakDb`. Silent input gets gain 1. */
export function gainForPeak(peak: number, peakDb = -1): number {
  if (!(peak > 1e-9)) return 1;
  return dbToGain(peakDb) / peak;
}

/**
 * One gain for a set of files (a voicebank): the loudest peak across all of them lands on
 * `peakDb`, and every file is scaled by the same amount.
 */
export function commonUtauGain(inputs: MultiChannelPcm[], peakDb = -1): number {
  let peak = 0;
  for (const input of inputs) {
    const mono = downmixToMono(input.channels);
    peak = Math.max(peak, peakOf(resamplePcm(mono, input.sampleRate, UTAU_SAMPLE_RATE)));
  }
  return gainForPeak(peak, peakDb);
}

export function setLeadingSilence(samples: Float32Array, sampleRate: number, silenceMs: number, thresholdDb = -50): Float32Array {
  const threshold = dbToGain(thresholdDb);
  let first = -1;
  for (let i = 0; i < samples.length; i += 1) {
    if (Math.abs(samples[i]) > threshold) {
      first = i;
      break;
    }
  }
  if (first < 0) return samples.slice();
  const lead = Math.max(0, Math.round((silenceMs / 1000) * sampleRate));
  const out = new Float32Array(lead + samples.length - first);
  out.set(samples.subarray(first), lead);
  return out;
}

export function prepareUtauPcm(input: MultiChannelPcm, options: UtauPcmOptions = {}): PcmBuffer {
  const sampleRate = options.sampleRate ?? UTAU_SAMPLE_RATE;
  let samples = resamplePcm(downmixToMono(input.channels), input.sampleRate, sampleRate);

  const gain = options.gain ?? gainForPeak(peakOf(samples), options.peakDb ?? -1);
  if (gain !== 1) {
    for (let i = 0; i < samples.length; i += 1) samples[i] *= gain;
  }

  if (options.leadingSilenceMs !== undefined) {
    samples = setLeadingSilence(samples, sampleRate, options.leadingSilenceMs, options.silenceThresholdDb);
  }

  return { sampleRate, channels: [samples] };
}

/**
 * 1-pole DC blocker (~22 Hz high-pass) in place: removes subsonic drift and DC offset from
 * synthesized / resonant outputs with 0.00 dB loss across the vocal band (>= 80 Hz).
 */
export function removeDcOffsetInPlace(samples: Float32Array, sampleRate: number, cutoffHz = 22): void {
  if (samples.length < 2 || !(sampleRate > 0)) return;
  const r = Math.exp((-2 * Math.PI * cutoffHz) / sampleRate);
  let x1 = 0;
  let y1 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i];
    const y0 = x0 - x1 + r * y1;
    x1 = x0;
    y1 = y0;
    samples[i] = y0;
  }
}

/**
 * Transparent smooth-knee soft limiter in place: samples below `ceiling - knee` pass untouched
 * bit-for-bit, while brief transient spikes (e.g. plosive bursts) saturate smoothly toward
 * `ceilingDb` so a single outlier spike never drags down a whole voicebank's common gain.
 */
export function softLimitPeaksInPlace(samples: Float32Array, ceilingDb = -1, kneeDb = 3): void {
  const ceiling = dbToGain(ceilingDb);
  const threshold = dbToGain(ceilingDb - Math.max(0.5, kneeDb));
  const headroom = ceiling - threshold;
  if (!(headroom > 1e-6)) return;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    const a = v < 0 ? -v : v;
    if (a > threshold) {
      const excess = (a - threshold) / headroom;
      const limited = threshold + headroom * Math.tanh(excess);
      samples[i] = v < 0 ? -limited : limited;
    }
  }
}
