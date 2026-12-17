import { fft, powerSpectrum } from './fft.js';
import { resamplePcm } from './utauPcm.js';

/**
 * Length-preserving pitch shift: time-stretch by `ratio` with WSOLA (n -> n*ratio samples), then
 * band-limited resample by `ratio` (n*ratio -> n). Pitch moves by `ratio`, length stays the same.
 *
 * Replaces AudioUtils.pitchShiftLengthPreserving, which (1) stretched by 1/ratio, so raising the
 * pitch left the output silent after 1/ratio² of its length and lowering it dropped the second
 * half of the source, and (2) used plain overlap-add, whose unaligned grain phases pulled the
 * result off pitch (220 Hz x2 came out near 460 Hz instead of 440 Hz).
 *
 * Ratios within 1% of 1 return a copy.
 */
export function pitchShiftLengthPreservingPcm(input: Float32Array, sampleRate: number, pitchRatio: number): Float32Array {
  if (Math.abs(pitchRatio - 1.0) < 0.01) return input.slice();
  if (!(pitchRatio > 0)) throw new Error(`invalid pitch ratio: ${pitchRatio}`);

  const stretched = wsolaStretch(input, sampleRate, pitchRatio);
  const resampled = resamplePcm(stretched, sampleRate * pitchRatio, sampleRate);
  const output = new Float32Array(input.length);
  const copyLen = Math.min(resampled.length, output.length);
  output.set(resampled.subarray(0, copyLen));
  if (copyLen > 0 && copyLen < output.length) {
    output.fill(resampled[copyLen - 1], copyLen);
  }
  return output;
}

/**
 * WSOLA time stretch. Each output grain is taken from near its nominal input position, shifted
 * by up to ±tolerance to the spot whose waveform best continues the previous grain using
 * normalized cross-correlation (amplitude-invariant, 1-sample fine search). Large stretches
 * (> 1.8x) run in smooth <=1.6x stages so short clips never suffer backwards-snap crackling.
 */
export function wsolaStretch(input: Float32Array, sampleRate: number, stretch: number): Float32Array {
  if (!(stretch > 0)) return input.slice();
  if (Math.abs(stretch - 1) < 1e-4) return input.slice();
  // Multi-stage stretch for large factors (> 1.8x) keeps analysisHop large enough for clean phase continuity.
  if (stretch > 1.8) {
    const stages = Math.ceil(Math.log(stretch) / Math.log(1.6));
    const perStage = Math.pow(stretch, 1 / stages);
    let cur = input;
    for (let s = 0; s < stages; s++) {
      cur = wsolaStretchSingle(cur, sampleRate, perStage);
    }
    const targetLen = Math.max(1, Math.floor(input.length * stretch));
    if (cur.length === targetLen) return cur;
    const trimmed = new Float32Array(targetLen);
    trimmed.set(cur.subarray(0, Math.min(cur.length, targetLen)));
    return trimmed;
  }
  return wsolaStretchSingle(input, sampleRate, stretch);
}

