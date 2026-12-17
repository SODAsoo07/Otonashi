import { fft, powerSpectrum } from '../fft.js';
import { createPrng } from '../oscillator.js';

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

/**
 * Local normalized YIN (CMNDF) pitch track restricted strictly to `[targetHz / 1.35, targetHz * 1.35]`
 * with parabolic sub-sample interpolation. Restricting lags around `targetHz` prevents 2nd/3rd
 * harmonic jumps on formant-heavy vowels, and sub-sample interpolation prevents integer-lag jitter
 * from falsely triggering `flattenPitch` or injecting FM trembling into steady vowels.
 */
function trackNear(x: Float32Array, sampleRate: number, targetHz: number): { track: Float64Array; step: number; centre: number } | null {
  if (!(targetHz >= 50 && targetHz <= 1200)) return null;
  const step = 441; // 10 ms at 44.1 kHz
  const minHz = Math.max(45, targetHz / 1.35);
  const maxHz = Math.min(1350, targetHz * 1.35);
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.ceil(sampleRate / minHz);
  // At least 2.5 periods of targetHz (clamped 22..42 ms): resolves 5-7 Hz vibrato without sub-period bias.
  const win = Math.min(Math.round(sampleRate * 0.042), Math.max(Math.round(sampleRate * 0.022), Math.round((sampleRate / targetHz) * 2.5)));
  const frameLen = win + maxLag + 2;
  if (x.length < frameLen + step * 3) return null;

  // Gentle 1-pole low-pass at 2.6 * targetHz reduces high-frequency noise / inharmonic partial bias.
  const lpCutoff = Math.min(sampleRate * 0.38, Math.max(450, targetHz * 2.6));
  const alpha = 1 - Math.exp((-2 * Math.PI * lpCutoff) / sampleRate);
  const lp = new Float32Array(x.length);
  let lpState = 0;
  for (let i = 0; i < x.length; i++) {
    lpState += alpha * (x[i] - lpState);
    lp[i] = lpState;
  }

  const diff = new Float64Array(maxLag + 2);
  const raw: number[] = [];
  for (let start = 0; start + frameLen <= x.length; start += step) {
    let e1 = 0;
    for (let j = 0; j < win; j++) {
      const v = lp[start + j];
      e1 += v * v;
    }
    if (e1 / win < 1e-7) {
      raw.push(0);
      continue;
    }

    // Normalized difference d_norm(tau) = sum((a - b)^2) / (E(a) + E(b)), restricted to [minLag, maxLag].
    let bestTau = -1;
    let bestNorm = 0.28; // clarity threshold: rejects unpitched/noisy frames cleanly
    let e2 = 0;
    for (let j = 0; j < win; j++) {
      const v = lp[start + minLag + j];
      e2 += v * v;
    }
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (tau > minLag) {
        const prevV = lp[start + tau - 1];
        const nextV = lp[start + tau - 1 + win];
        e2 += nextV * nextV - prevV * prevV;
      }
      let d = 0;
      for (let j = 0; j < win; j++) {
        const delta = lp[start + j] - lp[start + tau + j];
        d += delta * delta;
      }
      const norm = (e1 + e2) > 1e-12 ? d / (e1 + e2) : 1;
      diff[tau] = norm;
      if (norm < bestNorm) {
        bestNorm = norm;
        bestTau = tau;
      }
    }

    if (bestTau > minLag && bestTau < maxLag) {
      const s0 = diff[bestTau - 1];
      const s1 = diff[bestTau];
      const s2 = diff[bestTau + 1];
      const denom = 2 * (2 * s1 - s2 - s0);
      const delta = Math.abs(denom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (s2 - s0) / denom)) : 0;
      raw.push(sampleRate / (bestTau + delta));
    } else if (bestTau >= minLag) {
      raw.push(sampleRate / bestTau);
    } else {
      raw.push(0);
    }
  }

  if (raw.length < 4 || raw.filter(f => f > 0).length < raw.length * 0.55) return null;
  // Fill gaps, then a 3-point median against stray frames (short enough to follow a 5-7 Hz vibrato).
  const filled = raw.slice();
  let last = filled.find(f => f > 0)!;
  for (let i = 0; i < filled.length; i++) { if (filled[i] > 0) last = filled[i]; else filled[i] = last; }
  const smooth = new Float64Array(filled.length);
  for (let i = 0; i < filled.length; i++) {
    const w = filled.slice(Math.max(0, i - 1), i + 2).sort((a, b) => a - b);
    smooth[i] = w[Math.floor(w.length / 2)];
  }
  return { track: smooth, step, centre: Math.round(win / 2) };
}

const spreadCents = (track: Float64Array, targetHz: number) => {
  const c = Array.from(track, f => 1200 * Math.log2(f / targetHz)).sort((a, b) => a - b);
  return c[Math.floor(c.length * 0.9)] - c[Math.floor(c.length * 0.1)];
};

/**
 * Holds an already-pitched source on `targetHz`: where its pitch still moves (vibrato, a glide,
 * a sagging ring), it is read faster or slower by target / f0(t), with cubic interpolation, so
 * the pitch evens out without cutting the sound into blocks. Rejects any edit that fails to
 * genuinely reduce pitch spread so a steady vowel can never be degraded into a trembling one.
 */
export function flattenPitch(x: Float32Array, sampleRate: number, targetHz: number): FlattenResult {
  const tracked = trackNear(x, sampleRate, targetHz);
  if (!tracked) return { samples: x, spreadBefore: null, spreadAfter: null, applied: false };
  const { track, step, centre } = tracked;
  const before = spreadCents(track, targetHz);
  if (before < FLATTEN_MIN_SPREAD_CENTS) return { samples: x, spreadBefore: before, spreadAfter: before, applied: false };

  const rateAt = (pos: number) => {
    const fi = (pos - centre) / step;
    const i = Math.max(0, Math.min(track.length - 1, Math.floor(fi)));
    const j = Math.min(track.length - 1, i + 1);
    const f = track[i] + (track[j] - track[i]) * Math.max(0, Math.min(1, fi - i));
    return Math.max(0.78, Math.min(1.28, targetHz / f));
  };
  const at = (i: number) => x[Math.max(0, Math.min(x.length - 1, i))];
  const out = new Float32Array(x.length);
  let pos = 0;
  let filledLen = out.length;
  for (let i = 0; i < out.length; i++) {
    if (pos >= x.length - 2) {
      filledLen = i;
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
  // If the read cursor reached the end early, extend smoothly by repeating whole pitch periods
  // (zero splice click) instead of hard-copying an arbitrary tail block.
  if (filledLen < out.length && filledLen > 0) {
    const period = Math.max(16, Math.round(sampleRate / targetHz));
    const rep = Math.min(period, filledLen);
    for (let i = filledLen; i < out.length; i++) {
      out[i] = out[i - rep];
    }
  }
  const afterTracked = trackNear(out, sampleRate, targetHz);
  const afterSpread = afterTracked ? spreadCents(afterTracked.track, targetHz) : null;
  // Strict safety guard: never accept a flattened output unless pitch spread genuinely improved.
  if (afterSpread === null || afterSpread >= before * 0.85) {
    return { samples: x, spreadBefore: before, spreadAfter: before, applied: false };
  }
  return { samples: out, spreadBefore: before, spreadAfter: afterSpread, applied: true };
}
