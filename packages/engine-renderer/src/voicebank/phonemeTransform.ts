import { BiquadFilter, createBiquadCoefficients } from '../biquad.js';
import type { VowelFormants } from '../consonant/types.js';
import { fft, powerSpectrum } from '../fft.js';
import { cepstralLogEnvelope, wsolaStretch } from '../pitchShift.js';
import { SINGLE_PATH_RICHNESS, analyzeVowelTimbre } from './vowel.js';

/**
 * Acoustic derivation transforms for cross-language and partial-bank expansion:
 * reshapes an existing voicebank's own vowel/consonant WAVs into missing target phonemes
 * (e.g. ja -> ko ㅓ/ㅡ/ㄲ/ㅋ, ja/ko -> en ae/er/ih/uh/th/dh/v/l/r/ng) while preserving
 * the original inanimate voicebank's harmonic texture and identity.
 */

export type ConsonantTransformKind =
  | 'tense'
  | 'aspirated'
  | 'lenis'
  | 'dental-fricative'
  | 'voiced-dental'
  | 'labiodental-unvoiced'
  | 'labiodental-voiced'
  | 'postalveolar-voiced'
  | 'sibilant-voiced'
  | 'affricate-ts'
  | 'palatal-fricative'
  | 'lateral'
  | 'rhotic'
  | 'velar-nasal'
  | 'glide-onset';

/** Zero-phase STFT overlap-add filter with an arbitrary smooth per-bin magnitude curve `gain[0..fftSize/2]`. */
function applySpectralCurve(input: Float32Array, gain: Float64Array, fftSize: number): Float32Array {
  if (input.length < 64) return input.slice();
  const half = fftSize / 2;
  const hop = fftSize / 4;
  const pad = half;
  const paddedLen = input.length + pad * 2;
  const outBuf = new Float64Array(paddedLen + fftSize);
  const weightBuf = new Float64Array(paddedLen + fftSize);
  const win = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / fftSize));

  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const invN = 1 / fftSize;

  for (let pos = 0; pos < paddedLen; pos += hop) {
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < fftSize; i++) {
      const idx = pos + i - pad;
      if (idx >= 0 && idx < input.length) re[i] = input[idx] * win[i];
    }
    fft(re, im);
    re[0] *= gain[0];
    im[0] *= gain[0];
    re[half] *= gain[half];
    im[half] *= gain[half];
    for (let k = 1; k < half; k++) {
      const g = gain[k];
      re[k] *= g;
      im[k] *= g;
      re[fftSize - k] *= g;
      im[fftSize - k] *= g;
    }
    for (let i = 0; i < fftSize; i++) im[i] = -im[i];
    fft(re, im);
    for (let i = 0; i < fftSize; i++) {
      const w = win[i];
      outBuf[pos + i] += re[i] * invN * w;
      weightBuf[pos + i] += w * w;
    }
  }

  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const w = weightBuf[i + pad];
    out[i] = w > 1e-6 ? outBuf[i + pad] / w : input[i];
  }

  // Preserve original RMS so derived sources match loudness cleanly.
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < input.length; i++) inSq += input[i] * input[i];
  for (let i = 0; i < out.length; i++) outSq += out[i] * out[i];
  const inRms = Math.sqrt(inSq / Math.max(1, input.length));
  const outRms = Math.sqrt(outSq / Math.max(1, out.length));
  if (inRms > 1e-6 && outRms > 1e-6) {
    const scale = Math.min(3.5, inRms / outRms);
    for (let i = 0; i < out.length; i++) out[i] *= scale;
  }
  return out;
}

const gauss = (hz: number, center: number, sigma: number) => {
  const d = (hz - center) / Math.max(40, sigma);
  return Math.exp(-0.5 * d * d);
};

