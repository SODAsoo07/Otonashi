import { Resonator, glottalSource } from '../consonant/render.js';
import type { VowelFormants } from '../consonant/types.js';
import { BiquadFilter, createBiquadCoefficients } from '../biquad.js';
import { powerSpectrum } from '../fft.js';
import { cepstralLogEnvelope, pitchShiftFormantPreservingPcm, pitchShiftLengthPreservingPcm, wsolaStretch } from '../pitchShift.js';
import { psolaPitchShift } from '../psola.js';
import type { SourceAnalysis } from './analysis.js';
import { aWeightedOffsetDb } from './loudness.js';
import { flattenPitch, type FlattenResult } from './texture.js';

/**
 * The vowel material prepared once per voicebank: the source's steady stretch, pitched to the
 * target, ready to be looped to any length. Shared by every entry (pitch shifting is the costly part).
 */
export interface PreparedVowelSource {
  sampleRate: number;
  /** Pitched steady stretch, used as a loop. */
  loop: Float32Array;
  /** Pitched attack (onset to steady stretch), used for vowels sung without a consonant. */
  attack: Float32Array;
  /** Everything after the attack (steady stretch and decay), pitched and evened out: what "stretch" mode stretches. */
  tail: Float32Array;
  /** Pitch the loop sits at: the target (unpitched sources are left as they are and labelled with it). */
  f0: number;
  /** What pitch flattening did to the steady part (see flattenPitch); undefined when not tried. */
  pitchFlatten?: FlattenResult;
}

export function prepareVowelSource(samples: Float32Array, analysis: SourceAnalysis, targetHz: number, options: { flattenPitch?: boolean } = {}): PreparedVowelSource {
  const sr = analysis.sampleRate;
  const ratio = analysis.f0 ? Math.max(0.25, Math.min(4, targetHz / analysis.f0)) : 1;
  const steadySlice = samples.subarray(analysis.stableStart, analysis.stableEnd);
  // TD-PSOLA is ideal for harmonically rich voices/instruments (preserves formants and HF harmonics
  // without resampling coloration), whereas sparse/inharmonic objects (e.g. a ringing cup or sine)
  // keep cleaner partial purity under WSOLA + band-limited resampling without PSOLA sidebands.
  const usePsola = Boolean(
    analysis.f0
    && Math.abs(ratio - 1) >= 0.01
    && ratio >= 0.5
    && ratio <= 2.2
    && analyzeVowelTimbre(steadySlice, sr, analysis.f0).richness >= 0.35,
  );
  const shift = (x: Float32Array) => {
    if (Math.abs(ratio - 1) < 0.01) return x.slice();
    if (usePsola && analysis.f0) {
      const psola = psolaPitchShift(x, sr, analysis.f0, targetHz);
      if (psola) return psola;
    }
    // Preserve formants/spectral envelope on large pitch shifts (> ~5 semitones, e.g. A4->C4 or C5->C4)
    // so vowels never turn artificially dark/low-timbre or chipmunk-like when pitch-matched to targetHz.
    if (ratio < 0.75 || ratio > 1.35) {
      return pitchShiftFormantPreservingPcm(x, sr, ratio, analysis.f0);
    }
    return pitchShiftLengthPreservingPcm(x, sr, ratio);
  };
  // The steady part and everything after the attack; their remaining pitch wobble is evened out
  // when asked (the attack keeps its own pitch movement). For short extracted vowels where
  // `analyzeSource` shaved ~40 ms into the attack, reclaim the onset margin so the loop stays long.
  const minLoopSamples = Math.round(sr * 0.08);
  let loopStart = analysis.stableStart;
  let loopEnd = analysis.stableEnd;
  if (loopEnd - loopStart < minLoopSamples && analysis.end - analysis.start > loopEnd - loopStart) {
    const margin = Math.min(Math.round(sr * 0.01), Math.floor((analysis.end - analysis.start) * 0.1));
    loopStart = Math.min(analysis.stableStart, analysis.start + margin);
    loopEnd = Math.max(analysis.stableEnd, analysis.end);
  }
  let loop = shift(samples.subarray(loopStart, loopEnd));
  let tail = shift(samples.subarray(loopStart, analysis.end));
  let pitchFlatten: FlattenResult | undefined;
  if (options.flattenPitch && analysis.f0) {
    pitchFlatten = flattenPitch(tail, sr, targetHz);
    if (pitchFlatten.applied) {
      tail = pitchFlatten.samples;
      loop = flattenPitch(loop, sr, targetHz).samples;
    }
  }
  return {
    sampleRate: sr,
    loop: trimToSeamlessLoop(flattenEnvelope(loop, sr), sr, targetHz, usePsola),
    attack: shift(samples.subarray(analysis.start, analysis.stableStart)),
    tail: flattenEnvelope(tail, sr),
    f0: targetHz,
    pitchFlatten,
  };
}

/**
 * Evens out a decaying or swelling loop (a ringing cup fades ~6 dB a second): divides by its
 * 50 ms RMS envelope (boost capped at +12 dB), so a looped vowel holds a steady level.
 */
export function flattenEnvelope(x: Float32Array, sampleRate: number): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate * 0.05));
  if (x.length < hop * 2) return x;
  const frames: number[] = [];
  for (let i = 0; i < x.length; i += hop) {
    let s = 0;
    const end = Math.min(x.length, i + hop);
    for (let j = i; j < end; j++) s += x[j] * x[j];
    frames.push(Math.sqrt(s / Math.max(1, end - i)));
  }
  const ref = Math.max(...frames);
  if (ref <= 1e-9) return x;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    // Envelope sampled at frame centres, linearly interpolated.
    const pos = Math.max(0, Math.min(frames.length - 1, i / hop - 0.5));
    const k = Math.floor(pos);
    const env = frames[k] + (frames[Math.min(frames.length - 1, k + 1)] - frames[k]) * (pos - k);
    out[i] = x[i] * Math.min(4, ref / Math.max(env, ref / 4));
  }
  return out;
}

/**
 * Trims `loop` by at most 16 ms so that `period = loop.length - fade` aligns in phase with
 * `loop[0 .. fade)`, eliminating out-of-phase crossfade cancellation ("buzzing / gurgling") while
 * keeping `extendLoop`'s period equal to `loop.length - fade`.
 */
export function trimToSeamlessLoop(loop: Float32Array, sampleRate: number, f0Hz = 220, force = false): Float32Array {
  // Very long steady loops (>= 950 ms) rarely wrap on standard UTAU notes unless forced (e.g. post-pitch-shift loops).
  if (!force && loop.length >= Math.round(sampleRate * 0.95)) return loop;
  const maxFade = Math.round(sampleRate * 0.03);
  const fadeOf = (len: number) => Math.min(maxFade, Math.floor(len / 3));
  const initFade = fadeOf(loop.length);
  if (initFade < 4) return loop;
  // Search candidate output lengths `len` directly using `extendLoop`'s exact `fade = fadeOf(len)`
  // and `period = len - fade` so loops shorter than 90 ms never drift out of phase when trimmed.
  const oneAndHalfPeriods = Math.round((sampleRate / Math.max(80, f0Hz)) * 1.5);
  const maxLen = loop.length;
  const narrowSpan = Math.min(Math.max(Math.round(sampleRate * 0.004), Math.min(Math.round(sampleRate * 0.016), oneAndHalfPeriods)), Math.floor((maxLen - initFade) * 0.2));
  const wideSpan = Math.min(Math.round(sampleRate * 0.02), Math.floor((maxLen - initFade) * 0.45));
  const scoreAtLen = (len: number, step: number): number => {
    const f = fadeOf(len);
    const p = len - f;
    if (f < 2 || p <= f) return -Infinity;
    let dot = 0;
    let eStart = 0;
    let eEnd = 0;
    for (let i = 0; i < f; i += step) {
      const a = loop[i];
      const b = loop[p + i];
      dot += a * b;
      eStart += a * a;
      eEnd += b * b;
    }
    return dot / Math.sqrt(eStart * eEnd + 1e-12);
  };
  const minLenNarrow = Math.max(8, maxLen - narrowSpan);
  const minLenWide = Math.max(8, maxLen - wideSpan);
  if (minLenNarrow >= maxLen) return loop;

  let bestLen = maxLen;
  let bestScore = -Infinity;
  const searchRange = (minL: number) => {
    for (let len = minL; len <= maxLen; len += 2) {
      const score = scoreAtLen(len, 2);
      if (score > bestScore) {
        bestScore = score;
        bestLen = len;
      }
    }
  };
  searchRange(minLenNarrow);
  if (bestScore < 0.45 && minLenWide < minLenNarrow) {
    searchRange(minLenWide);
  }
  const fLo = Math.max(minLenWide, bestLen - 3);
  const fHi = Math.min(maxLen, bestLen + 3);
  bestScore = -Infinity;
  for (let len = fLo; len <= fHi; len++) {
    const score = scoreAtLen(len, 1);
    if (score > bestScore) {
      bestScore = score;
      bestLen = len;
    }
  }
  return bestLen < loop.length ? loop.slice(0, bestLen) : loop;
}

/**
 * Loops `loop` to `length` samples with correlation-compensated crossfades, starting at `offset` into the loop.
 * Uses exact `1 / sqrt(a^2 + b^2 + 2*a*b*rho)` normalization so both in-phase pitched voices (`rho -> 1`)
 * and noisy textures (`rho -> 0`) crossfade with 0.0 dB loudness swell/dip ("끄르륵" loop thump).
 */
