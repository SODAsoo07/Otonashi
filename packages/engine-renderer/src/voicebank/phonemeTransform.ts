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

  const fftSize = 1024;
  const half = fftSize / 2;
  const binHz = sampleRate / fftSize;
  const gain = new Float64Array(half + 1);
  gain[0] = 1;

  for (let k = 1; k <= half; k++) {
    const hz = k * binHz;
    let db = 0;
    switch (kind) {
      case 'tense':
        db = hz > 1800 && hz < 6500 ? 2.5 : hz < 400 ? -2.0 : 0;
        break;
      case 'aspirated':
        db = 3.0 * gauss(hz, 2800, 1200) - (hz < 350 ? 3.0 : 0);
        break;
      case 'lenis':
        db = hz > 4500 ? -3.5 : 1.0 * gauss(hz, 900, 500);
        break;
      case 'dental-fricative':
        // Soften sharp sibilant 5-9 kHz into gentle broadband dental friction (th).
        db = -9.5 * gauss(hz, 6500, 1800) + 3.0 * gauss(hz, 2600, 1100) - (hz < 700 ? 4.0 : 0);
        break;
      case 'voiced-dental':
        db = 2.5 * gauss(hz, 320, 220) + 2.0 * gauss(hz, 2400, 1000) - 8.0 * gauss(hz, 6200, 1800);
        break;
      case 'labiodental-unvoiced':
        db = (hz < 800 ? -7.5 : 0) + 3.0 * gauss(hz, 3800, 1800);
        break;
      case 'labiodental-voiced':
        db = 2.5 * gauss(hz, 280, 180) + 3.0 * gauss(hz, 3400, 1500) - 4.0 * gauss(hz, 7500, 1800);
        break;
      case 'postalveolar-voiced':
        db = 4.0 * gauss(hz, 3000, 950) + 2.0 * gauss(hz, 300, 180) - 5.5 * gauss(hz, 7200, 1600);
        break;
      case 'sibilant-voiced':
        db = 3.0 * gauss(hz, 280, 160) + 2.0 * gauss(hz, 5200, 1400);
        break;
      case 'affricate-ts':
        db = 2.5 * gauss(hz, 5600, 1600) - (hz < 600 ? 4.0 : 0);
        break;
      case 'palatal-fricative':
        db = 4.0 * gauss(hz, 3600, 1100) - (hz < 900 ? 6.0 : 0);
        break;
      case 'lateral':
        db = 3.0 * gauss(hz, 380, 220) + 1.5 * gauss(hz, 1200, 450) - (hz > 2800 ? 6.5 : 0);
        break;
      case 'rhotic':
        // Lower F3 emphasis (1.5-2.0 kHz) characteristic of English /r/.
        db = 5.0 * gauss(hz, 1700, 420) - (hz > 4000 ? 6.0 : 0);
        break;
      case 'velar-nasal':
        db = 3.5 * gauss(hz, 280, 180) - (hz > 1400 ? 8.5 : 0);
        break;
    }
    gain[k] = Math.pow(10, Math.max(-12, Math.min(9, db)) / 20);
  }

  const out = applySpectralCurve(working, gain, fftSize);
  const fade = Math.min(Math.round(sampleRate * 0.003), Math.floor(out.length / 4));
  for (let i = 0; i < fade; i++) {
    const w = i / fade;
    out[i] *= w;
    out[out.length - 1 - i] *= w;
  }
  return out;
}