export interface VowelWarpOptions {
  /** Detected F0 (Hz) of `samples`; enables automatic richness-gated delta/interpolation mode. */
  f0?: number | null;
  /** Estimated speaker/instrument vocal-tract formant scale (0.82..1.22, default 1.0). */
  vtlScale?: number;
  /** Optional second rich vowel buffer (e.g. 'o' for 'eo'<-'a') for 2-vowel cepstral envelope interpolation. */
  targetSamples?: Float32Array;
  /** Detected F0 (Hz) of `targetSamples`. */
  targetF0?: number | null;
  /** Interpolation weight toward `targetSamples` (0..1, default 0.5). */
  blendWeight?: number;
}

const scaleFormantSet = (f: VowelFormants, s: number): VowelFormants =>
  s === 1 ? f : { ...f, f1: f.f1 * s, f2: f.f2 * s, f3: f.f3 * s, f4: f.f4 * s, f5: f.f5 * s };

function smoothLogEnvelope(samples: Float32Array, sampleRate: number, f0: number, fftSize: number): Float64Array {
  const ps = powerSpectrum(samples, fftSize);
  const safeF0 = Math.max(65, Math.min(1000, f0));
  const order = Math.max(12, Math.min(48, Math.floor((sampleRate / Math.max(safeF0, 90)) * 0.55)));
  return cepstralLogEnvelope(ps, fftSize, order);
}

/**
 * Warps a vowel WAV's spectral envelope from `from` formants toward `to` formants (F1-F3).
 *
 * - Automatically detects harmonic richness via `analyzeVowelTimbre`.
 * - For harmonically rich voices/instruments (`richness >= SINGLE_PATH_RICHNESS`) with a detected F0:
 *   uses speaker-scaled VTL formants and cepstral delta envelope transfer (or 2-vowel envelope
 *   interpolation when `targetSamples` is also rich), preserving natural vocal-tract tilt and air.
 * - For sparse/inharmonic inanimate sources (`richness < SINGLE_PATH_RICHNESS`):
 *   keeps the original gentle Gaussian formant shaping.
 */