export function extendLoop(loop: Float32Array, length: number, sampleRate: number, offset = 0): Float32Array {
  const out = new Float32Array(length);
  if (loop.length === 0) return out;
  const fade = Math.min(Math.round(sampleRate * 0.03), Math.floor(loop.length / 3));
  if (fade < 2 || loop.length >= length + offset) {
    for (let i = 0; i < length; i++) out[i] = loop[(offset + i) % loop.length];
    return out;
  }
  // Each pass plays loop[0 .. L-fade) and crossfades its last `fade` samples into the next pass's start.
  const period = loop.length - fade;
  let dot = 0;
  let e1 = 0;
  let e2 = 0;
  for (let i = 0; i < fade; i++) {
    const x = loop[period + i];
    const y = loop[i];
    dot += x * y;
    e1 += x * x;
    e2 += y * y;
  }
  const rho = e1 > 1e-12 && e2 > 1e-12 ? Math.max(0, Math.min(1, dot / Math.sqrt(e1 * e2))) : 0;

  for (let i = 0; i < length; i++) {
    const pos = (offset + i) % period;
    if (pos < fade && offset + i >= period) {
      const w = pos / fade;
      const a = Math.cos((w * Math.PI) / 2);
      const b = Math.sin((w * Math.PI) / 2);
      const norm = Math.sqrt(a * a + b * b + 2 * a * b * rho);
      out[i] = (loop[period + pos] * a + loop[pos] * b) / norm;
    } else {
      out[i] = loop[pos];
    }
  }
  return out;
}

/** Share of the source loop that always stays in the formant path's excitation (texture at strength 5). */
export const MATERIAL_SHARE = 0.45;
/** Minimum formant amount right next to a consonant, so CV / VC transitions are heard at strength 0. */
export const TRANSITION_WET = 0.85;
/**
 * Least share of the pulses in the formant path at vowel strength 5, as a fraction of what
 * material strength 0 gives; it scales with the vowel strength (none at 0). A sparse material
 * (a cup's few partials) has nothing near most formants, so material strength 5 alone left the
 * vowels alike (closest pair 2.0); 0.3 brings them to 9.1 of 11.1 while the material's own
 * partials stay as loud as the added harmonics.
 */
export const HARMONIC_FLOOR = 0.3;
/**
 * Minimum adaptive multiplier on synthetic glottal pulse injection when the original source
 * already carries rich pitched harmonics (e.g. human voice, UTAU banks, instruments).
 * Set to 0 so real pitched voices never get a second fixed-pitch synthetic pulse oscillator
 * layered on top of their own micro-vibrato or portamento.
 */
export const ADAPTIVE_PULSE_MIN = 0;
/** Richness threshold above which vowels use phase-coherent single-path formant EQ (zero dry+wet chorus). */
export const SINGLE_PATH_RICHNESS = 0.55;
/** Share of the original source's high-frequency air/texture (> ~3.5 kHz) restored above the Klatt cascade. */
export const AIR_BYPASS_GAIN = 0.88;
/**
 * Subtle steady-body dry floor on transitional sources at maximum clarity (level 5).
 */
export const STEADY_VALLEY_DRY_FLOOR = 0.04;

/** Dominant local formant peak detected in the source loop relative to its own macro spectral tilt. */
export interface SourceFormantPeak {
  hz: number;
  excessDb: number;
}

/** Cached spectral profile of a vowel loop used to adapt Klatt processing to the source's natural timbre. */
export interface VowelTimbreProfile {
  /**
   * 0..1 harmonic richness in the F1-F3 formant range (250-3500 Hz).
   * 0 = sparse partials (cup, sine) or unpitched broadband noise; 1 = harmonically rich pitched voice/instrument.
   */
  richness: number;
  /** Macro spectral tilt in dB: 10*log10(power(1100..3500 Hz) / power(150..850 Hz)), clamped to [-30, 12]. */
  tiltDb: number;
  /** Up to 2 dominant local formant bumps in 250-2900 Hz above the source's own tilt line. */
  sourcePeaks: SourceFormantPeak[];
  /** A-weighted perceptual loudness offset of the source loop (dB relative to unweighted RMS). */
  aWeightedDb: number;
}

const timbreCache = new WeakMap<Float32Array, VowelTimbreProfile>();

/**
 * Analyses a prepared vowel loop's formant-band harmonic richness and macro spectral tilt.
 * Cached per `loop` buffer so repeated voicebank entries incur zero overhead.
 */
export function analyzeVowelTimbre(loop: Float32Array, sampleRate: number, f0: number): VowelTimbreProfile {
  const hit = timbreCache.get(loop);
  if (hit) return hit;
  const fallback: VowelTimbreProfile = { richness: 0, tiltDb: -10, sourcePeaks: [], aWeightedDb: -6 };
  if (loop.length < 32 || sampleRate <= 0) return fallback;

  const fftSize = 2048;
  const ps = powerSpectrum(loop, fftSize);
  const binHz = sampleRate / fftSize;
  const bandPower = (loHz: number, hiHz: number): number => {
    const lo = Math.max(1, Math.floor(loHz / binHz));
    const hi = Math.min(ps.length - 1, Math.ceil(hiHz / binHz));
    let sum = 0;
    for (let k = lo; k <= hi; k++) sum += ps[k];
    return sum;
  };

  const totalPower = bandPower(80, 4000);
  if (totalPower <= 1e-18) {
    timbreCache.set(loop, fallback);
    return fallback;
  }

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const bandSpecs: ReadonlyArray<[number, number, number, number]> = [
    [250, 850, -36, -18],   // F1
    [850, 1600, -38, -20],  // low F2
    [1600, 2500, -42, -24], // high F2
    [2500, 3500, -46, -28], // F3
  ];
  let minScore = 1;
  let sumScore = 0;
  for (const [lo, hi, sparseDb, richDb] of bandSpecs) {
    const p = bandPower(lo, hi);
    const relDb = 10 * Math.log10((p + 1e-24) / totalPower);
    const s = clamp01((relDb - sparseDb) / (richDb - sparseDb));
    if (s < minScore) minScore = s;
    sumScore += s;
  }
  const bandCoverage = Math.sqrt(minScore * (sumScore / bandSpecs.length));

  // Pitch harmonicity & upper harmonic-series presence: distinguishes real pitched voices/UTAU banks
  // (including dark vowels like u/o that have a natural 1.6-3.5 kHz formant valley yet still carry
  // continuous integer harmonics at k*f0) from sparse inanimate partials (cup/bell) and unpitched noise.
  const safeF0 = Math.max(65, Math.min(1000, f0 || 220));
  const maxHarm = Math.min(12, Math.floor(3500 / safeF0));
  let harmPower = 0;
  let valleyPower = 0;
  let upperChecked = 0;
  let upperPresent = 0;
  for (let h = 1; h <= maxHarm; h++) {
    const hz = h * safeF0;
    const hBin = Math.round(hz / binHz);
    let pk = 0;
    if (hBin >= 1 && hBin < ps.length) {
      pk = ps[hBin];
      if (hBin > 1 && ps[hBin - 1] > pk) pk = ps[hBin - 1];
      if (hBin + 1 < ps.length && ps[hBin + 1] > pk) pk = ps[hBin + 1];
      harmPower += pk;
    }
    const vBin = Math.round(((h + 0.5) * safeF0) / binHz);
    let val = 0;
    if (vBin >= 1 && vBin < ps.length) {
      val = ps[vBin];
      if (vBin > 1 && ps[vBin - 1] < val) val = ps[vBin - 1];
      if (vBin + 1 < ps.length && ps[vBin + 1] < val) val = ps[vBin + 1];
      valleyPower += val;
    }
    // Check continuous integer harmonic presence across F2/F3 (1400-3400 Hz) so dark human vowels
    // (u, o, soft anime voices) are recognized as real voices instead of sparse metal cups.
    if (h >= 2 && hz >= 1400 && hz <= 3400) {
      upperChecked += 1;
      const harmRelDb = 10 * Math.log10((pk + 1e-24) / totalPower);
      const localPeakDb = 10 * Math.log10((pk + 1e-24) / (val + 1e-24));
      if (harmRelDb > -56 && localPeakDb > 6) upperPresent += 1;
    }
  }
  const harmRatioDb = 10 * Math.log10((harmPower + 1e-24) / (valleyPower + 1e-24));
  const harmonicity = clamp01((harmRatioDb - 4) / 8);
  const upperHarmCoverage = upperChecked > 0 ? clamp01((upperPresent / upperChecked - 0.25) / 0.45) : 0;
  const effectiveCoverage = Math.max(bandCoverage, upperHarmCoverage * 0.95);

  const lowPower = bandPower(150, 850);
  const hiMidPower = bandPower(1100, 3500);
  const tiltDb = Math.max(-30, Math.min(12, 10 * Math.log10((hiMidPower + 1e-24) / (lowPower + 1e-24))));

  // Detect up to 2 dominant local formant bumps in 250..2900 Hz relative to the source's own
  // log-frequency spectral tilt line, so single-path EQ can gently de-color an original vowel
  // (e.g. /a/ -> /i/) without erasing the voice's natural macro brightness or HF air.
  const sourcePeaks: SourceFormantPeak[] = [];
  const richness = effectiveCoverage * harmonicity;
  if (richness >= SINGLE_PATH_RICHNESS) {
    const order = Math.max(14, Math.min(64, Math.floor((sampleRate / Math.max(safeF0, 90)) * 0.65)));
    const envNat = cepstralLogEnvelope(ps, fftSize, order);
    const dbPerNat = 20 / Math.LN10;
    const loBin = Math.max(2, Math.floor(220 / binHz));
    const hiBin = Math.min(envNat.length - 2, Math.ceil(3400 / binHz));
    let sumX = 0;
    let sumY = 0;
    let sumXX = 0;
    let sumXY = 0;
    let cnt = 0;
    for (let k = loBin; k <= hiBin; k++) {
      const x = Math.log2(k * binHz);
      const y = envNat[k] * dbPerNat;
      sumX += x;
      sumY += y;
      sumXX += x * x;
      sumXY += x * y;
      cnt += 1;
    }
    const denom = cnt * sumXX - sumX * sumX;
    if (cnt >= 8 && Math.abs(denom) > 1e-9) {
      const slope = (cnt * sumXY - sumX * sumY) / denom;
      const intercept = (sumY - slope * sumX) / cnt;
      const resid = new Float64Array(envNat.length);
      for (let k = loBin; k <= hiBin; k++) {
        const trend = intercept + slope * Math.log2(k * binHz);
        resid[k] = envNat[k] * dbPerNat - trend;
      }
      const pkLo = Math.max(loBin + 1, Math.floor(250 / binHz));
      const pkHi = Math.min(hiBin - 1, Math.ceil(2900 / binHz));
      const candidates: SourceFormantPeak[] = [];
      for (let k = pkLo; k <= pkHi; k++) {
        const v = resid[k];
        if (v > 2.5 && v >= resid[k - 1] && v >= resid[k + 1]) {
          candidates.push({ hz: k * binHz, excessDb: v });
        }
      }
      candidates.sort((a, b) => b.excessDb - a.excessDb);
      for (const c of candidates) {
        if (sourcePeaks.length >= 2) break;
        if (sourcePeaks.every(p => Math.abs(p.hz - c.hz) >= 350)) {
          sourcePeaks.push(c);
        }
      }
    }
  }

  const profile: VowelTimbreProfile = {
    richness,
    tiltDb,
    sourcePeaks,
    aWeightedDb: aWeightedOffsetDb(loop, sampleRate),
  };
  timbreCache.set(loop, profile);
  return profile;
}

