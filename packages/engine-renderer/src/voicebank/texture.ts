import { fft, powerSpectrum } from '../fft.js';
import { createPrng } from '../oscillator.js';
import { detectPitchCurve } from '../pitch.js';

/**
 * Found-sound texture carried into the parts the renderer synthesizes (M2 follow-up):
 * - consonant noise coloured like the material, so か / さ / は belong to the same object;
 * - flattening a material's own pitch wobble, so a vowel looped from it holds one note.
 */

/** How strongly consonant noise takes on the material's spectral shape (0 = white, 1 = the material's own). */
export const NOISE_TINT = 0.5;

const smoothBandsDb = (power: Float64Array, binHz: number, nyquist: number) => {
  // 1/3-octave bands from 100 Hz to 16 kHz (or Nyquist).
  const centres: number[] = [];
  for (let f = 100; f <= Math.min(16000, nyquist * 0.95); f *= Math.pow(2, 1 / 3)) centres.push(f);
  const levels = centres.map(c => {
    const lo = c / Math.pow(2, 1 / 6);
    const hi = c * Math.pow(2, 1 / 6);
    let s = 0;
    let n = 0;
    for (let k = Math.max(1, Math.floor(lo / binHz)); k <= Math.ceil(hi / binHz) && k < power.length; k++) { s += power[k]; n++; }
    return 10 * Math.log10(Math.max(s / Math.max(1, n), 1e-20));
  });
  return { centres, levels };
};

/**
 * Noise with a random phase and the material's smoothed (1/3-octave) spectral shape, applied
 * at NOISE_TINT: band levels relative to their mean over 300 Hz-8 kHz, clamped to -24..+12 dB,
 * then scaled. Consonant resonators still shape it; this only tilts its colour toward the
 * material. Deterministic for a given seed; `length` is rounded up to a power of two.
 */
export function materialTintedNoise(material: Float32Array, sampleRate: number, length = 65536, seed = 1): Float32Array {
  let n = 1;
  while (n < length) n <<= 1;
  const p = powerSpectrum(material, 4096);
  const { centres, levels } = smoothBandsDb(p, sampleRate / 4096, sampleRate / 2);
  const mid = levels.filter((_, i) => centres[i] >= 300 && centres[i] <= 8000);
  const mean = mid.reduce((a, b) => a + b, 0) / Math.max(1, mid.length);
  const tint = levels.map(l => NOISE_TINT * Math.max(-24, Math.min(12, l - mean)));
  const tintAt = (hz: number) => {
    if (hz <= centres[0]) return tint[0];
    if (hz >= centres[centres.length - 1]) return tint[tint.length - 1];
    const x = Math.log2(hz / centres[0]) * 3;
    const i = Math.floor(x);
    return tint[i] + (tint[Math.min(tint.length - 1, i + 1)] - tint[i]) * (x - i);
  };

  const prng = createPrng(seed);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let k = 1; k < n / 2; k++) {
    const mag = Math.pow(10, tintAt((k * sampleRate) / n) / 20);
    const phase = 2 * Math.PI * prng.nextFloat();
    re[k] = mag * Math.cos(phase);
    im[k] = mag * Math.sin(phase);
    re[n - k] = re[k];
    im[n - k] = -im[k];
  }
  // Inverse FFT: conj -> forward -> conj, / n.
  for (let k = 0; k < n; k++) im[k] = -im[k];
  fft(re, im);
  const out = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) { out[i] = re[i] / n; sum += out[i] * out[i]; }
  const g = 1 / Math.sqrt(sum / n || 1);
  for (let i = 0; i < n; i++) out[i] *= g;
  return out;
}

/** `noise` started at a seed-dependent offset, so consonants sharing one buffer don't share their noise. */
export function rotatedNoise(noise: Float32Array, seed: number): Float32Array {
  const at = Math.abs(seed) % noise.length;
  const out = new Float32Array(noise.length);
  out.set(noise.subarray(at));
  out.set(noise.subarray(0, at), noise.length - at);
  return out;
}

/** Pitch movement (cents, 10th-90th percentile) below which a source is left alone. */
export const FLATTEN_MIN_SPREAD_CENTS = 25;