export function warpVowelFormantsPcm(
  samples: Float32Array,
  sampleRate: number,
  from: VowelFormants,
  to: VowelFormants,
  strength = 0.72,
  options: VowelWarpOptions = {},
): Float32Array {
  if (samples.length < 128 || strength <= 0) return samples.slice();
  const fftSize = 2048;
  const half = fftSize / 2;
  const binHz = sampleRate / fftSize;
  const gain = new Float64Array(half + 1);
  gain[0] = 1;

  const f0 = options.f0;
  const isRich = Boolean(
    f0 && f0 >= 60 && f0 <= 1000
    && analyzeVowelTimbre(samples, sampleRate, f0).richness >= SINGLE_PATH_RICHNESS,
  );
  const vtl = options.vtlScale && Number.isFinite(options.vtlScale)
    ? Math.max(0.82, Math.min(1.22, options.vtlScale))
    : 1;

  if (isRich && f0) {
    const dbPerNat = 20 / Math.LN10;
    const targetF0 = options.targetF0;
    const canInterp = Boolean(
      options.targetSamples
      && options.targetSamples.length >= 256
      && targetF0 && targetF0 >= 60 && targetF0 <= 1000
      && analyzeVowelTimbre(options.targetSamples, sampleRate, targetF0).richness >= SINGLE_PATH_RICHNESS,
    );

    if (canInterp && options.targetSamples && targetF0) {
      // 2-vowel cepstral envelope interpolation: transfer only the smooth F1-F3 delta between
      // two real vowels of the same voicebank, keeping macro tilt & high-frequency air untouched.
      const srcEnv = smoothLogEnvelope(samples, sampleRate, f0, fftSize);
      const dstEnv = smoothLogEnvelope(options.targetSamples, sampleRate, targetF0, fftSize);
      const w = Math.max(0.15, Math.min(0.85, options.blendWeight ?? 0.5));
      for (let k = 1; k <= half; k++) {
        const hz = k * binHz;
        // Taper the delta cleanly above 3.4 kHz and below 160 Hz to keep voice air & chest weight natural.
        const loTap = hz < 160 ? 0 : hz < 260 ? (hz - 160) / 100 : 1;
        const hiTap = hz <= 3400 ? 1 : hz < 4800 ? 1 - (hz - 3400) / 1400 : 0;
        const deltaDb = (dstEnv[k] - srcEnv[k]) * dbPerNat * w * loTap * hiTap;
        gain[k] = Math.pow(10, Math.max(-9, Math.min(9, deltaDb)) / 20);
      }
      return applySpectralCurve(samples, gain, fftSize);
    }

    // Single-source rich delta warp: scale nominal formants by estimated VTL and apply a gentler,
    // envelope-aware delta capped at +-9 dB so idiosyncratic voice peaks are never harshly boosted.
    const sf = scaleFormantSet(from, vtl);
    const df = scaleFormantSet(to, vtl);
    const srcEnv = smoothLogEnvelope(samples, sampleRate, f0, fftSize);
    let sumEnv = 0;
    let cntEnv = 0;
    const loB = Math.max(1, Math.floor(250 / binHz));
    const hiB = Math.min(half, Math.ceil(3400 / binHz));
    for (let k = loB; k <= hiB; k++) {
      sumEnv += srcEnv[k];
      cntEnv++;
    }
    const meanEnvDb = (cntEnv > 0 ? sumEnv / cntEnv : 0) * dbPerNat;
    const srcF = [sf.f1, sf.f2, sf.f3];
    const dstF = [df.f1, df.f2, df.f3];
    const weights = [0.95, 1.0, 0.7];
    for (let k = 1; k <= half; k++) {
      const hz = k * binHz;
      const envDb = srcEnv[k] * dbPerNat;
      let db = 0;
      for (let m = 0; m < 3; m++) {
        if (Math.abs(srcF[m] - dstF[m]) < 35) continue;
        const srcSigma = Math.max(85, srcF[m] * 0.20);
        const dstSigma = Math.max(85, dstF[m] * 0.20);
        // Only cut the old formant peak strongly when it actually protrudes above the source's mean envelope.
        const excess = Math.max(0.35, Math.min(1.25, (envDb - meanEnvDb + 4) / 10));
        db -= 6.0 * weights[m] * strength * excess * gauss(hz, srcF[m], srcSigma);
        db += 7.0 * weights[m] * strength * gauss(hz, dstF[m], dstSigma);
      }
      db = Math.max(-9, Math.min(9, db));
      gain[k] = Math.pow(10, db / 20);
    }
    return applySpectralCurve(samples, gain, fftSize);
  }

  // Sparse / inharmonic fallback: original gentle Gaussian formant shaping.
  const srcF = [from.f1, from.f2, from.f3];
  const dstF = [to.f1, to.f2, to.f3];
  const weights = [1.0, 1.0, 0.75];

  for (let k = 1; k <= half; k++) {
    const hz = k * binHz;
    let db = 0;
    for (let m = 0; m < 3; m++) {
      if (Math.abs(srcF[m] - dstF[m]) < 35) continue;
      const srcSigma = Math.max(95, srcF[m] * 0.22);
      const dstSigma = Math.max(95, dstF[m] * 0.22);
      db -= 7.0 * weights[m] * strength * gauss(hz, srcF[m], srcSigma);
      db += 8.0 * weights[m] * strength * gauss(hz, dstF[m], dstSigma);
    }
    db = Math.max(-11, Math.min(11, db));
    gain[k] = Math.pow(10, db / 20);
  }
  return applySpectralCurve(samples, gain, fftSize);
}

/**
 * Estimates a conservative speaker/instrument vocal-tract formant scale (0.82..1.22) from
 * extracted direct vowels that pass harmonic richness and F0 checks. Returns 1.0 whenever fewer
 * than two vowels agree reliably (safe fallback for bells, chimes, noise, or single-source banks).
 */