function wsolaStretchSingle(input: Float32Array, sampleRate: number, stretch: number): Float32Array {
  const outLength = Math.max(1, Math.floor(input.length * stretch));
  const grain = Math.max(64, Math.floor(sampleRate * 0.04));
  const synthesisHop = Math.floor(grain / 2);
  const analysisHop = synthesisHop / stretch;
  // ±10 ms covers one full period down to 50 Hz.
  const tolerance = Math.floor(sampleRate * 0.01);
  const lastStart = input.length - grain;

  const out = new Float32Array(outLength + grain);
  const weight = new Float32Array(outLength + grain);
  const win = new Float32Array(grain);
  for (let i = 0; i < grain; i++) win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / grain));

  if (lastStart < 0) {
    // Shorter than one grain: nothing to align, fall back to plain resampling of the length.
    return resamplePcm(input, sampleRate, sampleRate * stretch);
  }

  let prev = 0;
  for (let k = 0; ; k++) {
    const outPos = k * synthesisHop;
    if (outPos >= outLength) break;
    const nominal = Math.round(k * analysisHop);

    let pos = Math.min(nominal, lastStart);
    if (k > 0) {
      // The input that naturally follows the previous grain is the template to match.
      // Normalized cross-correlation (coarse stride-2 + fine 1-sample search) keeps phase locking
      // invariant to amplitude decay/vibrato so grains never pull toward louder off-phase peaks.
      const natural = Math.min(prev + synthesisHop, lastStart);
      const from = Math.max(0, nominal - tolerance);
      const to = Math.min(lastStart, nominal + tolerance);
      let eNatCoarse = 0;
      for (let i = 0; i < synthesisHop; i += 2) {
        const v = input[natural + i];
        eNatCoarse += v * v;
      }
      if (eNatCoarse > 1e-12) {
        let best = -Infinity;
        let bestPos = pos;
        for (let candidate = from; candidate <= to; candidate += 2) {
          let dot = 0;
          let eCand = 0;
          for (let i = 0; i < synthesisHop; i += 2) {
            const a = input[candidate + i];
            const b = input[natural + i];
            dot += a * b;
            eCand += a * a;
          }
          const score = dot / Math.sqrt(eNatCoarse * eCand + 1e-12);
          if (score > best) {
            best = score;
            bestPos = candidate;
          }
        }
        const fFrom = Math.max(from, bestPos - 3);
        const fTo = Math.min(to, bestPos + 3);
        let eNatFine = 0;
        for (let i = 0; i < synthesisHop; i++) {
          const v = input[natural + i];
          eNatFine += v * v;
        }
        best = -Infinity;
        for (let candidate = fFrom; candidate <= fTo; candidate++) {
          let dot = 0;
          let eCand = 0;
          for (let i = 0; i < synthesisHop; i++) {
            const a = input[candidate + i];
            const b = input[natural + i];
            dot += a * b;
            eCand += a * a;
          }
          const score = dot / Math.sqrt(eNatFine * eCand + 1e-12);
          if (score > best) {
            best = score;
            pos = candidate;
          }
        }
      }
    }

    for (let i = 0; i < grain; i++) {
      out[outPos + i] += input[pos + i] * win[i];
      weight[outPos + i] += win[i];
    }
    prev = pos;
  }

  const result = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) result[i] = weight[i] > 1e-8 ? out[i] / weight[i] : (i === 0 ? input[0] : 0);
  return result;
}

/**
 * Computes a smooth log-magnitude spectral envelope (bins 0..fftSize/2) via raised-cosine
 * cepstral liftering, capturing formants and object resonances without tracking pitch harmonics.
 */
export function cepstralLogEnvelope(powerSpec: Float64Array, fftSize: number, lifteringOrder: number): Float64Array {
  const half = fftSize / 2;
  let maxP = 0;
  for (let k = 0; k <= half; k++) if (powerSpec[k] > maxP) maxP = powerSpec[k];
  const floor = maxP * 1e-8 + 1e-18;

  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  for (let k = 0; k <= half; k++) {
    const v = 0.5 * Math.log(Math.max(powerSpec[k], floor));
    re[k] = v;
    if (k > 0 && k < half) re[fftSize - k] = v;
  }

  // Real cepstrum (FFT of a real even sequence is real & symmetric; scale by 1/N).
  fft(re, im);
  const invN = 1 / fftSize;
  re[0] *= invN;
  im.fill(0);
  const L = Math.max(8, Math.min(half - 1, Math.floor(lifteringOrder)));
  for (let q = 1; q < half; q++) {
    if (q < L) {
      const w = 0.5 * (1 + Math.cos((Math.PI * q) / L)) * invN;
      re[q] *= w;
      re[fftSize - q] *= w;
    } else {
      re[q] = 0;
      re[fftSize - q] = 0;
    }
  }
  re[half] = 0;

  fft(re, im);
  const env = new Float64Array(half + 1);
  for (let k = 0; k <= half; k++) env[k] = re[k];
  return env;
}

/**
 * Formant- and timbre-preserving pitch shift: moves pitch by `pitchRatio` while keeping the
 * original smooth spectral envelope (formants / inanimate object resonances) anchored at their
 * original frequencies, preventing "chipmunk" timbre jumps across melody notes.
 */