/** Convenience accessor for a prepared vowel source's cached F1-F3 harmonic richness (0..1). */
export function sourceFormantRichness(source: PreparedVowelSource): number {
  return analyzeVowelTimbre(source.loop, source.sampleRate, source.f0).richness;
}

/**
 * How a vowel gets longer than the source: 'loop' repeats the source's steady stretch;
 * 'stretch' time-stretches everything after the attack (WSOLA, pitch kept) to the vowel's
 * length, so a short sound plays through once instead of repeating a few tens of ms.
 */
export type VowelMode = 'loop' | 'stretch';

/** Shorter than two WSOLA grains there is nothing to stretch; such sources loop instead. */
const MIN_STRETCH_MS = 80;

/** The vowel body (after any attack) of `length` samples, by loop or by stretch. */
export function vowelBody(source: PreparedVowelSource, length: number, mode: VowelMode, loopOffset: number): Float32Array {
  const sr = source.sampleRate;
  if (mode === 'stretch' && source.tail.length >= (MIN_STRETCH_MS / 1000) * sr && length > 0) {
    const stretched = wsolaStretch(source.tail, sr, length / source.tail.length);
    const out = new Float32Array(length);
    out.set(stretched.subarray(0, Math.min(length, stretched.length)));
    return out;
  }
  return extendLoop(source.loop, length, sr, loopOffset);
}

/** Extended voice-color shaping applied post-formant in `renderVowel` (zero overhead when unset). */
export interface VowelToneOptions {
  /** Nasality (0..1): low nasal boost (~280 Hz) + ~1 kHz anti-formant notch + mild HF rolloff. */
  nasality?: number;
  /** Presence / singer's formant peaking EQ at ~3.1 kHz, dB (-6..+6). */
  presenceDb?: number;
  /** Fixed 140 Hz high-pass filter (removes chest rumble for falsetto/whisper). */
  hpfEnabled?: boolean;
  /** Fixed 4.8 kHz low-pass filter (softens upper edge for soft/dark). */
  lpfEnabled?: boolean;
  /** Independent H1 fundamental warmth low-shelf boost, dB (0..8). Overrides auto boost from `tiltDb` when set. */
  h1BoostDb?: number;
  /** Soft saturation / glottal density drive (-1..1): + adds tanh harmonic density, - relaxes/softens glottal edge. */
  drive?: number;
  /** Steady-middle breath multiplier (0.1..1.2, default 0.38). */
  breathSustain?: number;
  /** Onset/release breath peak multiplier (0.5..2.5, default 1.85). */
  breathEdge?: number;
  /** Optional vowel fade-in override in ms (e.g. crisp=2, normal=5, soft=28). */
  fadeInMs?: number;
}

export interface VowelRenderOptions {
  durationMs: number;
  formants: VowelFormants;
  /** Vowel formant strength, 0..5: 0 keeps the source (pitch only), 5 applies the formants fully. */
  level: number;
  /**
   * Material strength, 0..5: what the formants shape. 5 = the material alone; 0 = the material
   * at MATERIAL_SHARE with glottal pulses for the rest. Default 5 - level, the single
   * naturalness slider's coupling (more formant, more pulses).
   */
  material?: number;
  /** Optional F1 starting frequency (Hz) for CV transitions (defaults to `0.75 * f1`). */
  locusF1?: number;
  /** F2 (and a little F1) start here and glide to the vowel over `transitionMs` (CV transitions). */
  locusF2?: number;
  /** Optional F3 locus for rhotic transitions (e.g. English /r/). */
  locusF3?: number;
  transitionMs?: number;
  /** F1-F3 start at this vowel and glide to `formants` over `transitionMs` (VV transitions, M4). */
  fromFormants?: VowelFormants;
  /** F1-F3 glide from `formants` toward this target in the tail of a diphthong (e.g. English ay/aw/oy/ey/ow). */
  toFormants?: VowelFormants;
  /** Optional second prepared vowel source for diphthongs (morphs original WAV A -> original WAV B on off-glide). */
  toSource?: PreparedVowelSource;
  /** Duration of the diphthong off-glide, ms (defaults to ~45% of vowel duration, clamped 80..180 ms). */
  offGlideMs?: number;
  /** Optional F1 ending frequency (Hz) for VC transitions (defaults to `0.75 * f1`). */
  endLocusF1?: number;
  /** F2 glides toward this locus (F1 drops a little) over the last `endTransitionMs` (VC transitions, M4). */
  endLocusF2?: number;
  /** Optional F3 end locus for VC into rhotic consonants. */
  endLocusF3?: number;
  endTransitionMs?: number;
  /** Gently widen F1 bandwidth at the end of a VC transition into a stop closure (oral damping). */
  preClosureDamp?: boolean;
  /** Loop the steady stretch (default) or stretch the whole sound after the attack. */
  mode?: VowelMode;
  /**
   * Formants changing over time (a vowel edited in the tract tab), ms from this piece's start;
   * replaces `formants` as the target the transitions glide to and from, and may add the tract's
   * nasal low-pass. `formants` still gives the bandwidths.
   */
  formantsAt?: (ms: number) => { formants: VowelFormants; lowpassHz: number | null };
  /** Edge fades; defaults 5 ms in (0 with the source attack) and 30 ms out. */
  fadeInMs?: number;
  fadeOutMs?: number;
  /** Start with the source's own attack instead of a short fade-in (vowels without a consonant). */
  withAttack: boolean;
  /** Loop start offset, so different entries don't all repeat the same cycle. */
  loopOffset: number;
  /** Output RMS (dBFS) of the steady part. */
  rmsDb: number;
  /** Optional VV crossfade head duration (ms) when direct VV crossfade skips `fromFormants`, keeping diphthong nucleus timing intact. */
  vvHeadMs?: number;
  /**
   * Raw Direct (Zero-Glottal / Dry-First) mode for existing UTAU voicebanks:
   * disables synthetic glottal pulse injection and the 80 ms TRANSITION_WET Klatt burst,
   * so `level = 0` outputs 100% pure original WAV and `level > 0` shapes only the original WAV.
   */
  rawDirect?: boolean;
  /** Spectral tilt shelf in dB (-18..+12) at ~1.1 kHz; negative softens upper harmonics (falsetto/soft). */
  tiltDb?: number;
  /** Airy aspiration noise amount (-1..1): + adds formant-filtered air, - suppresses existing breath/noise. */
  breathiness?: number;
  /** Extended voice-color shaping (nasality, presence, HPF/LPF, H1 boost, drive, breath shaping). */
  tone?: VowelToneOptions;
}

/**
 * Vowel = pitched source loop, blended (amount = level / 5) with a "voiced" path: the loop plus
 * a glottal pulse train that follows the loop's own envelope, through a Klatt cascade of F1-F4
 * resonators (series, so formant peak heights follow the vowel as in natural speech). The
 * pulses supply harmonics a sparse found sound lacks (a cup has no energy near an i's F2), so
 * high levels read as a vowel while the dry path keeps the texture. Both paths are matched in
 * loudness so the slider changes timbre, not volume.
 */