export function estimateVocalTractScale(
  entries: ReadonlyArray<{ samples: Float32Array; sampleRate: number; f0: number | null; nominal: VowelFormants }>,
): number {
  const ratios: number[] = [];
  const fftSize = 2048;
  for (const item of entries) {
    if (!item.f0 || item.f0 < 60 || item.f0 > 1000 || item.samples.length < 256) continue;
    if (analyzeVowelTimbre(item.samples, item.sampleRate, item.f0).richness < SINGLE_PATH_RICHNESS) continue;
    const env = smoothLogEnvelope(item.samples, item.sampleRate, item.f0, fftSize);
    const binHz = item.sampleRate / fftSize;
    const findPeakNear = (centerHz: number): number | null => {
      const lo = Math.max(2, Math.floor((centerHz * 0.72) / binHz));
      const hi = Math.min(env.length - 2, Math.ceil((centerHz * 1.28) / binHz));
      let bestK = -1;
      let bestV = -Infinity;
      for (let k = lo; k <= hi; k++) {
        if (env[k] >= env[k - 1] && env[k] >= env[k + 1] && env[k] > bestV) {
          bestV = env[k];
          bestK = k;
        }
      }
      return bestK > 0 ? bestK * binHz : null;
    };
    const p1 = findPeakNear(item.nominal.f1);
    const p2 = findPeakNear(item.nominal.f2);
    if (p1 && p2) {
      const r = Math.sqrt((p1 / item.nominal.f1) * (p2 / item.nominal.f2));
      if (Number.isFinite(r) && r >= 0.76 && r <= 1.30) ratios.push(r);
    }
  }
  if (ratios.length < 2) return 1;
  const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
  const variance = ratios.reduce((a, b) => a + (b - mean) * (b - mean), 0) / ratios.length;
  if (Math.sqrt(variance) > 0.14) return 1;
  return Math.max(0.82, Math.min(1.22, mean));
}

export interface GlideMorphOptions {
  f0?: number | null;
  targetSamples?: Float32Array;
  targetF0?: number | null;
}

function rmsOfBuf(x: Float32Array): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, x.length));
}

/**
 * Derives a smooth 2-vowel glide onset (e.g. w <- u->a, y <- i->a) when BOTH source vowels are
 * harmonically rich (`richness >= SINGLE_PATH_RICHNESS`), pitched, and long enough to morph cleanly.
 * Returns null for sparse/inharmonic/unpitched materials so the caller falls back to `deriveConsonantPcm`.
 */
