import { detectYinPitch } from './pitch.js';

/**
 * Lightweight UTAU-style TD-PSOLA (Time-Domain Pitch-Synchronous Overlap-Add) resampler.
 *
 * Extracts sub-sample phase-locked pitch marks (epochs) at the source's true pitch, then places
 * un-resampled 2-period Hann-windowed grains at target intervals `sr / targetF0(t)`.
 * Because the grain waveforms themselves are never stretched or resampled, formants stay
 * anchored at their original frequencies across wide pitch jumps (+9..+12 semitones), while
 * supporting continuous pitch curves (natural UTAU portamento) and seamless ping-pong sustain.
 */

export interface PsolaAnalysis {
  /** Sub-sample (fractional) pitch mark positions in `samples`. */
  marks: number[];
  sourcePeriod: number;
  meanCorrelation: number;
  /** Lowest single-period normalized correlation across all extracted marks. */
  minCorrelation: number;
  /** Maximum |period_i - sourcePeriod| / sourcePeriod across consecutive marks. */
  maxJitterRatio: number;
}

/**
 * Extracts sub-sample phase-locked pitch marks across `samples` using gentle low-pass epoch
 * tracking locked to a fixed anchor template (preventing cumulative integer-rounding drift)
 * with parabolic sub-sample refinement.
 */