export interface FlattenResult {
  samples: Float32Array;
  /** Spread before / after, cents (null when too little of it was pitched to measure). */
  spreadBefore: number | null;
  spreadAfter: number | null;
  applied: boolean;
}

/** Pitch track near `targetHz` (octave errors folded back), smoothed; null when mostly unpitched. */
function trackNear(x: Float32Array, sampleRate: number, targetHz: number): Float64Array | null {
  const step = 512;
  const curve = detectPitchCurve(x, sampleRate, 20, step, false);
  const raw = curve.map(p => {
    if (p.f0 <= 0) return 0;
    let f = p.f0;
    while (f > targetHz * Math.SQRT2) f /= 2;
    while (f < targetHz / Math.SQRT2) f *= 2;
    return Math.abs(1200 * Math.log2(f / targetHz)) <= 600 ? f : 0;
  });
  if (raw.length < 4 || raw.filter(f => f > 0).length < raw.length * 0.5) return null;
  // Fill gaps, then a 3-point median against stray frames (short enough to follow a 5-7 Hz vibrato).
  const filled = raw.slice();
  let last = filled.find(f => f > 0)!;
  for (let i = 0; i < filled.length; i++) { if (filled[i] > 0) last = filled[i]; else filled[i] = last; }
  const smooth = new Float64Array(filled.length);
  for (let i = 0; i < filled.length; i++) {
    const w = filled.slice(Math.max(0, i - 1), i + 2).sort((a, b) => a - b);
    smooth[i] = w[Math.floor(w.length / 2)];
  }
  return smooth;
}

const spreadCents = (track: Float64Array, targetHz: number) => {
  const c = Array.from(track, f => 1200 * Math.log2(f / targetHz)).sort((a, b) => a - b);
  return c[Math.floor(c.length * 0.9)] - c[Math.floor(c.length * 0.1)];
};

/**
 * Holds an already-pitched source on `targetHz`: where its pitch still moves (vibrato, a glide,
 * a sagging ring), it is read faster or slower by target / f0(t), with cubic interpolation, so
 * the pitch evens out without cutting the sound into blocks. Length changes only by the average
 * of that rate (a few percent at most) and is padded / trimmed back.
 */
export function flattenPitch(x: Float32Array, sampleRate: number, targetHz: number): FlattenResult {
  const track = trackNear(x, sampleRate, targetHz);
  if (!track) return { samples: x, spreadBefore: null, spreadAfter: null, applied: false };
  const before = spreadCents(track, targetHz);
  if (before < FLATTEN_MIN_SPREAD_CENTS) return { samples: x, spreadBefore: before, spreadAfter: before, applied: false };

  const step = 512;
  // Track frames start at k * step and describe the 20 ms window after it, so a frame's pitch
  // belongs to its centre; reading it at the start would correct a vibrato 10 ms late.
  const centre = Math.round(sampleRate * 0.01);
  const rateAt = (pos: number) => {
    const fi = (pos - centre) / step;
    const i = Math.max(0, Math.min(track.length - 1, Math.floor(fi)));
    const j = Math.min(track.length - 1, i + 1);
    const f = track[i] + (track[j] - track[i]) * Math.max(0, Math.min(1, fi - i));
    return targetHz / f;
  };
  const at = (i: number) => x[Math.max(0, Math.min(x.length - 1, i))];
  const out = new Float32Array(x.length);
  let pos = 0;
  for (let i = 0; i < out.length; i++) {
    if (pos >= x.length - 1) {
      // The material ran out a little early (it was read faster on average): hold its end.
      out.set(out.subarray(Math.max(0, i - (out.length - i)), i).slice(0, out.length - i), i);
      break;
    }
    const k = Math.floor(pos);
    const t = pos - k;
    const p0 = at(k - 1);
    const p1 = at(k);
    const p2 = at(k + 1);
    const p3 = at(k + 2);
    out[i] = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
    pos += rateAt(pos);
  }
  const afterTrack = trackNear(out, sampleRate, targetHz);
  return { samples: out, spreadBefore: before, spreadAfter: afterTrack ? spreadCents(afterTrack, targetHz) : null, applied: true };
}