export function renderVowel(source: PreparedVowelSource, o: VowelRenderOptions): Float32Array {
  const sr = source.sampleRate;
  const length = Math.max(1, Math.round((o.durationMs / 1000) * sr));
  const attack = o.withAttack ? source.attack : new Float32Array(0);
  const atkLen = Math.min(attack.length, length);
  const atkFade = atkLen > 0 ? Math.min(Math.round(sr * 0.008), Math.floor(atkLen / 2), Math.max(0, length - atkLen)) : 0;
  // Back up `loopOffset` by `atkFade` so `body[atkFade + j]` lands on exact `o.loopOffset` at `atkLen`,
  // giving a seamless 8 ms crossfade out of `attack` with zero phase shift in the vowel body.
  const loopFade = Math.min(Math.round(sr * 0.03), Math.floor(source.loop.length / 3));
  const loopPeriod = source.loop.length > loopFade ? source.loop.length - loopFade : Math.max(1, source.loop.length);
  const bodyOffset = atkFade > 0 && (o.mode ?? 'loop') === 'loop'
    ? (((o.loopOffset - atkFade) % loopPeriod) + loopPeriod) % loopPeriod
    : o.loopOffset;
  const body = vowelBody(source, Math.max(0, length - atkLen + atkFade), o.mode ?? 'loop', bodyOffset);
  const dry = new Float32Array(length);
  dry.set(attack.subarray(0, atkLen));
  if (atkFade > 1 && body.length >= atkFade) {
    const startAt = atkLen - atkFade;
    for (let i = 0; i < atkFade; i++) {
      const p = (i + 1) / (atkFade + 1);
      dry[startAt + i] = dry[startAt + i] * Math.cos((p * Math.PI) / 2) + body[i] * Math.sin((p * Math.PI) / 2);
    }
    const restLen = Math.min(length - atkLen, body.length - atkFade);
    if (restLen > 0) dry.set(body.subarray(atkFade, atkFade + restLen), atkLen);
  } else {
    dry.set(body.subarray(0, Math.min(body.length, length - atkLen)), atkLen);
  }

  // Pre-compute diphthong off-glide timing so both 2-source dry morphing and formant sweep stay synchronized.
  const preTransition = o.locusF2 !== undefined || o.fromFormants
    ? Math.round(((o.transitionMs ?? 40) / 1000) * sr)
    : o.vvHeadMs
      ? Math.round((o.vvHeadMs / 1000) * sr)
      : 0;
  const preEndTransition = o.endLocusF2 !== undefined ? Math.min(Math.floor(length / 2), Math.round(((o.endTransitionMs ?? 40) / 1000) * sr)) : 0;
  const preEndFrom = length - preEndTransition;
  const preBodySpan = Math.max(0, preEndFrom - preTransition);
  const preOffGlideLen = o.toFormants
    ? Math.min(Math.floor(preBodySpan * 0.45), Math.round((Math.min(150, Math.max(60, o.offGlideMs ?? o.durationMs * 0.3)) / 1000) * sr))
    : 0;
  const preOffGlideFrom = preTransition + Math.floor((preBodySpan - preOffGlideLen) * 0.45);

  // Two-source diphthong morphing: when a distinct off-glide vowel WAV exists (e.g. ay = a -> i, ow = o -> u),
  // phase-align over 1 pitch period and equal-power crossfade `dry` into the second original vowel WAV.
  if (o.toFormants && o.toSource && o.toSource !== source && preOffGlideLen > 16) {
    const maxLag = Math.min(Math.round(sr / Math.max(65, source.f0)), Math.round(sr * 0.016));
    const toBody = vowelBody(o.toSource, length + maxLag, o.mode ?? 'loop', o.loopOffset);
    // Match toBody RMS to dry RMS over the steady span so the crossfade has no loudness step.
    let drySq = 0;
    let toSq = 0;
    const mStart = Math.min(length - 1, Math.max(atkLen, preTransition));
    const mEnd = Math.max(mStart + 1, preEndFrom);
    for (let i = mStart; i < mEnd; i++) {
      drySq += dry[i] * dry[i];
      toSq += toBody[i] * toBody[i];
    }
    const rmsMatch = toSq > 1e-12 ? Math.min(4, Math.sqrt(drySq / toSq)) : 1;
    // Phase-align `toBody` to `dry` right at `preOffGlideFrom` to eliminate cancellation dips/pops.
    let bestLag = 0;
    const alignWin = Math.min(maxLag, Math.max(32, Math.min(length - preOffGlideFrom, preOffGlideLen)));
    if (alignWin >= 32 && preOffGlideFrom + alignWin + maxLag < toBody.length) {
      let bestDot = -Infinity;
      for (let lag = 0; lag <= maxLag; lag++) {
        let dot = 0;
        for (let k = 0; k < alignWin; k += 2) {
          dot += dry[preOffGlideFrom + k] * toBody[preOffGlideFrom + lag + k];
        }
        if (dot > bestDot) {
          bestDot = dot;
          bestLag = lag;
        }
      }
    }
    for (let i = preOffGlideFrom; i < length; i++) {
      const p = Math.min(1, (i - preOffGlideFrom) / Math.max(1, preOffGlideLen));
      const wTo = Math.sin((p * Math.PI) / 2);
      const wFrom = Math.cos((p * Math.PI) / 2);
      dry[i] = dry[i] * wFrom + toBody[i + bestLag] * rmsMatch * wTo;
    }
  }

  const wetAmount = Math.max(0, Math.min(1, o.level / 5));
  const rawDirect = Boolean(o.rawDirect);
  // Consonant cues need formants even when the vowel keeps the raw material: next to a
  // consonant (the CV onset, the VC end) the formant path is brought up to at least
  // TRANSITION_WET and eases back to the bank's amount over the transition plus 40 ms.
  // In rawDirect mode (Step 0), suppress this forced Klatt burst so existing UTAU timbres stay pure.
  const startBoost = !rawDirect && o.locusF2 !== undefined ? Math.round((((o.transitionMs ?? 40) + 40) / 1000) * sr) : 0;
  const endBoost = !rawDirect && o.endLocusF2 !== undefined ? Math.min(Math.floor(length / 2), Math.round((((o.endTransitionMs ?? 40) + 40) / 1000) * sr)) : 0;
  const boosted = (base: number) => {
    const boostTo = Math.max(base, TRANSITION_WET);
    return (i: number): number => {
      let w = base;
      if (startBoost > 0 && i < startBoost) {
        const p = i / startBoost;
        w = Math.max(w, boostTo - (boostTo - base) * p * p * (3 - 2 * p));
      }
      if (endBoost > 0 && i >= length - endBoost) {
        const p = (length - 1 - i) / endBoost;
        w = Math.max(w, boostTo - (boostTo - base) * p * p * (3 - 2 * p));
      }
      return w;
    };
  };
  const wetAt = boosted(wetAmount);
  // The pulses' part of the formant path follows the material strength, never below
  // HARMONIC_FLOOR x the vowel strength (formants need harmonics to shape), with the same lift
  // next to consonants (their cues need a voice-like excitation whatever the material). The
  // single-slider coupling (material = 5 - level) is always above the floor, so it is unchanged.
  const voiceAt = rawDirect
    ? () => 0
    : boosted(Math.max(1 - Math.max(0, Math.min(1, (o.material ?? 5 - o.level) / 5)), HARMONIC_FLOOR * wetAmount));
  let out = dry;
  if (wetAmount > 0 || startBoost > 0 || endBoost > 0) {
    const f = o.formants;
    const timbre = analyzeVowelTimbre(source.loop, sr, source.f0);
    const richness = timbre.richness;
    const transition = o.locusF2 !== undefined || o.fromFormants ? Math.round(((o.transitionMs ?? 40) / 1000) * sr) : 0;
    const bodyStart = Math.max(transition, o.vvHeadMs ? Math.round((o.vvHeadMs / 1000) * sr) : 0);
    const endTransition = o.endLocusF2 !== undefined ? Math.min(Math.floor(length / 2), Math.round(((o.endTransitionMs ?? 40) / 1000) * sr)) : 0;
    const endFrom = length - endTransition;
    // Diphthong off-glide: hold nucleus, glide over `offGlideLen` in the middle, then settle on `toFormants` for the tail.
    const bodySpan = Math.max(0, endFrom - bodyStart);
    const offGlideLen = o.toFormants
      ? Math.min(Math.floor(bodySpan * 0.45), Math.round((Math.min(150, Math.max(60, o.offGlideMs ?? o.durationMs * 0.3)) / 1000) * sr))
      : 0;
    const offGlideFrom = bodyStart + Math.floor((bodySpan - offGlideLen) * 0.45);

    if (richness >= SINGLE_PATH_RICHNESS) {
      // Single-path phase-coherent formant EQ for harmonically rich voices (existing UTAU banks,
      // human vocal recordings, rich instruments):
      // - Zero parallel `dry + wet` summing (eliminates phase-mismatch comb/chorus "two voices" artifact)
      // - Zero synthetic glottal pulse injection (eliminates pitch beating against vibrato / portamento)
      // - High frequencies (> ~3.5 kHz) and macro spectral tilt pass through naturally at 0 dB.
      const singlePathBoost = (base: number) => {
        const boostTo = Math.max(base, 0.55);
        return (i: number): number => {
          let w = base;
          if (startBoost > 0 && i < startBoost) {
            const p = i / startBoost;
            w = Math.max(w, boostTo - (boostTo - base) * p * p * (3 - 2 * p));
          }
          if (endBoost > 0 && i >= length - endBoost) {
            const p = (length - 1 - i) / endBoost;
            w = Math.max(w, boostTo - (boostTo - base) * p * p * (3 - 2 * p));
          }
          return w;
        };
      };
      out = renderSinglePathFormantVowel(
        dry,
        o,
        singlePathBoost(wetAmount),
        transition,
        endTransition,
        offGlideFrom,
        offGlideLen,
        sr,
        timbre.sourcePeaks,
      );
      if (o.toFormants) {
        const from = Math.min(length, atkLen);
        const leveled = flattenEnvelope(out.subarray(from), sr);
        const blendLen = from > 0 ? Math.min(Math.round(sr * 0.008), leveled.length) : 0;
        for (let i = 0; i < blendLen; i++) {
          const p = (i + 1) / (blendLen + 1);
          out[from + i] = out[from + i] * (1 - p) + leveled[i] * p;
        }
        if (blendLen < leveled.length) out.set(leveled.subarray(blendLen), from + blendLen);
      }
    } else {
      // Sparse inanimate sounds (cup, chime, sine) and unpitched noise need the harmonic-supplying
      // Klatt cascade path so missing F1-F3 partials are filled adaptively.
      const bws = [
        f.b1 * (1.55 + 0.20 * richness),
        f.b2 * (1.60 + 0.25 * richness),
        f.b3 * (1.75 + 0.45 * richness),
        f.b4 * (1.90 + 0.55 * richness),
      ];
      const targets = [f.f1, f.f2, f.f3, f.f4];
      const rs = targets.map((hz, k) => new Resonator(sr, hz, bws[k], 'dc'));
      const pulses = glottalSource(length, source.f0, sr);
      let e = 0;
      const k = Math.exp(-1 / (0.01 * sr));
      const oneMinusK = 1 - k;
      let drySq = 0;
      let shapedSq = 0;
      for (let i = 0; i < length; i++) {
        const d = dry[i];
        drySq += d * d;
        e = k * e + oneMinusK * (d < 0 ? -d : d);
        const sh = pulses[i] * e;
        pulses[i] = sh;
        shapedSq += sh * sh;
      }
      const dryRms = Math.sqrt(drySq / length) || 1;
      const shapedRms = Math.sqrt(shapedSq / length) || 1;
      const pulseGain = dryRms / shapedRms;

      let dryForCascade: Float32Array = dry;
      if (richness > 0.02) {
        const tiltCompDb = Math.max(4.5, Math.min(11.5, 7.5 + (-10 - timbre.tiltDb) * 0.25)) * richness;
        const shelf = new BiquadFilter(createBiquadCoefficients('highshelf', 1000, 0.5, sr, tiltCompDb));
        const tilted = new Float32Array(length);
        let tiltedSq = 0;
        for (let i = 0; i < length; i++) {
          const y = shelf.process(dry[i]);
          tilted[i] = y;
          tiltedSq += y * y;
        }
        const g = dryRms / (Math.sqrt(tiltedSq / length) || 1);
        for (let i = 0; i < length; i++) tilted[i] *= g;
        dryForCascade = tilted;
      }

      const excitation = new Float32Array(length);
      const adaptivePulseFactor = Math.max(ADAPTIVE_PULSE_MIN, 1 - richness / SINGLE_PATH_RICHNESS);
      const pulseScale = (1 - MATERIAL_SHARE) * adaptivePulseFactor;
      for (let i = 0; i < length; i++) {
        const pulseShare = pulseScale * voiceAt(i);
        excitation[i] = dryForCascade[i] * (1 - pulseShare) + pulseGain * pulses[i] * pulseShare;
      }
      const wet = new Float32Array(length);
      const r0 = rs[0], r1 = rs[1], r2 = rs[2], r3 = rs[3];
      if (o.formantsAt) renderMovingFormants(wet, excitation, o, o.formantsAt, rs, bws, transition, endTransition, sr);
      else {
        const hasMoving = transition > 0 || offGlideLen > 0 || endTransition > 0;
        const updateF3 = Boolean(o.fromFormants || o.toFormants || o.locusF3 !== undefined || o.endLocusF3 !== undefined);
        for (let i = 0; i < length; i++) {
          if ((i & 15) === 0 && hasMoving) {
            let f1 = f.f1;
            let f2 = f.f2;
            let f3 = f.f3;
            let b1 = bws[0];
            let changed = false;
            if (offGlideLen > 0 && i >= offGlideFrom) {
              const p = Math.min(1, (i - offGlideFrom) / Math.max(1, offGlideLen));
              const ease = p * p * (3 - 2 * p);
              const to = o.toFormants!;
              f1 = f.f1 + (to.f1 - f.f1) * ease;
              f2 = f.f2 + (to.f2 - f.f2) * ease;
              f3 = f.f3 + (to.f3 - f.f3) * ease;
              changed = true;
            }
            if (transition > 0 && i <= transition) {
              const p = i / transition;
              const ease = p * p * (3 - 2 * p);
              if (o.fromFormants) {
                const from = o.fromFormants;
                f1 = from.f1 + (f1 - from.f1) * ease;
                f2 = from.f2 + (f2 - from.f2) * ease;
                f3 = from.f3 + (f3 - from.f3) * ease;
              } else {
                const startF1 = o.locusF1 ?? f1 * 0.75;
                f2 = o.locusF2! + (f2 - o.locusF2!) * ease;
                f1 = startF1 + (f1 - startF1) * ease;
                if (o.locusF3 !== undefined) f3 = o.locusF3 + (f3 - o.locusF3) * ease;
              }
              changed = true;
            }
            if (endTransition > 0 && i >= endFrom) {
              const p = (i - endFrom) / endTransition;
              const ease = p * p * (3 - 2 * p);
              const targetF1 = o.endLocusF1 ?? f1 * 0.75;
              f2 = f2 + (o.endLocusF2! - f2) * ease;
              f1 = f1 + (targetF1 - f1) * ease;
              if (o.endLocusF3 !== undefined) f3 = f3 + (o.endLocusF3 - f3) * ease;
              if (o.preClosureDamp) b1 = bws[0] * (1 + 0.85 * ease);
              changed = true;
            }
            if (changed) {
              r0.set(f1, b1);
              r1.set(f2, bws[1]);
              if (updateF3) r2.set(f3, bws[2]);
            }
          }
          wet[i] = r3.process(r2.process(r1.process(r0.process(excitation[i]))));
        }
      }
      let wetSq = 0;
      for (let i = 0; i < length; i++) wetSq += wet[i] * wet[i];
      const match = dryRms / (Math.sqrt(wetSq / length) || 1);
      for (let i = 0; i < length; i++) wet[i] *= match;

      // High-frequency air / texture bypass: restore the original source's > ~3.5 kHz sheen and
      // breathiness that the 4-resonator cascade (-48 dB/oct above F4) otherwise strips out.
      const airCutoffHz = Math.max(3200, Math.min(sr * 0.38, Math.max(f.f3 * 1.18, f.f4 * 1.02)));
      const hp1 = new BiquadFilter(createBiquadCoefficients('highpass', airCutoffHz, 0.5412, sr));
      const hp2 = new BiquadFilter(createBiquadCoefficients('highpass', airCutoffHz, 1.3066, sr));
      const dryAir = new Float32Array(length);
      let dryAirSq = 0;
      for (let i = 0; i < length; i++) {
        const a = hp2.process(hp1.process(dry[i]));
        dryAir[i] = a;
        dryAirSq += a * a;
      }
      if (o.formantsAt) {
        applyNasalLowpassToAir(dryAir, o.formantsAt, sr);
        dryAirSq = 0;
        for (let i = 0; i < length; i++) dryAirSq += dryAir[i] * dryAir[i];
      }
      const dryAirRms = Math.sqrt(dryAirSq / length);
      if (dryAirRms > dryRms * 1e-4) {
        const airGain = Math.min(AIR_BYPASS_GAIN, (0.45 * dryRms) / dryAirRms);
        let combinedSq = 0;
        for (let i = 0; i < length; i++) {
          const v = wet[i] + dryAir[i] * airGain;
          wet[i] = v;
          combinedSq += v * v;
        }
        const reMatch = dryRms / (Math.sqrt(combinedSq / length) || 1);
        for (let i = 0; i < length; i++) wet[i] *= reMatch;
      }

      const steadyMaxWet = 1 - STEADY_VALLEY_DRY_FLOOR * richness;
      const transLen = Math.max(startBoost, o.locusF2 !== undefined || o.fromFormants ? Math.round((((o.transitionMs ?? 40) + 20) / 1000) * sr) : 0);
      const endTransLen = Math.max(endBoost, o.endLocusF2 !== undefined ? Math.min(Math.floor(length / 2), Math.round((((o.endTransitionMs ?? 40) + 20) / 1000) * sr)) : 0);
      out = new Float32Array(length);
      for (let i = 0; i < length; i++) {
        let w = wetAt(i);
        if (richness > 0 && w > steadyMaxWet) {
          let transWeight = 0;
          if (transLen > 0 && i < transLen) {
            const p = i / transLen;
            transWeight = Math.max(transWeight, 1 - p * p * (3 - 2 * p));
          }
          if (endTransLen > 0 && i >= length - endTransLen) {
            const p = (length - 1 - i) / endTransLen;
            transWeight = Math.max(transWeight, 1 - p * p * (3 - 2 * p));
          }
          w = steadyMaxWet + (w - steadyMaxWet) * transWeight;
        }
        out[i] = dry[i] * (1 - w) + wet[i] * w;
      }
      // The loop and the pulses beat against each other (an inharmonic source's partials drift
      // against the pulses' harmonics), so the mix swells and dips by up to ~10 dB every half
      // second. Level it out after any attack, blending smoothly over 8 ms so no gain step clicks.
      {
        const from = Math.min(length, atkLen);
        let leveled = flattenEnvelope(out.subarray(from), sr);
        // Diphthongs sweep F1/F2 across harmonics (up to ~16 dB cascade gain swing); a second pass keeps nucleus and off-glide level.
        if (o.toFormants) leveled = flattenEnvelope(leveled, sr);
        const blendLen = from > 0 ? Math.min(Math.round(sr * 0.008), leveled.length) : 0;
        for (let i = 0; i < blendLen; i++) {
          const p = (i + 1) / (blendLen + 1);
          out[from + i] = out[from + i] * (1 - p) + leveled[i] * p;
        }
        if (blendLen < leveled.length) out.set(leveled.subarray(blendLen), from + blendLen);
      }

      // Mixed sparse-nucleus + rich-offglide diphthongs (e.g. cup 'a' -> rich voice 'iy'):
      // morph the off-glide tail into the same single-path EQ timbre used by the standalone off-glide vowel
      // so VC/VV joins on the off-glide have zero seam discontinuity.
      if (o.toFormants && o.toSource && o.toSource !== source && offGlideLen > 16) {
        const toTimbre = analyzeVowelTimbre(o.toSource.loop, sr, o.toSource.f0);
        if (toTimbre.richness >= SINGLE_PATH_RICHNESS) {
          const singlePathBoost = (base: number) => {
            const boostTo = Math.max(base, 0.55);
            return (i: number): number => {
              let w = base;
              if (endBoost > 0 && i >= length - endBoost) {
                const p = (length - 1 - i) / endBoost;
                w = Math.max(w, boostTo - (boostTo - base) * p * p * (3 - 2 * p));
              }
              return w;
            };
          };
          const tailEq = renderSinglePathFormantVowel(
            dry,
            o,
            singlePathBoost(wetAmount),
            transition,
            endTransition,
            offGlideFrom,
            offGlideLen,
            sr,
            toTimbre.sourcePeaks,
          );
          const refStart = Math.min(length - 1, offGlideFrom + offGlideLen);
          let outSq = 0;
          let eqSq = 0;
          for (let i = refStart; i < length; i++) {
            outSq += out[i] * out[i];
            eqSq += tailEq[i] * tailEq[i];
          }
          const eqMatch = eqSq > 1e-12 ? Math.min(4, Math.sqrt(outSq / eqSq)) : 1;
          for (let i = offGlideFrom; i < length; i++) {
            const p = Math.min(1, (i - offGlideFrom) / Math.max(1, offGlideLen));
            const ease = p * p * (3 - 2 * p);
            out[i] = out[i] * (1 - ease) + tailEq[i] * eqMatch * ease;
          }
        }
      }
    }
  }

  // Optional glottal timbre shaping (falsetto / soft / power / custom voice colors).
  // Runs after formant synthesis and before edge fades; zero overhead when unset.
  const tone = o.tone;
  const tiltDb = o.tiltDb ?? 0;
  const explicitH1 = tone?.h1BoostDb;
  const h1Db = explicitH1 !== undefined
    ? Math.max(0, Math.min(8, explicitH1))
    : (tiltDb <= -3 ? Math.min(4.5, Math.abs(tiltDb) * 0.38) : 0);
  const nasality = Math.max(0, Math.min(1, tone?.nasality ?? 0));
  const presenceDb = Math.max(-6, Math.min(6, tone?.presenceDb ?? 0));
  const drive = Math.max(-1, Math.min(1, tone?.drive ?? 0));
  const posDrive = drive > 0 ? drive : 0;
  const negDrive = drive < 0 ? -drive : 0;
  const hpfOn = Boolean(tone?.hpfEnabled);
  const lpfOn = Boolean(tone?.lpfEnabled);

  const toneFilters: BiquadFilter[] = [];
  if (Math.abs(tiltDb) >= 0.1) {
    toneFilters.push(new BiquadFilter(createBiquadCoefficients('highshelf', 1100, 0.5, sr, Math.max(-18, Math.min(12, tiltDb)))));
  }
  if (h1Db >= 0.1) {
    toneFilters.push(new BiquadFilter(createBiquadCoefficients('lowshelf', Math.max(180, Math.min(720, (source.f0 || 261.63) * 1.15)), 0.55, sr, h1Db)));
  }
  if (Math.abs(presenceDb) >= 0.1) {
    toneFilters.push(new BiquadFilter(createBiquadCoefficients('peaking', 3100, 1.2, sr, presenceDb)));
  }
  if (nasality >= 0.01) {
    // Nasal resonance: gentle murmur lift (~280 Hz) + classic anti-formant notch (~1050 Hz) + slight upper softening.
    toneFilters.push(new BiquadFilter(createBiquadCoefficients('peaking', 280, 1.1, sr, nasality * 4.5)));
    toneFilters.push(new BiquadFilter(createBiquadCoefficients('peaking', 1050, 2.0, sr, -nasality * 7.0)));
    toneFilters.push(new BiquadFilter(createBiquadCoefficients('highshelf', 2600, 0.6, sr, -nasality * 3.5)));
  }
  if (negDrive >= 0.01) {
    // Negative drive: relax harsh glottal closure harmonics and soften sharp upper edges (no unstable atanh).
    toneFilters.push(new BiquadFilter(createBiquadCoefficients('highshelf', 1250, 0.55, sr, -negDrive * 5.5)));
    toneFilters.push(new BiquadFilter(createBiquadCoefficients('lowpass', Math.max(2600, 9500 - negDrive * 5500), 0.6, sr)));
  }
  if (hpfOn) {
    toneFilters.push(new BiquadFilter(createBiquadCoefficients('highpass', 140, 0.707, sr)));
  }
  if (lpfOn) {
    toneFilters.push(new BiquadFilter(createBiquadCoefficients('lowpass', Math.min(sr * 0.4, 4800), 0.707, sr)));
  }

  if (toneFilters.length > 0 || posDrive >= 0.01 || negDrive >= 0.01) {
    const shaped = new Float32Array(length);
    let inSq = 0;
    let outSq = 0;
    const driveGain = 1 + posDrive * 3.2;
    const normTanh = Math.tanh(driveGain);
    const softAtkSamples = negDrive >= 0.01 ? Math.min(Math.floor(length * 0.25), Math.round(0.035 * sr)) : 0;
    for (let i = 0; i < length; i++) {
      let v = out[i];
      inSq += v * v;
      for (let k = 0; k < toneFilters.length; k++) v = toneFilters[k].process(v);
      if (posDrive >= 0.01 && normTanh > 1e-6) {
        v = Math.tanh(v * driveGain) / normTanh;
      } else if (softAtkSamples > 0 && i < softAtkSamples) {
        const u = i / softAtkSamples;
        const ease = 0.5 * (1 - Math.cos(Math.PI * u));
        v *= 1 - negDrive * 0.45 * (1 - ease);
      }
      shaped[i] = v;
      outSq += v * v;
    }
    if ((posDrive >= 0.01 || negDrive >= 0.01) && outSq > 1e-12 && inSq > 1e-12) {
      const match = Math.min(2.5, Math.sqrt(inSq / outSq));
      for (let i = 0; i < length; i++) shaped[i] *= match;
    }
    out = shaped;
  }

  const breathiness = Math.max(-1, Math.min(1, o.breathiness ?? 0));
  if (breathiness < -0.005) {
    // Negative breathiness (de-breath / clean): pitch-period symmetric comb averaging on the > 900 Hz band.
    // Preserves periodic harmonics at ~0 dB while attenuating uncorrelated breath/aspiration noise.
    const amount = -breathiness;
    const f0 = Math.max(65, Math.min(1200, source.f0 || 261.63));
    const period = sr / f0;
    if (period >= 16 && length > period * 3) {
      const hp = new BiquadFilter(createBiquadCoefficients('highpass', 900, 0.707, sr));
      const lp = new BiquadFilter(createBiquadCoefficients('lowpass', 900, 0.707, sr));
      const lowBand = new Float32Array(length);
      const hiBand = new Float32Array(length);
      for (let i = 0; i < length; i++) {
        lowBand[i] = lp.process(out[i]);
        hiBand[i] = hp.process(out[i]);
      }
      const sampleAt = (buf: Float32Array, pos: number) => {
        if (pos <= 0) return buf[0];
        if (pos >= buf.length - 1) return buf[buf.length - 1];
        const idx = Math.floor(pos);
        const frac = pos - idx;
        return buf[idx] + (buf[idx + 1] - buf[idx]) * frac;
      };
      const cleaned = new Float32Array(length);
      for (let i = 0; i < length; i++) {
        const avg = (
          sampleAt(hiBand, i - 2 * period) * 0.15
          + sampleAt(hiBand, i - period) * 0.25
          + hiBand[i] * 0.2
          + sampleAt(hiBand, i + period) * 0.25
          + sampleAt(hiBand, i + 2 * period) * 0.15
        );
        const hiClean = hiBand[i] * (1 - amount) + avg * amount;
        cleaned[i] = lowBand[i] + hiClean;
      }
      out = cleaned;
    }
  } else if (breathiness > 0.005) {
    // Formant-filtered vocal air (1) with attack/release-weighted envelope (3):
    // - Pink noise shaped by parallel F1/F2/F3 resonators of the active vowel so breath matches the mouth shape.
    // - Steady body and onset/release weights configurable via `tone.breathSustain` / `tone.breathEdge`.
    const bpHi = new BiquadFilter(createBiquadCoefficients('highpass', 450, 0.707, sr));
    const bpLo = new BiquadFilter(createBiquadCoefficients('lowpass', Math.min(sr * 0.4, 4600), 0.707, sr));
    const f = o.formants;
    const brF1 = new Resonator(sr, f.f1, Math.max(120, f.b1 * 1.8), 'dc');
    const brF2 = new Resonator(sr, f.f2, Math.max(160, f.b2 * 1.8), 'dc');
    const brF3 = new Resonator(sr, f.f3, Math.max(220, f.b3 * 2.0), 'dc');

    let rng = ((o.loopOffset | 0) * 1103515245 + Math.round(source.f0 * 37) + 12345) >>> 0;
    const nextNoise = () => {
      rng = (rng * 1664525 + 1013904223) >>> 0;
      return (rng / 4294967296) * 2 - 1;
    };
    let p0 = 0;
    let p1 = 0;
    let p2 = 0;
    const rawBreath = new Float32Array(length);
    let breathSq = 0;
    let env = 0;
    const envK = Math.exp(-1 / (0.015 * sr));
    const oneMinusK = 1 - envK;
    let voiceSq = 0;
    const sustainLevel = Math.max(0.1, Math.min(1.2, tone?.breathSustain ?? 0.38));
    const edgePeak = Math.max(0.5, Math.min(2.5, tone?.breathEdge ?? 1.85));
    const releasePeak = Math.max(sustainLevel, edgePeak * 0.84);
    const onsetSamples = Math.max(1, Math.min(Math.floor(length * 0.45), Math.round(0.075 * sr)));
    const releaseSamples = Math.max(1, Math.min(Math.floor(length * 0.45), Math.round(0.09 * sr)));
    const releaseStart = length - releaseSamples;

    for (let i = 0; i < length; i++) {
      const s = out[i];
      voiceSq += s * s;
      env = envK * env + oneMinusK * (s < 0 ? -s : s);
      const white = nextNoise();
      p0 = 0.997 * p0 + white * 0.029;
      p1 = 0.985 * p1 + white * 0.032;
      p2 = 0.950 * p2 + white * 0.048;
      const pink = bpLo.process(bpHi.process(p0 + p1 + p2 + white * 0.012));
      const formanted = brF1.process(pink) * 0.25 + brF2.process(pink) * 0.55 + brF3.process(pink) * 0.45;

      let shape = sustainLevel;
      if (i < onsetSamples && edgePeak > sustainLevel) {
        const u = i / onsetSamples;
        shape = Math.max(shape, sustainLevel + (edgePeak - sustainLevel) * (1 - u) * (1 - u));
      }
      if (i >= releaseStart && releasePeak > sustainLevel) {
        const u = (i - releaseStart) / releaseSamples;
        shape = Math.max(shape, sustainLevel + (releasePeak - sustainLevel) * u * u);
      }

      const b = formanted * env * shape;
      rawBreath[i] = b;
      breathSq += b * b;
    }
    const voiceRms = Math.sqrt(voiceSq / length);
    const breathRms = Math.sqrt(breathSq / length);
    if (voiceRms > 1e-7 && breathRms > 1e-9) {
      const airScale = (breathiness * 0.14 * voiceRms) / breathRms;
      const mixed = out.slice();
      for (let i = 0; i < length; i++) mixed[i] += rawBreath[i] * airScale;
      out = mixed;
    }
  }

  // Edges: smooth raised-cosine fade-in (unless the source attack is used) and fade-out.
  const fadeInMs = o.fadeInMs ?? tone?.fadeInMs ?? 5;
  const fadeIn = o.withAttack ? 0 : Math.min(Math.floor(length / 2), Math.round((sr * fadeInMs) / 1000));
  const fadeOut = Math.min(Math.round(sr * (o.fadeOutMs ?? 30) / 1000), Math.floor(length / 2));
  for (let i = 0; i < fadeIn; i++) out[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeIn));
  for (let i = 0; i < fadeOut; i++) out[length - 1 - i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeOut));

  // Loudness of the steady part (after the attack / transition) sets the output level.
  // Apply gentle A-weighted perceptual compensation (clamped to ±2 dB) when formant shaping is active
  // so dark vowels (u/o) and bright vowels (i/e) sit at balanced perceived loudness across melodies.
  const from = Math.min(length - 1, Math.max(attack.length, Math.round(sr * 0.06)));
  const steadyEnd = Math.max(from + 1, length - fadeOut);
  let sum = 0;
  for (let i = from; i < steadyEnd; i++) sum += out[i] * out[i];
  const rms = Math.sqrt(sum / Math.max(1, steadyEnd - from));
  if (rms > 1e-9) {
    let targetDb = o.rmsDb;
    if (wetAmount > 0 && !rawDirect && steadyEnd - from >= Math.round(sr * 0.04)) {
      const refA = analyzeVowelTimbre(source.loop, sr, source.f0).aWeightedDb;
      const outA = aWeightedOffsetDb(out.subarray(from, steadyEnd), sr);
      const compDb = Math.max(-2.0, Math.min(2.0, -0.45 * (outA - refA)));
      targetDb += compDb;
    }
    const g = Math.pow(10, targetDb / 20) / rms;
    for (let i = 0; i < length; i++) out[i] *= g;
  }
  return out;
}