export function extractPitchMarks(
  samples: Float32Array,
  sampleRate: number,
  sourceF0: number,
): PsolaAnalysis | null {
  if (!(sourceF0 >= 50 && sourceF0 <= 1200)) return null;

  // Verify the waveform's actual period near `sourceF0` so slightly off-pitch or unpitched-fallback
  // vowels still phase-lock cleanly without periodic beating against `sourceF0`.
  const verifiedF0 = detectYinPitch(samples, sampleRate, {
    minHz: Math.max(50, sourceF0 * 0.65),
    maxHz: Math.min(1200, sourceF0 * 1.55),
    threshold: 0.25,
  });
  const actualF0 = verifiedF0 && Math.abs(verifiedF0 - sourceF0) / sourceF0 < 0.35 ? verifiedF0 : sourceF0;
  const period = sampleRate / actualF0;
  const intPeriod = Math.round(period);
  if (intPeriod < 16 || samples.length < intPeriod * 3) return null;

  // Gentle 1-pole low-pass at 2.4 * actualF0 stabilizes epoch locking against high-frequency jitter
  // while the synthesis itself always reads from the untouched original `samples`.
  const lpCutoff = Math.min(sampleRate * 0.35, Math.max(400, actualF0 * 2.4));
  const alpha = 1 - Math.exp((-2 * Math.PI * lpCutoff) / sampleRate);
  const lp = new Float32Array(samples.length);
  let state = 0;
  for (let i = 0; i < samples.length; i++) {
    state += alpha * (samples[i] - state);
    lp[i] = state;
  }

  // Pick consistent polarity (whichever peak polarity is sharper in the first 2 periods).
  const firstFrom = intPeriod;
  const firstTo = Math.min(samples.length - intPeriod - 2, intPeriod * 2);
  if (firstTo <= firstFrom) return null;

  let maxPos = -Infinity;
  let posIdx = firstFrom;
  let maxNeg = Infinity;
  let negIdx = firstFrom;
  for (let i = firstFrom; i <= firstTo; i++) {
    if (lp[i] > maxPos) {
      maxPos = lp[i];
      posIdx = i;
    }
    if (lp[i] < maxNeg) {
      maxNeg = lp[i];
      negIdx = i;
    }
  }
  const polarity = Math.abs(maxNeg) > Math.abs(maxPos) * 1.15 ? -1 : 1;
  const firstInt = polarity > 0 ? posIdx : negIdx;

  // Fixed anchor template centered on `firstInt` keeps every subsequent mark pinned to the exact
  // same waveform phase (eliminating cumulative `round(T) - T` phase drift & amplitude tremolo).
  const halfT = Math.max(8, Math.floor(intPeriod / 2));
  const tmplLen = halfT * 2 + 1;
  const anchor = new Float32Array(tmplLen);
  let eAnchor = 0;
  for (let k = -halfT; k <= halfT; k++) {
    const v = lp[firstInt + k];
    anchor[k + halfT] = v;
    eAnchor += v * v;
  }
  if (eAnchor <= 1e-12) return null;

  const marks: number[] = [firstInt];
  const searchRadius = Math.max(4, Math.round(period * 0.16));
  const maxEnd = samples.length - intPeriod - 2;

  let corrSum = 0;
  let corrCount = 0;
  let minCorrelation = Infinity;
  let maxJitter = 0;

  const corrAt = (c: number, stride: number): number => {
    let dot = 0;
    let eCand = 0;
    let eRef = 0;
    for (let k = -halfT; k <= halfT; k += stride) {
      const a = anchor[k + halfT];
      const b = lp[c + k];
      dot += a * b;
      eCand += b * b;
      eRef += a * a;
    }
    return dot / Math.sqrt(eRef * eCand + 1e-12);
  };

  let curFloat = firstInt;
  while (true) {
    const nomFloat = curFloat + period;
    const nom = Math.round(nomFloat);
    if (nom > maxEnd) break;
    const lo = Math.max(Math.round(curFloat + period * 0.72), nom - searchRadius);
    const hi = Math.min(maxEnd, nom + searchRadius);
    if (hi < lo) break;

    let bestPos = nom;
    let bestScore = -Infinity;
    for (let c = lo; c <= hi; c++) {
      const corr = corrAt(c, 2);
      const distPenalty = Math.abs(c - nomFloat) / (searchRadius * 24);
      const score = corr - distPenalty;
      if (score > bestScore) {
        bestScore = score;
        bestPos = c;
      }
    }

    // Refine within ±2 samples on full-rate stride 1 + 3-point parabolic sub-sample interpolation.
    const rLo = Math.max(lo, bestPos - 2);
    const rHi = Math.min(hi, bestPos + 2);
    let bestCorr = -Infinity;
    for (let c = rLo; c <= rHi; c++) {
      const corr = corrAt(c, 1);
      if (corr > bestCorr) {
        bestCorr = corr;
        bestPos = c;
      }
    }

    let refinedPos = bestPos;
    if (bestPos > lo && bestPos < hi) {
      const c0 = corrAt(bestPos - 1, 1);
      const c1 = bestCorr;
      const c2 = corrAt(bestPos + 1, 1);
      const denom = 2 * (2 * c1 - c0 - c2);
      if (Math.abs(denom) > 1e-12) {
        const delta = Math.max(-0.5, Math.min(0.5, (c2 - c0) / denom));
        refinedPos = bestPos + delta;
      }
    }

    marks.push(refinedPos);
    corrSum += bestCorr;
    corrCount += 1;
    if (bestCorr < minCorrelation) minCorrelation = bestCorr;
    const jitter = Math.abs((refinedPos - curFloat) - period);
    if (jitter > maxJitter) maxJitter = jitter;
    curFloat = refinedPos;
  }

  if (marks.length < 3 || corrCount === 0) return null;
  const meanCorrelation = corrSum / corrCount;
  // Reject unpitched noise / clicks so the caller falls back cleanly.
  if (meanCorrelation < 0.45) return null;

  return {
    marks,
    sourcePeriod: period,
    meanCorrelation,
    minCorrelation: Number.isFinite(minCorrelation) ? minCorrelation : 0,
    maxJitterRatio: maxJitter / Math.max(1, period),
  };
}

/**
 * Synthesizes `outLength` samples from `samples` via TD-PSOLA along a continuous target pitch
 * curve `targetF0At(sampleIdx)`, traversing source pitch marks in a seamless ping-pong path
 * (zero loop wrap discontinuity) while keeping all formants fixed at their original frequencies.
 *
 * Returns `null` if the source is unpitched / too short for pitch-synchronous synthesis.
 */