export function buildGlideOnsetMorph(
  srcSamples: Float32Array,
  sampleRate: number,
  options: GlideMorphOptions,
): Float32Array | null {
  const { f0, targetSamples, targetF0 } = options;
  const targetLen = Math.round(sampleRate * 0.085);
  if (
    !targetSamples
    || !f0 || f0 < 60 || f0 > 1000
    || !targetF0 || targetF0 < 60 || targetF0 > 1000
    || srcSamples.length < Math.round(sampleRate * 0.09)
    || targetSamples.length < Math.round(sampleRate * 0.09)
  ) {
    return null;
  }
  if (
    analyzeVowelTimbre(srcSamples, sampleRate, f0).richness < SINGLE_PATH_RICHNESS
    || analyzeVowelTimbre(targetSamples, sampleRate, targetF0).richness < SINGLE_PATH_RICHNESS
  ) {
    return null;
  }

  const maxLag = Math.min(Math.round(sampleRate / Math.max(65, f0)), Math.round(sampleRate * 0.016));
  const srcStart = Math.max(0, Math.floor((srcSamples.length - targetLen) * 0.25));
  const dstStart = Math.max(0, Math.floor((targetSamples.length - targetLen - maxLag) * 0.25));
  if (srcStart + targetLen > srcSamples.length || dstStart + targetLen + maxLag > targetSamples.length) {
    return null;
  }

  const src = srcSamples.subarray(srcStart, srcStart + targetLen);
  const srcRms = rmsOfBuf(src);
  const dstRef = targetSamples.subarray(dstStart, dstStart + targetLen);
  const dstRms = rmsOfBuf(dstRef);
  if (srcRms < 1e-6 || dstRms < 1e-6) return null;
  const dstGain = Math.min(4, srcRms / dstRms);

  // Phase-align target window to the source glide over 1.5 pitch periods inside the morph core.
  const alignStart = Math.floor(targetLen * 0.25);
  const alignWin = Math.min(targetLen - alignStart, Math.max(32, Math.round((sampleRate / Math.max(65, f0)) * 1.5)));
  let bestLag = 0;
  let bestScore = -Infinity;
  let eA = 0;
  for (let k = 0; k < alignWin; k += 2) {
    const a = src[alignStart + k];
    eA += a * a;
  }
  if (eA > 1e-12) {
    for (let lag = 0; lag <= maxLag; lag++) {
      let dot = 0;
      let eB = 0;
      for (let k = 0; k < alignWin; k += 2) {
        const a = src[alignStart + k];
        const b = targetSamples[dstStart + lag + alignStart + k];
        dot += a * b;
        eB += b * b;
      }
      const score = dot / Math.sqrt(eA * eB + 1e-12);
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }
  }
  const rho = Math.max(0, Math.min(1, bestScore));

  // Hold the rounded/palatal vowel briefly (0..22%), then glide smoothly toward the open vowel (22..95%).
  const out = new Float32Array(targetLen);
  const morphFrom = Math.floor(targetLen * 0.22);
  const morphTo = Math.floor(targetLen * 0.95);
  const morphSpan = Math.max(1, morphTo - morphFrom);
  for (let i = 0; i < targetLen; i++) {
    const aVal = src[i];
    const bVal = targetSamples[dstStart + bestLag + i] * dstGain;
    if (i <= morphFrom) {
      out[i] = aVal;
    } else if (i >= morphTo) {
      out[i] = bVal;
    } else {
      const p = (i - morphFrom) / morphSpan;
      const ease = p * p * (3 - 2 * p);
      const wa = Math.cos((ease * Math.PI) / 2);
      const wb = Math.sin((ease * Math.PI) / 2);
      const norm = Math.sqrt(wa * wa + wb * wb + 2 * wa * wb * rho);
      out[i] = (aVal * wa + bVal * wb) / norm;
    }
  }

  const rise = Math.min(Math.round(sampleRate * 0.012), Math.floor(targetLen / 3));
  const fall = Math.min(Math.round(sampleRate * 0.010), Math.floor(targetLen / 3));
  for (let i = 0; i < rise; i++) out[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / rise));
  for (let i = 0; i < fall; i++) out[targetLen - 1 - i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fall));
  return out;
}

/**
 * Derives a missing consonant WAV from the closest original consonant (or vowel onset for w/y)
 * using lightweight spectral & envelope shaping so the derived consonant keeps the original
 * voicebank's texture instead of sounding like a blank synthesizer.
 */