/**
 * The formant path for a vowel whose target moves (tract-tab edits): every 16 samples the target
 * is read from `formantsAt`, the CV / VV glide in and the VC glide out are applied to it as for a
 * fixed vowel, and the tract's nasal low-pass follows when it is closed.
 */
function renderMovingFormants(
  wet: Float32Array, excitation: Float32Array, o: VowelRenderOptions, formantsAt: NonNullable<VowelRenderOptions['formantsAt']>,
  rs: Resonator[], bws: number[], transition: number, endTransition: number, sr: number,
): void {
  const length = wet.length;
  const endFrom = length - endTransition;
  let lowpass: BiquadFilter | null = null;
  let lowpassHz = 0;
  for (let i = 0; i < length; i++) {
    if (i % 16 === 0) {
      const at = formantsAt((i / sr) * 1000);
      const f = at.formants;
      let f1 = f.f1;
      let f2 = f.f2;
      let f3 = f.f3;
      let b1 = bws[0];
      if (transition > 0 && i <= transition) {
        const p = i / transition;
        const ease = p * p * (3 - 2 * p);
        if (o.fromFormants) {
          f1 = o.fromFormants.f1 + (f1 - o.fromFormants.f1) * ease;
          f2 = o.fromFormants.f2 + (f2 - o.fromFormants.f2) * ease;
          f3 = o.fromFormants.f3 + (f3 - o.fromFormants.f3) * ease;
        } else if (o.locusF2 !== undefined) {
          const startF1 = o.locusF1 ?? f1 * 0.75;
          f2 = o.locusF2 + (f2 - o.locusF2) * ease;
          f1 = startF1 + (f1 - startF1) * ease;
          if (o.locusF3 !== undefined) f3 = o.locusF3 + (f3 - o.locusF3) * ease;
        }
      }
      if (endTransition > 0 && i >= endFrom && o.endLocusF2 !== undefined) {
        const p = (i - endFrom) / endTransition;
        const ease = p * p * (3 - 2 * p);
        const targetF1 = o.endLocusF1 ?? f1 * 0.75;
        f2 = f2 + (o.endLocusF2 - f2) * ease;
        f1 = f1 + (targetF1 - f1) * ease;
        if (o.endLocusF3 !== undefined) f3 = f3 + (o.endLocusF3 - f3) * ease;
        if (o.preClosureDamp) b1 = bws[0] * (1 + 0.85 * ease);
      }
      rs[0].set(f1, b1);
      rs[1].set(f2, bws[1]);
      rs[2].set(f3, bws[2]);
      rs[3].set(f.f4, bws[3]);
      if (at.lowpassHz !== null) {
        const hz = Math.min(at.lowpassHz, sr * 0.45);
        if (!lowpass) lowpass = new BiquadFilter(createBiquadCoefficients('lowpass', hz, 0.7071, sr));
        else if (Math.abs(hz - lowpassHz) > 1) lowpass.setCoefficients(createBiquadCoefficients('lowpass', hz, 0.7071, sr));
        lowpassHz = hz;
      } else {
        lowpassHz = 0;
      }
    }
    let v = excitation[i];
    for (let r = 0; r < 4; r++) v = rs[r].process(v);
    wet[i] = lowpass && lowpassHz > 0 ? lowpass.process(v) : v;
  }
}