export function psolaSynthesize(
  samples: Float32Array,
  sampleRate: number,
  sourceF0: number,
  outLength: number,
  targetF0At: (sampleIdx: number) => number,
): Float32Array | null {
  if (outLength <= 0) return new Float32Array(0);
  const analysis = extractPitchMarks(samples, sampleRate, sourceF0);
  // Require tight, slip-free pitch-mark locking: inharmonic or phase-drifting vowels whose
  // epochs slip against the anchor template produce croaking/gurgling under TD-PSOLA and sound
  // much cleaner on the caller's formant-preserving STFT fallback.
  if (
    !analysis
    || analysis.meanCorrelation < 0.86
    || analysis.minCorrelation < 0.55
    || analysis.maxJitterRatio > 0.08
  ) {
    return null;
  }

  const { marks, sourcePeriod } = analysis;
  const srcT = Math.max(16, Math.round(sourcePeriod));
  const out = new Float32Array(outLength);
  const weight = new Float32Array(outLength);

  // Measure input RMS over the mark span so output loudness matches input cleanly.
  const mFirst = Math.max(0, Math.floor(marks[0]));
  const mLast = Math.min(samples.length, Math.ceil(marks[marks.length - 1]));
  let inSq = 0;
  for (let i = mFirst; i < mLast; i++) inSq += samples[i] * samples[i];
  const inRms = Math.sqrt(inSq / Math.max(1, mLast - mFirst));

  // Ping-pong index across `marks`: 0, 1, ..., M-1, M-2, ..., 1, 0, ... (zero wrap seam!).
  const M = marks.length;
  const cycleLen = M > 1 ? 2 * (M - 1) : 1;
  const markAtStep = (step: number): number => {
    if (M <= 1) return marks[0];
    const m = step % cycleLen;
    return marks[m < M ? m : cycleLen - m];
  };

  // Precompute Hann window for standard 2 * srcT grain (used on all upward/equal shifts).
  const baseHalf = srcT;
  const baseWinLen = baseHalf * 2 + 1;
  const baseWin = new Float32Array(baseWinLen);
  for (let j = 0; j < baseWinLen; j++) {
    baseWin[j] = 0.5 * (1 - Math.cos((2 * Math.PI * j) / (baseWinLen - 1)));
  }

  let synPos = 0;
  let step = 0;
  while (synPos < outLength + baseHalf) {
    const f0 = Math.max(50, Math.min(1600, targetF0At(Math.min(outLength - 1, Math.max(0, Math.round(synPos))))));
    const synPeriod = sampleRate / f0;
    const mark = markAtStep(step);

    // Keep grain width at exact 2 * srcT (original pitch period) so formants never shift.
    // On downward shifts (synPeriod > srcT), widen slightly up to min(synPeriod, available margin)
    // so adjacent Hann windows stay overlapped without gaps while still never resampling `samples`.
    const maxAvail = Math.max(0, Math.floor(Math.min(mark - 1, samples.length - 2 - mark)));
    const halfW = synPeriod > srcT
      ? Math.min(maxAvail, Math.round(Math.min(synPeriod * 0.9, srcT * 1.35)))
      : Math.min(maxAvail, baseHalf);

    const center = Math.floor(synPos);
    const synFrac = synPos - center;
    // Combine fractional source mark position with fractional synthesis position for exact phase lock.
    const readOrigin = mark - halfW - synFrac;
    const readBaseInt = Math.floor(readOrigin);
    const rf = readOrigin - readBaseInt;
    const oneMinusRf = 1 - rf;

    if (halfW === baseHalf) {
      const densityGain = Math.min(1.5, synPeriod / srcT);
      const startOut = center - baseHalf;
      const jFrom = Math.max(0, -startOut);
      const jTo = Math.min(baseWinLen - 1, outLength - 1 - startOut);
      for (let j = jFrom; j <= jTo; j++) {
        const w = baseWin[j];
        const sIdx = readBaseInt + j;
        const sVal = sIdx >= 0 && sIdx + 1 < samples.length
          ? samples[sIdx] * oneMinusRf + samples[sIdx + 1] * rf
          : samples[Math.max(0, Math.min(samples.length - 1, sIdx))];
        out[startOut + j] += sVal * w * densityGain;
        weight[startOut + j] += w * densityGain;
      }
    } else if (halfW >= 8) {
      const winLen = halfW * 2 + 1;
      const invSpan = (2 * Math.PI) / (winLen - 1);
      const densityGain = Math.min(1.5, synPeriod / halfW);
      const startOut = center - halfW;
      const jFrom = Math.max(0, -startOut);
      const jTo = Math.min(winLen - 1, outLength - 1 - startOut);
      for (let j = jFrom; j <= jTo; j++) {
        const w = 0.5 * (1 - Math.cos(j * invSpan));
        const sIdx = readBaseInt + j;
        const sVal = sIdx >= 0 && sIdx + 1 < samples.length
          ? samples[sIdx] * oneMinusRf + samples[sIdx + 1] * rf
          : samples[Math.max(0, Math.min(samples.length - 1, sIdx))];
        out[startOut + j] += sVal * w * densityGain;
        weight[startOut + j] += w * densityGain;
      }
    }

    synPos += synPeriod;
    step += 1;
  }

  // Full-buffer smooth COLA normalization eliminates overlap-density ripple at non-integer pitch
  // ratios (+2/+4/+5/+7/+9 st), portamento glides, and slight real-voice mark jitter.
  for (let i = 0; i < outLength; i++) {
    if (weight[i] > 0.08) {
      out[i] /= weight[i];
    }
  }

  // Match overall steady RMS to input RMS so every melody pitch sits at consistent loudness.
  const margin = Math.min(Math.round(sampleRate * 0.02), Math.floor(outLength / 5));
  let outSq = 0;
  for (let i = margin; i < outLength - margin; i++) outSq += out[i] * out[i];
  const outRms = Math.sqrt(outSq / Math.max(1, outLength - margin * 2));
  if (inRms > 1e-6 && outRms > 1e-6) {
    const scale = Math.min(3, Math.max(0.33, inRms / outRms));
    for (let i = 0; i < outLength; i++) out[i] *= scale;
  }

  return out;
}

