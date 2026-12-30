import { BiquadFilter, createBiquadCoefficients } from './biquad.js';
import type { PitchPoint } from './pitch.js';

/**
 * UTAU .frq (FREQ0003) encoding and voiced/unvoiced-aware pitch curve builder.
 *
 * Layout (little endian): "FREQ0003", int32 samples-per-frame, float64 average F0, 16 unused
 * bytes, int32 frame count, then per frame float64 F0 + float64 amplitude.
 */

export interface FrqPhonemeHint {
  kind: string;
  start: number;
  end: number;
}

export interface BuildFrqCurveOptions {
  /** Samples per FRQ frame (UTAU standard = 256). */
  stepSamples?: number;
  /**
   * Expected target pitch in Hz. Used as a soft octave-locking prior on voiced frames — NEVER
   * blindly forced onto silence, unvoiced consonants, breaths, or vocal fry so harmonic+noise
   * resamplers (e.g. Moresampler / libllsm) keep clean V/U boundaries.
   */
  targetHz?: number | null;
  /** Optional rendered phoneme boundaries (keeps rest segments strictly unvoiced). */
  phonemes?: ReadonlyArray<FrqPhonemeHint>;
  /** Force every frame to f0 = 0 (e.g. pure breath / unpitched vocal fry extras). */
  unvoiced?: boolean;
  /**
   * Studio-mode manual override: force audible frames (RMS >= -54 dBFS) to this pitch while still
   * keeping digital silence / near-silence at f0 = 0 and amp = 0.
   */
  forceAudiblePitch?: number | null;
  /** Fill unvoiced gaps by linear interpolation (for Studio FRQ panel). */
  interpolate?: boolean;
}

/** Weighted average F0 that discounts frames far from their neighbours (as UTAU's frq tools do). */
export function frqAverage(curve: ReadonlyArray<PitchPoint>): number {
  const p = new Array(6).fill(0);
  let freqAvg = 0;
  let baseValue = 0;

  for (let i = 0; i < curve.length; i++) {
    const value = curve[i].f0;
    if (value < 1600.0 && value > 55.0) {
      let r = 1.0;
      for (let j = 0; j <= 5; j++) {
        if (i > j) {
          const q = curve[i - j - 1].f0 - value;
          p[j] = value / (value + q * q);
        } else {
          p[j] = 1 / (1 + value);
        }
        r *= p[j];
      }
      freqAvg += value * r;
      baseValue += r;
    }
  }
  if (baseValue > 0) freqAvg /= baseValue;
  return freqAvg;
}

/**
 * Builds a full-length, frame-centered UTAU `.frq` curve (`Math.ceil(samples.length / stepSamples)`
 * frames) with canonical 16-bit-scale amplitude (`mean(|x|) * 32768`, exact `0` on silence) and
 * genuine voiced/unvoiced F0 tracking.
 *
 * Unlike `detectPitchCurve(..., forcePitch)` which stamped `targetHz` and `amp = 10` onto silent
 * rests, unvoiced fricatives/stops, and breaths (causing Moresampler/libllsm to attempt harmonic
 * synthesis on noise), this tracks low-band periodicity per centered frame and outputs `f0 = 0`
 * on silence and unvoiced regions while using `targetHz` as an octave-error guard on voiced frames.
 */