/** Applies the tract tab's moving nasal low-pass to the bypassed high-frequency air band when active. */
function applyNasalLowpassToAir(
  air: Float32Array,
  formantsAt: NonNullable<VowelRenderOptions['formantsAt']>,
  sr: number,
): void {
  let lowpass: BiquadFilter | null = null;
  let lowpassHz = 0;
  for (let i = 0; i < air.length; i++) {
    if ((i & 15) === 0) {
      const at = formantsAt((i / sr) * 1000);
      if (at.lowpassHz !== null) {
        const hz = Math.min(at.lowpassHz, sr * 0.45);
        if (!lowpass) lowpass = new BiquadFilter(createBiquadCoefficients('lowpass', hz, 0.7071, sr));
        else if (Math.abs(hz - lowpassHz) > 1) lowpass.setCoefficients(createBiquadCoefficients('lowpass', hz, 0.7071, sr));
        lowpassHz = hz;
      } else {
        lowpassHz = 0;
      }
    }
    if (lowpass && lowpassHz > 0) air[i] = lowpass.process(air[i]);
  }
}

/**
 * Single-path phase-coherent parametric formant EQ for harmonically rich voices (existing UTAU
 * voicebanks, human vocal recordings, rich instruments).
 *
 * Instead of running a minimum-phase Klatt cascade and summing `dry * (1 - w) + wet * w` in
 * parallel (which creates 2-5 ms phase comb-filtering and a "two voices overlapping" chorus),
 * all formant shaping happens in ONE serial chain whose dB gains scale continuously with `w`:
 * - At `w = 0`, every filter sits at 0 dB (exact unity).
 * - At `w = 0.2..0.8` (levels 1-4), one single voice smoothly shifts formants with zero chorus.
 * - At `w = 1.0` (level 5), F1-F3 peaks and inter-formant valleys yield full vowel clarity while
 *   high-frequency air (> ~3.5 kHz) and source spectral tilt pass through naturally.
 */
