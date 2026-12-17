import { BiquadFilter, createBiquadCoefficients } from '../biquad.js';
import type { VowelFormants } from '../consonant/types.js';
import { fft } from '../fft.js';
import { wsolaStretch } from '../pitchShift.js';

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

/**
 * Warps a vowel WAV's spectral envelope from `from` formants toward `to` formants (F1-F3)
 * without adding synthetic glottal pulses, preserving the original inanimate timbre even at low clarity.
 */
export function warpVowelFormantsPcm(
  samples: Float32Array,
  sampleRate: number,
  from: VowelFormants,
  to: VowelFormants,
  strength = 0.72,
): Float32Array {
  if (samples.length < 128 || strength <= 0) return samples.slice();
  const fftSize = 2048;
  const half = fftSize / 2;
  const binHz = sampleRate / fftSize;
  const gain = new Float64Array(half + 1);
  gain[0] = 1;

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