export function pitchShiftFormantPreservingPcm(
  input: Float32Array,
  sampleRate: number,
  pitchRatio: number,
  f0Hz?: number | null,
): Float32Array {
  if (Math.abs(pitchRatio - 1.0) < 0.01) return input.slice();
  const shifted = pitchShiftLengthPreservingPcm(input, sampleRate, pitchRatio);
  if (input.length < 256) return shifted;

  const fftSize = 2048;
  const half = fftSize / 2;
  const hop = fftSize / 4; // 75% overlap for smooth Hann COLA

  const baseF0 = f0Hz && f0Hz > 50 ? f0Hz : 220;
  const origOrder = Math.max(16, Math.min(72, Math.floor((sampleRate / Math.max(baseF0, 90)) * 0.72)));
  const shiftOrder = Math.max(16, Math.min(72, Math.floor((sampleRate / Math.max(baseF0 * pitchRatio, 90)) * 0.72)));

  const origEnv = cepstralLogEnvelope(powerSpectrum(input, fftSize), fftSize, origOrder);
  const shiftEnv = cepstralLogEnvelope(powerSpectrum(shifted, fftSize), fftSize, shiftOrder);

  // Smooth linear-phase EQ curve restoring the original spectral envelope.
  // On downward shifts (pitchRatio < 1), protect the sub-origF0 region so the new lower fundamental
  // is never attenuated by the original recording's sub-F0 silence. On upward shifts (pitchRatio > 1),
  // origEnv is valid across all formants (including F1), so apply full correction right down to baseF0.
  const maxBoostLog = Math.log(Math.pow(10, pitchRatio < 1 ? 10 / 20 : 16 / 20));
  const maxCutLog = Math.log(Math.pow(10, pitchRatio < 1 ? -12 / 20 : -18 / 20));
  const binHz = sampleRate / fftSize;
  const lowRampStart = pitchRatio < 1 ? baseF0 * 0.95 : baseF0 * 0.5;
  const lowRampEnd = pitchRatio < 1 ? baseF0 * 1.45 : baseF0 * 0.9;
  const validNyquistFrac = pitchRatio < 1 ? Math.max(0.35, 0.78 * pitchRatio) : 0.92;
  const taperStartBin = Math.floor(half * validNyquistFrac * 0.82);
  const taperEndBin = Math.max(taperStartBin + 1, Math.floor(half * validNyquistFrac));

  const gain = new Float64Array(half + 1);
  for (let k = 0; k <= half; k++) {
    const hz = k * binHz;
    let diff = origEnv[k] - shiftEnv[k];
    if (diff > maxBoostLog) diff = maxBoostLog;
    else if (diff < maxCutLog) diff = maxCutLog;
    if (hz < lowRampEnd) {
      const t = hz <= lowRampStart ? 0 : (hz - lowRampStart) / (lowRampEnd - lowRampStart);
      diff *= 0.5 * (1 - Math.cos(Math.PI * t));
    }
    // Fade correction toward 0 near the band limit so shifted-down signals never boost Nyquist noise.
    if (k > taperStartBin) {
      const t = Math.min(1, (k - taperStartBin) / (taperEndBin - taperStartBin));
      diff *= 0.5 * (1 + Math.cos(Math.PI * t));
    }
    gain[k] = Math.exp(diff);
  }
  gain[0] = 1;

  const pad = half;
  const paddedLen = shifted.length + pad * 2;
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
      const srcIdx = pos + i - pad;
      if (srcIdx >= 0 && srcIdx < shifted.length) {
        re[i] = shifted[srcIdx] * win[i];
      }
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
    // Inverse FFT via conjugation.
    for (let i = 0; i < fftSize; i++) im[i] = -im[i];
    fft(re, im);
    for (let i = 0; i < fftSize; i++) {
      const w = win[i];
      outBuf[pos + i] += re[i] * invN * w;
      weightBuf[pos + i] += w * w;
    }
  }

  const out = new Float32Array(shifted.length);
  for (let i = 0; i < shifted.length; i++) {
    const w = weightBuf[i + pad];
    out[i] = w > 1e-6 ? outBuf[i + pad] / w : shifted[i];
  }

  // Match overall RMS to the input so pitch changes never cause loudness jumps.
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < input.length; i++) inSq += input[i] * input[i];
  for (let i = 0; i < out.length; i++) outSq += out[i] * out[i];
  const inRms = Math.sqrt(inSq / Math.max(1, input.length));
  const outRms = Math.sqrt(outSq / Math.max(1, out.length));
  if (inRms > 1e-6 && outRms > 1e-6) {
    const scale = Math.min(4, inRms / outRms);
    for (let i = 0; i < out.length; i++) out[i] *= scale;
  }

  return out;
}