function renderSinglePathFormantVowel(
  dry: Float32Array,
  o: VowelRenderOptions,
  wetAt: (i: number) => number,
  transition: number,
  endTransition: number,
  offGlideFrom: number,
  offGlideLen: number,
  sr: number,
  sourcePeaks: readonly SourceFormantPeak[] = [],
): Float32Array {
  const length = dry.length;
  const out = new Float32Array(length);
  const f = o.formants;
  const endFrom = length - endTransition;
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

  const eqDe0 = sourcePeaks[0] ? new BiquadFilter(createBiquadCoefficients('peaking', sourcePeaks[0].hz, 2.6, sr, 0)) : null;
  const eqDe1 = sourcePeaks[1] ? new BiquadFilter(createBiquadCoefficients('peaking', sourcePeaks[1].hz, 2.6, sr, 0)) : null;
  const eqF1 = new BiquadFilter(createBiquadCoefficients('peaking', f.f1, 2.5, sr, 0));
  const eqF2 = new BiquadFilter(createBiquadCoefficients('peaking', f.f2, 4.0, sr, 0));
  const eqF3 = new BiquadFilter(createBiquadCoefficients('peaking', f.f3, 4.5, sr, 0));
  const eqV1 = new BiquadFilter(createBiquadCoefficients('peaking', 1000, 1.2, sr, 0));
  const eqV2 = new BiquadFilter(createBiquadCoefficients('peaking', 1800, 1.2, sr, 0));
  const eqSub = new BiquadFilter(createBiquadCoefficients('lowshelf', 300, 0.7, sr, 0));
  const lpState: { filter: BiquadFilter | null; hz: number } = { filter: null, hz: 0 };

  const updateChain = (f1: number, f2: number, f3: number, w: number, nasalLpHz: number | null, dampEase = 0) => {
    const safeF1 = Math.max(180, Math.min(1300, f1));
    const safeF2 = Math.max(safeF1 + 180, Math.min(3200, f2));
    const safeF3 = Math.max(safeF2 + 220, Math.min(sr * 0.42, f3));

    // Gently attenuate the source recording's own local formant peaks when they sit away from the
    // target vowel's F1-F3 (preventing original /a/ or /i/ bleed when morphing to a different vowel).
    const applyDePeak = (filter: BiquadFilter | null, peak: SourceFormantPeak | undefined) => {
      if (!filter || !peak) return;
      const dist1 = Math.abs(peak.hz - safeF1) / safeF1;
      const dist2 = Math.abs(peak.hz - safeF2) / safeF2;
      const dist3 = Math.abs(peak.hz - safeF3) / safeF3;
      const minDist = Math.min(dist1, dist2, dist3);
      // Smoothly fade the de-formant cut to 0 when the source peak already matches a target formant.
      const keepCut = clamp01((minDist - 0.14) / 0.22);
      const cutDb = -Math.min(8.0, peak.excessDb * 0.65) * keepCut * w;
      filter.setCoefficients(createBiquadCoefficients('peaking', peak.hz, 2.6, sr, cutDb));
    };
    applyDePeak(eqDe0, sourcePeaks[0]);
    applyDePeak(eqDe1, sourcePeaks[1]);

    const b1Eff = f.b1 * 1.70 * (1 + 0.65 * dampEase);
    const q1 = Math.max(1.8, Math.min(5.2, safeF1 / Math.max(60, b1Eff)));
    const q2 = Math.max(2.8, Math.min(7.5, safeF2 / Math.max(75, f.b2 * 1.65)));
    const q3 = Math.max(3.5, Math.min(8.5, safeF3 / Math.max(100, f.b3 * 1.65)));

    // F1-F3 formant peaks
    eqF1.setCoefficients(createBiquadCoefficients('peaking', safeF1, q1, sr, 11.5 * w * (1 - 0.18 * dampEase)));
    eqF2.setCoefficients(createBiquadCoefficients('peaking', safeF2, q2, sr, 15.0 * w));
    eqF3.setCoefficients(createBiquadCoefficients('peaking', safeF3, q3, sr, 4.0 * w));

    // Adaptive inter-formant valley between F1 & F2 (deep for front/high vowels like i/e/u, gentle for close a/o)
    const ratio12 = safeF2 / safeF1;
    const sep12 = clamp01((ratio12 - 1.50) / 1.30);
    const v1Hz = Math.sqrt(safeF1 * safeF2);
    const v1Q = Math.max(0.80, Math.min(2.0, 2.8 / Math.max(1.2, ratio12)));
    eqV1.setCoefficients(createBiquadCoefficients('peaking', v1Hz, v1Q, sr, -13.5 * sep12 * w));

    // Adaptive upper-mid valley between F2 & F3 (carves 1.7-2.4 kHz cleanly on back/central u/o/a without touching i's F2)
    const ratio23 = safeF3 / safeF2;
    const sep23 = clamp01((ratio23 - 1.25) / 0.65);
    const v2Hz = Math.min(safeF3 * 0.90, Math.sqrt(safeF2 * safeF3) * 1.12);
    const v2Q = Math.max(0.85, Math.min(2.0, 2.5 / Math.max(1.15, ratio23)));
    eqV2.setCoefficients(createBiquadCoefficients('peaking', v2Hz, v2Q, sr, -14.5 * sep23 * w));

    // Subtle sub-F1 shelf on open vowels (a/eo/ae) so low fundamental energy does not close them toward u/o
    const openFactor = clamp01((safeF1 - 420) / 300);
    eqSub.setCoefficients(createBiquadCoefficients('lowshelf', Math.max(160, safeF1 * 0.68), 0.7, sr, -7.5 * openFactor * w));

    if (nasalLpHz !== null) {
      const hz = Math.min(nasalLpHz, sr * 0.45);
      if (!lpState.filter) lpState.filter = new BiquadFilter(createBiquadCoefficients('lowpass', hz, 0.7071, sr));
      else if (Math.abs(hz - lpState.hz) > 1) lpState.filter.setCoefficients(createBiquadCoefficients('lowpass', hz, 0.7071, sr));
      lpState.hz = hz;
    } else {
      lpState.hz = 0;
    }
  };

  let lastF1 = -1;
  let lastF2 = -1;
  let lastF3 = -1;
  let lastW = -1;
  let lastLp = -1;
  let lastDamp = -1;

  for (let i = 0; i < length; i++) {
    if ((i & 15) === 0) {
      const w = wetAt(i);
      let f1 = f.f1;
      let f2 = f.f2;
      let f3 = f.f3;
      let dampEase = 0;
      let nasalLpHz: number | null = null;
      if (o.formantsAt) {
        const at = o.formantsAt((i / sr) * 1000);
        f1 = at.formants.f1;
        f2 = at.formants.f2;
        f3 = at.formants.f3;
        nasalLpHz = at.lowpassHz;
      } else if (offGlideLen > 0 && i >= offGlideFrom) {
        const p = Math.min(1, (i - offGlideFrom) / Math.max(1, offGlideLen));
        const ease = p * p * (3 - 2 * p);
        const to = o.toFormants!;
        f1 = f.f1 + (to.f1 - f.f1) * ease;
        f2 = f.f2 + (to.f2 - f.f2) * ease;
        f3 = f.f3 + (to.f3 - f.f3) * ease;
      }
      if (transition > 0 && i <= transition) {
        const p = i / transition;
        const ease = p * p * (3 - 2 * p);
        if (o.fromFormants) {
          const from = o.fromFormants;
          f1 = from.f1 + (f1 - from.f1) * ease;
          f2 = from.f2 + (f2 - from.f2) * ease;
          f3 = from.f3 + (f3 - from.f3) * ease;
        } else if (o.locusF2 !== undefined) {
          const startF1 = o.locusF1 ?? f1 * 0.75;
          f2 = o.locusF2 + (f2 - o.locusF2) * ease;
          f1 = startF1 + (f1 - startF1) * ease;
          if (o.locusF3 !== undefined) f3 = o.locusF3 + (f3 - o.locusF3) * ease;
        }
      }
      if (endTransition > 0 && i >= endFrom && o.endLocusF2 !== undefined) {
        const p = (i - endFrom) / endTransition;
        const ease = p * p * (3 - 2 * p);
        const targetF1 = o.endLocusF1 ?? f1 * 0.75;
        f2 = f2 + (o.endLocusF2 - f2) * ease;
        f1 = f1 + (targetF1 - f1) * ease;
        if (o.endLocusF3 !== undefined) f3 = f3 + (o.endLocusF3 - f3) * ease;
        if (o.preClosureDamp) dampEase = ease;
      }
      const lpNum = nasalLpHz ?? -1;
      if (
        Math.abs(f1 - lastF1) > 0.5
        || Math.abs(f2 - lastF2) > 0.5
        || Math.abs(f3 - lastF3) > 0.5
        || Math.abs(w - lastW) > 0.002
        || Math.abs(lpNum - lastLp) > 1
        || Math.abs(dampEase - lastDamp) > 0.02
      ) {
        updateChain(f1, f2, f3, w, nasalLpHz, dampEase);
        lastF1 = f1;
        lastF2 = f2;
        lastF3 = f3;
        lastW = w;
        lastLp = lpNum;
        lastDamp = dampEase;
      }
    }
    let v = dry[i];
    if (eqDe0) v = eqDe0.process(v);
    if (eqDe1) v = eqDe1.process(v);
    v = eqSub.process(v);
    v = eqV1.process(v);
    v = eqV2.process(v);
    v = eqF1.process(v);
    v = eqF2.process(v);
    v = eqF3.process(v);
    out[i] = lpState.filter && lpState.hz > 0 ? lpState.filter.process(v) : v;
  }
  return out;
}