export function buildFrqCurve(
  samples: Float32Array,
  sampleRate: number,
  options: BuildFrqCurveOptions = {},
): PitchPoint[] {
  const stepSamples = Math.max(1, Math.round(options.stepSamples ?? 256));
  const n = samples.length;
  if (n === 0 || !(sampleRate > 0)) return [];

  const frameCount = Math.ceil(n / stepSamples);
  const amps = new Float64Array(frameCount);
  for (let k = 0; k < frameCount; k++) {
    const i0 = k * stepSamples;
    const i1 = Math.min(n, i0 + stepSamples);
    let absSum = 0;
    for (let i = i0; i < i1; i++) {
      const v = samples[i];
      absSum += v < 0 ? -v : v;
    }
    amps[k] = (absSum / Math.max(1, i1 - i0)) * 32768;
  }

  if (options.unvoiced) {
    const out: PitchPoint[] = new Array(frameCount);
    for (let k = 0; k < frameCount; k++) {
      out[k] = { t: (k * stepSamples) / sampleRate, f0: 0, amp: amps[k] };
    }
    return out;
  }

  if (options.forceAudiblePitch && options.forceAudiblePitch > 0) {
    const forced = options.forceAudiblePitch;
    const out: PitchPoint[] = new Array(frameCount);
    for (let k = 0; k < frameCount; k++) {
      const i0 = k * stepSamples;
      const i1 = Math.min(n, i0 + stepSamples);
      let sq = 0;
      for (let i = i0; i < i1; i++) sq += samples[i] * samples[i];
      const rms = Math.sqrt(sq / Math.max(1, i1 - i0));
      out[k] = { t: i0 / sampleRate, f0: rms >= 0.002 ? forced : 0, amp: amps[k] };
    }
    return out;
  }

  const target = options.targetHz && options.targetHz >= 55 && options.targetHz <= 1500 ? options.targetHz : null;
  const decim = sampleRate >= 32000 ? (target && target > 520 ? 2 : 4) : 1;
  const dsRate = sampleRate / decim;
  const dsLen = Math.ceil(n / decim);

  // 4th-order Butterworth low-pass suppresses high-frequency unvoiced frication (/s/, /sh/, bursts)
  // and prevents aliasing before decimation while preserving F0 + first 2-3 harmonics.
  const lpCutoff = Math.min(sampleRate * 0.44, dsRate * 0.40, Math.max(1200, (target ?? 350) * 3.2));
  const lp1 = new BiquadFilter(createBiquadCoefficients('lowpass', lpCutoff, 0.5412, sampleRate));
  const lp2 = new BiquadFilter(createBiquadCoefficients('lowpass', lpCutoff, 1.3066, sampleRate));

  const ds = new Float32Array(dsLen);
  const fullSqPrefix = new Float64Array(dsLen + 1);
  const lowSqPrefix = new Float64Array(dsLen + 1);

  for (let m = 0; m < dsLen; m++) {
    const base = m * decim;
    const end = Math.min(n, base + decim);
    let blockSq = 0;
    let lastFiltered = 0;
    for (let i = base; i < end; i++) {
      const s = samples[i];
      blockSq += s * s;
      lastFiltered = lp2.process(lp1.process(s));
    }
    const avgBlockSq = blockSq / Math.max(1, end - base);
    ds[m] = lastFiltered;
    fullSqPrefix[m + 1] = fullSqPrefix[m] + avgBlockSq;
    lowSqPrefix[m + 1] = lowSqPrefix[m] + lastFiltered * lastFiltered;
  }

  // Pre-classify phoneme intervals if provided (rest -> strictly unvoiced; vowel/nasal -> voiced hint).
  const restRanges: Array<[number, number]> = [];
  const vowelRanges: Array<[number, number]> = [];
  if (options.phonemes) {
    for (const ph of options.phonemes) {
      if (ph.kind === 'rest') restRanges.push([ph.start, ph.end]);
      else if (ph.kind === 'vowel' || ph.kind === 'moraic-nasal') vowelRanges.push([ph.start, ph.end]);
    }
  }
  const inRanges = (pos: number, ranges: ReadonlyArray<[number, number]>): boolean => {
    for (let i = 0; i < ranges.length; i++) {
      if (pos >= ranges[i][0] && pos < ranges[i][1]) return true;
    }
    return false;
  };

  // Analysis window (~22 ms, or >= 2.2 target periods for low pitches) in decimated samples.
  const winDs = Math.min(
    Math.floor(dsLen / 2),
    Math.max(
      Math.round(dsRate * 0.022),
      target ? Math.round((dsRate / target) * 2.2) : Math.round(dsRate * 0.024),
    ),
  );
  const f0s = new Float64Array(frameCount);
  const isRestFrame = new Uint8Array(frameCount);

  if (winDs >= 16) {
    const tgtMinTau = target ? Math.max(2, Math.floor(dsRate / (target * 1.38))) : 0;
    const tgtMaxTau = target ? Math.min(dsLen - winDs - 1, Math.ceil(dsRate / (target * 0.72))) : 0;
    const tgtNomTau = target ? Math.round(dsRate / target) : 0;

    const wideMinTau = Math.max(2, Math.floor(dsRate / 1100));
    const wideMaxTau = Math.min(dsLen - winDs - 1, Math.ceil(dsRate / 65));
    const wideNorm = wideMaxTau >= wideMinTau ? new Float64Array(wideMaxTau + 2) : null;

    const diffSqAt = (a: number, tau: number): number => {
      let d = 0;
      for (let j = 0; j < winDs; j++) {
        const delta = ds[a + j] - ds[a + tau + j];
        d += delta * delta;
      }
      return d;
    };

    const normAt = (a: number, eA: number, tau: number): number => {
      const eB = lowSqPrefix[a + tau + winDs] - lowSqPrefix[a + tau];
      const denom = eA + eB;
      return denom > 1e-14 ? diffSqAt(a, tau) / denom : 1;
    };

    for (let k = 0; k < frameCount; k++) {
      const centerSample = k * stepSamples + stepSamples * 0.5;
      if (restRanges.length > 0 && inRanges(centerSample, restRanges)) {
        isRestFrame[k] = 1;
        continue;
      }

      const cDs = Math.round(centerSample / decim);
      const eStart = Math.max(0, Math.min(dsLen - winDs, cDs - (winDs >> 1)));
      const eEnd = Math.min(dsLen, eStart + winDs);
      const eLen = Math.max(1, eEnd - eStart);
      const eFull = fullSqPrefix[eEnd] - fullSqPrefix[eStart];
      const eLow = lowSqPrefix[eEnd] - lowSqPrefix[eStart];
      const rmsFull = Math.sqrt(eFull / eLen);
      const rmsLow = Math.sqrt(eLow / eLen);
      const lowRatio = eLow / (eFull + 1e-18);

      // Silence or pure high-frequency unvoiced frication (/s/, /sh/, sharp noise bursts).
      if (rmsFull < 0.002 || rmsLow < 0.0012 || lowRatio < 0.04) {
        continue;
      }

      const inVowel = vowelRanges.length > 0 && inRanges(centerSample, vowelRanges);
      let detected = 0;

      // Stage 1: Targeted search around targetHz (prevents octave jumps on bright/dark vowels & voice bars).
      if (target && tgtMaxTau > tgtMinTau + 1 && dsLen > winDs + tgtMaxTau) {
        const a = Math.max(0, Math.min(dsLen - winDs - tgtMaxTau, cDs - ((winDs + tgtNomTau) >> 1)));
        const eA = lowSqPrefix[a + winDs] - lowSqPrefix[a];
        if (eA > 1e-12) {
          const span = tgtMaxTau - tgtMinTau;
          const stride = span > 26 ? 2 : 1;
          let bestTau = -1;
          let bestVal = Infinity;
          for (let tau = tgtMinTau; tau <= tgtMaxTau; tau += stride) {
            const norm = normAt(a, eA, tau);
            if (norm < bestVal) {
              bestVal = norm;
              bestTau = tau;
            }
          }
          if (stride > 1 && bestTau >= tgtMinTau) {
            const rLo = Math.max(tgtMinTau, bestTau - 2);
            const rHi = Math.min(tgtMaxTau, bestTau + 2);
            bestVal = Infinity;
            for (let tau = rLo; tau <= rHi; tau++) {
              const norm = normAt(a, eA, tau);
              if (norm < bestVal) {
                bestVal = norm;
                bestTau = tau;
              }
            }
          }

          const maxAccept = inVowel ? 0.48 : 0.34;
          if (bestTau > tgtMinTau && bestTau < tgtMaxTau && bestVal <= maxAccept) {
            const s0 = normAt(a, eA, bestTau - 1);
            const s1 = bestVal;
            const s2 = normAt(a, eA, bestTau + 1);
            if (s1 <= s0 && s1 <= s2) {
              const pDenom = 2 * (2 * s1 - s2 - s0);
              const delta = Math.abs(pDenom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (s2 - s0) / pDenom)) : 0;
              detected = dsRate / (bestTau + delta);
            }
          }
        }
      }

      // Stage 2: Wide-range YIN fallback for off-target / baked recordings or unguided Studio FRQ.
      if (detected === 0 && wideNorm && wideMaxTau > wideMinTau + 1 && lowRatio >= 0.14 && dsLen > winDs + wideMaxTau) {
        const a = Math.max(0, Math.min(dsLen - winDs - wideMaxTau, cDs - (winDs >> 1)));
        const eA = lowSqPrefix[a + winDs] - lowSqPrefix[a];
        if (eA > 1e-12) {
          let runningSum = 0;
          let bestTau = -1;
          let computedUpTo = 0;
          const cmndfThreshold = target ? 0.16 : 0.20;
          const normThreshold = target ? 0.22 : 0.28;
          for (let tau = 1; tau <= wideMaxTau; tau++) {
            const d = diffSqAt(a, tau);
            const eB = lowSqPrefix[a + tau + winDs] - lowSqPrefix[a + tau];
            wideNorm[tau] = eA + eB > 1e-14 ? d / (eA + eB) : 1;
            computedUpTo = tau;
            runningSum += d;
            if (tau >= wideMinTau && runningSum > 1e-18) {
              const cmndf = (d * tau) / runningSum;
              if (cmndf < cmndfThreshold && wideNorm[tau] < normThreshold) {
                bestTau = tau;
                break;
              }
            }
          }
          if (bestTau >= wideMinTau) {
            // Walk to local minimum of wideNorm, computing any unvisited lags on demand.
            while (bestTau + 1 < wideMaxTau) {
              const nextTau = bestTau + 1;
              if (nextTau > computedUpTo) {
                wideNorm[nextTau] = normAt(a, eA, nextTau);
                computedUpTo = nextTau;
              }
              if (wideNorm[nextTau] < wideNorm[bestTau]) bestTau = nextTau;
              else break;
            }
            if (bestTau > wideMinTau && bestTau < wideMaxTau) {
              const s0 = wideNorm[bestTau - 1];
              const s1 = wideNorm[bestTau];
              const s2 = bestTau + 1 > computedUpTo ? normAt(a, eA, bestTau + 1) : wideNorm[bestTau + 1];
              const pDenom = 2 * (2 * s1 - s2 - s0);
              const delta = Math.abs(pDenom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (s2 - s0) / pDenom)) : 0;
              const hz = dsRate / (bestTau + delta);
              if (hz >= 55 && hz <= 1500) detected = hz;
            } else {
              const hz = dsRate / bestTau;
              if (hz >= 55 && hz <= 1500) detected = hz;
            }
          }
        }
      }

      f0s[k] = detected;
    }

    // Post-process 1: Drop isolated 1-2 frame voicing spikes (~<=11.6 ms) inside unvoiced consonants/noise.
    let runStart = -1;
    for (let k = 0; k <= frameCount; k++) {
      const voiced = k < frameCount && f0s[k] > 0;
      if (voiced && runStart < 0) runStart = k;
      else if (!voiced && runStart >= 0) {
        if (k - runStart <= 2) {
          for (let j = runStart; j < k; j++) f0s[j] = 0;
        }
        runStart = -1;
      }
    }

    // Post-process 2: Bridge single-frame unvoiced holes inside steady voiced runs.
    for (let k = 1; k + 1 < frameCount; k++) {
      if (f0s[k] === 0 && !isRestFrame[k] && f0s[k - 1] > 0 && f0s[k + 1] > 0) {
        const diffRatio = Math.abs(f0s[k - 1] - f0s[k + 1]) / Math.max(f0s[k - 1], f0s[k + 1]);
        if (diffRatio < 0.15) f0s[k] = 0.5 * (f0s[k - 1] + f0s[k + 1]);
      }
    }

    // Post-process 3: 3-point median across interior voiced frames to remove single-frame jitter.
    const smoothed = f0s.slice();
    for (let k = 1; k + 1 < frameCount; k++) {
      const a = f0s[k - 1];
      const b = f0s[k];
      const c = f0s[k + 1];
      if (a > 0 && b > 0 && c > 0) {
        const mid = a <= b ? (b <= c ? b : Math.max(a, c)) : (a <= c ? a : Math.max(b, c));
        smoothed[k] = mid;
      }
    }
    f0s.set(smoothed);

    // Optional gap interpolation (Studio FRQ panel toggle).
    if (options.interpolate && frameCount > 0) {
      let lastValidIdx = -1;
      for (let i = 0; i < frameCount; i++) {
        if (f0s[i] > 0) {
          if (lastValidIdx !== -1 && i - lastValidIdx > 1) {
            const startF0 = f0s[lastValidIdx];
            const steps = i - lastValidIdx;
            const f0Step = (f0s[i] - startF0) / steps;
            for (let j = 1; j < steps; j++) f0s[lastValidIdx + j] = startF0 + f0Step * j;
          } else if (lastValidIdx === -1 && i > 0) {
            for (let j = 0; j < i; j++) f0s[j] = f0s[i];
          }
          lastValidIdx = i;
        }
      }
      if (lastValidIdx !== -1 && lastValidIdx < frameCount - 1) {
        for (let j = lastValidIdx + 1; j < frameCount; j++) f0s[j] = f0s[lastValidIdx];
      }
    }
  }

  const results: PitchPoint[] = new Array(frameCount);
  for (let k = 0; k < frameCount; k++) {
    results[k] = { t: (k * stepSamples) / sampleRate, f0: f0s[k], amp: amps[k] };
  }
  return results;
}

export function encodeFrq(curve: ReadonlyArray<PitchPoint>, stepSamples: number): ArrayBuffer {
  const headerSize = 40;
  const arrayBuffer = new ArrayBuffer(headerSize + curve.length * 16);
  const view = new DataView(arrayBuffer);

  const magic = 'FREQ0003';
  for (let i = 0; i < magic.length; i++) view.setUint8(i, magic.charCodeAt(i));
  view.setInt32(8, stepSamples, true);
  view.setFloat64(12, frqAverage(curve), true);
  view.setInt32(36, curve.length, true);

  for (let i = 0; i < curve.length; i++) {
    const offset = headerSize + i * 16;
    view.setFloat64(offset, curve[i].f0, true);
    view.setFloat64(offset + 8, curve[i].amp, true);
  }
  return arrayBuffer;
}