export function deriveConsonantPcm(
  samples: Float32Array,
  sampleRate: number,
  kind: ConsonantTransformKind,
): Float32Array {
  if (samples.length < 64) return samples.slice();

  if (kind === 'glide-onset') {
    const targetLen = Math.min(samples.length, Math.round(sampleRate * 0.09));
    const start = Math.max(0, Math.floor((samples.length - targetLen) * 0.25));
    const out = samples.slice(start, start + targetLen);
    const rise = Math.min(Math.round(sampleRate * 0.018), Math.floor(out.length / 3));
    const fall = Math.min(Math.round(sampleRate * 0.015), Math.floor(out.length / 3));
    for (let i = 0; i < rise; i++) out[i] *= i / rise;
    for (let i = 0; i < fall; i++) out[out.length - 1 - i] *= i / fall;
    return out;
  }

  let working: Float32Array = samples;
  if (kind === 'tense') {
    // Tighten tail slightly and emphasize initial crisp attack.
    const keep = Math.max(Math.round(sampleRate * 0.03), Math.round(samples.length * 0.85));
    working = samples.slice(0, keep);
  } else if (kind === 'aspirated' && samples.length >= Math.round(sampleRate * 0.035)) {
    working = wsolaStretch(samples, sampleRate, 1.22);
  }

  // Minimum-phase biquad filter chains preserve crisp plosive/affricate/tense attacks with zero
  // STFT pre-ringing while delivering the same acoustic place/manner spectral shaping.
  const bq = (type: 'highpass' | 'lowpass' | 'peaking' | 'lowshelf' | 'highshelf', freq: number, q: number, gainDb = 0) =>
    new BiquadFilter(createBiquadCoefficients(type, Math.min(sampleRate * 0.45, Math.max(20, freq)), q, sampleRate, gainDb));

  const filters: BiquadFilter[] = [];
  switch (kind) {
    case 'tense':
      filters.push(bq('lowshelf', 400, 0.7, -2.5), bq('peaking', 3600, 0.9, 2.8));
      break;
    case 'aspirated':
      filters.push(bq('lowshelf', 350, 0.7, -3.5), bq('peaking', 2800, 0.9, 3.2));
      break;
    case 'lenis':
      filters.push(bq('highshelf', 4500, 0.7, -3.8), bq('peaking', 900, 0.9, 1.2));
      break;
    case 'dental-fricative':
      // Soften sharp sibilant 5-9 kHz into gentle broadband dental friction (th).
      filters.push(bq('lowshelf', 700, 0.7, -4.0), bq('peaking', 2600, 1.0, 3.2), bq('peaking', 6500, 1.2, -9.5));
      break;
    case 'voiced-dental':
      filters.push(bq('peaking', 320, 1.0, 2.5), bq('peaking', 2400, 1.0, 2.2), bq('peaking', 6200, 1.2, -8.0));
      break;
    case 'labiodental-unvoiced':
      filters.push(bq('lowshelf', 800, 0.7, -7.5), bq('peaking', 3800, 0.85, 3.2));
      break;
    case 'labiodental-voiced':
      filters.push(bq('peaking', 280, 1.0, 2.5), bq('peaking', 3400, 0.9, 2.5), bq('peaking', 7500, 1.2, -4.5));
      break;
    case 'postalveolar-voiced':
      filters.push(bq('peaking', 300, 1.0, 2.2), bq('peaking', 3000, 1.2, 4.2), bq('peaking', 7200, 1.2, -5.5));
      break;
    case 'sibilant-voiced':
      filters.push(bq('peaking', 280, 1.0, 3.0), bq('peaking', 5200, 1.2, 2.5));
      break;
    case 'affricate-ts':
      filters.push(bq('lowshelf', 600, 0.7, -4.0), bq('peaking', 5600, 1.1, 2.8));
      break;
    case 'palatal-fricative':
      filters.push(bq('lowshelf', 900, 0.7, -6.0), bq('peaking', 3600, 1.2, 4.2));
      break;
    case 'lateral':
      filters.push(bq('peaking', 380, 1.0, 3.0), bq('peaking', 1200, 1.1, 1.5), bq('highshelf', 2800, 0.7, -6.5));
      break;
    case 'rhotic':
      // Lower F3 emphasis (1.5-2.0 kHz) characteristic of English /r/.
      filters.push(bq('peaking', 1700, 1.8, 5.2), bq('highshelf', 4000, 0.7, -6.0));
      break;
    case 'velar-nasal':
      filters.push(bq('peaking', 280, 1.0, 3.5), bq('highshelf', 1400, 0.7, -8.5));
      break;
  }

  const out = new Float32Array(working.length);
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < working.length; i++) {
    let v = working[i];
    inSq += v * v;
    for (let f = 0; f < filters.length; f++) v = filters[f].process(v);
    out[i] = v;
    outSq += v * v;
  }
  const inRms = Math.sqrt(inSq / Math.max(1, working.length));
  const outRms = Math.sqrt(outSq / Math.max(1, out.length));
  if (inRms > 1e-6 && outRms > 1e-6) {
    const scale = Math.min(3.5, inRms / outRms);
    for (let i = 0; i < out.length; i++) out[i] *= scale;
  }
  const fade = Math.min(Math.round(sampleRate * 0.003), Math.floor(out.length / 4));
  for (let i = 0; i < fade; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / fade));
    out[i] *= w;
    out[out.length - 1 - i] *= w;
  }
  return out;
}