/**
 * Time-aligned, length-preserving TD-PSOLA pitch shift for preparing voicebank sources.
 * Unlike ping-pong `psolaSynthesize`, each synthesis epoch reads from the source pitch mark
 * closest to the same timeline position `synPos`, preserving the original time-varying decay
 * and attack envelope while keeping formants anchored at their original frequencies.
 *
 * Returns `null` when the source is unpitched, too short, or outside the clean PSOLA ratio range,
 * allowing callers to fall back to WSOLA/cepstral shifting.
 */
export function psolaPitchShift(
  samples: Float32Array,
  sampleRate: number,
  sourceF0: number,
  targetF0: number,
): Float32Array | null {
  if (!(sourceF0 >= 50 && sourceF0 <= 1200) || !(targetF0 >= 50 && targetF0 <= 1400)) return null;
  const ratio = targetF0 / sourceF0;
  if (Math.abs(ratio - 1) < 0.01) return samples.slice();
  if (ratio < 0.5 || ratio > 2.2) return null;

  const analysis = extractPitchMarks(samples, sampleRate, sourceF0);
  if (
    !analysis
    || analysis.meanCorrelation < 0.82
    || analysis.minCorrelation < 0.50
    || analysis.maxJitterRatio > 0.08
  ) {
    return null;
  }

  const { marks, sourcePeriod } = analysis;
  const outLength = samples.length;
  const srcT = Math.max(16, Math.round(sourcePeriod));
  const synPeriod = sampleRate / targetF0;
  const out = new Float32Array(outLength);
  const weight = new Float32Array(outLength);

  // Use 2 * srcT Hann window on upward shifts (exact formant preservation) and gently widen up to
  // 1.35 * srcT on downward shifts so consecutive grains keep smooth overlap without amplitude dips.
  const baseHalf = synPeriod > srcT
    ? Math.round(Math.min(synPeriod * 0.95, srcT * 1.35))
    : srcT;
  const baseWinLen = baseHalf * 2 + 1;
  const baseWin = new Float32Array(baseWinLen);
  for (let j = 0; j < baseWinLen; j++) {
    baseWin[j] = 0.5 * (1 - Math.cos((2 * Math.PI * j) / (baseWinLen - 1)));
  }

  let markCursor = 0;
  let synPos = marks[0] % synPeriod;
  while (synPos < outLength + baseHalf) {
    while (
      markCursor + 1 < marks.length
      && Math.abs(marks[markCursor + 1] - synPos) <= Math.abs(marks[markCursor] - synPos)
    ) {
      markCursor += 1;
    }
    const mark = marks[markCursor];
    const maxAvail = Math.max(0, Math.floor(Math.min(mark - 1, samples.length - 2 - mark)));
    const halfW = Math.min(maxAvail, baseHalf);

    const center = Math.floor(synPos);
    const synFrac = synPos - center;
    const readOrigin = mark - halfW - synFrac;
    const readBaseInt = Math.floor(readOrigin);
    const rf = readOrigin - readBaseInt;
    const oneMinusRf = 1 - rf;

    if (halfW === baseHalf) {
      const startOut = center - baseHalf;
      const jFrom = Math.max(0, -startOut);
      const jTo = Math.min(baseWinLen - 1, outLength - 1 - startOut);
      for (let j = jFrom; j <= jTo; j++) {
        const w = baseWin[j];
        const sIdx = readBaseInt + j;
        const sVal = sIdx >= 0 && sIdx + 1 < samples.length
          ? samples[sIdx] * oneMinusRf + samples[sIdx + 1] * rf
          : samples[Math.max(0, Math.min(samples.length - 1, sIdx))];
        out[startOut + j] += sVal * w;
        weight[startOut + j] += w;
      }
    } else if (halfW >= 8) {
      const winLen = halfW * 2 + 1;
      const invSpan = (2 * Math.PI) / (winLen - 1);
      const startOut = center - halfW;
      const jFrom = Math.max(0, -startOut);
      const jTo = Math.min(winLen - 1, outLength - 1 - startOut);
      for (let j = jFrom; j <= jTo; j++) {
        const w = 0.5 * (1 - Math.cos(j * invSpan));
        const sIdx = readBaseInt + j;
        const sVal = sIdx >= 0 && sIdx + 1 < samples.length
          ? samples[sIdx] * oneMinusRf + samples[sIdx + 1] * rf
          : samples[Math.max(0, Math.min(samples.length - 1, sIdx))];
        out[startOut + j] += sVal * w;
        weight[startOut + j] += w;
      }
    }

    synPos += synPeriod;
  }

  // Smooth COLA normalization across the full buffer (protects against any overlap density ripple).
  for (let i = 0; i < outLength; i++) {
    if (weight[i] > 0.08) {
      out[i] /= weight[i];
    } else {
      out[i] = samples[i];
    }
  }

  // Preserve exact overall RMS relative to the input.
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < outLength; i++) {
    inSq += samples[i] * samples[i];
    outSq += out[i] * out[i];
  }
  const inRms = Math.sqrt(inSq / Math.max(1, outLength));
  const outRms = Math.sqrt(outSq / Math.max(1, outLength));
  if (inRms > 1e-6 && outRms > 1e-6) {
    const scale = Math.min(3, Math.max(0.33, inRms / outRms));
    for (let i = 0; i < outLength; i++) out[i] *= scale;
  }

  return out;
}
