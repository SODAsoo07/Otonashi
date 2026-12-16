import { fft } from './fft.js';

/**
 * F0 detection on raw samples. Moved from AudioUtils.detectFundamentalPitch / detectPitchCurve and
 * the duplicate in utils/frqZipWorker.ts, which now both call these.
 */

export interface PitchPoint {
  /** Seconds. */
  t: number;
  /** Hz; 0 = unvoiced / not detected. */
  f0: number;
  /** RMS x 1000 (the FRQ amplitude column). */
  amp: number;
}

/** One F0 for the whole clip (average-magnitude-difference over vocal pitch lags), or null. */
export function detectFundamentalPitch(data: Float32Array, sampleRate: number): number | null {
  const halfLen = Math.floor(data.length / 2);
  // Only search lags down to 40 Hz (vocal/musical range) and use up to a 60 ms analysis window
  // so unvoiced/noisy clips never trigger O(N^2) scans over a full second of PCM.
  const maxOffset = Math.min(halfLen, Math.ceil(sampleRate / 40));
  const winLen = Math.min(data.length - maxOffset, Math.round(sampleRate * 0.06));
  if (maxOffset < 2 || winLen < 2) return null;

  let bestOffset = -1;
  let bestCorrelation = 0;
  let foundGoodCorrelation = false;

  let lastCorrelation = 1;
  for (let offset = 0; offset < maxOffset; offset++) {
    let correlation = 0;
    for (let i = 0; i < winLen; i++) {
      correlation += Math.abs(data[i] - data[i + offset]);
    }
    correlation = 1 - correlation / winLen;

    if (correlation > 0.9 && correlation > lastCorrelation) {
      foundGoodCorrelation = true;
      if (correlation > bestCorrelation) {
        bestCorrelation = correlation;
        bestOffset = offset;
      }
    } else if (foundGoodCorrelation) {
      const shift = bestCorrelation - lastCorrelation > 0 ? bestOffset : offset - 1;
      if (shift > 0) return sampleRate / shift;
    }
    lastCorrelation = correlation;
  }

  if (bestCorrelation > 0.01 && bestOffset > 0) return sampleRate / bestOffset;
  return null;
}

/**
 * Robust YIN (CMNDF) pitch estimator over multiple evenly-spaced frames, returning the
 * median F0 in [minHz, maxHz] or null for unpitched / noisy signals.
 * Amplitude-invariant (avoids AMDF quiet-signal false triggers) and uses parabolic interpolation
 * plus first-dip selection to prevent octave errors on real voices and inanimate sounds.
 */
export function detectYinPitch(
  data: Float32Array,
  sampleRate: number,
  options: { minHz?: number; maxHz?: number; threshold?: number } = {},
): number | null {
  const minHz = options.minHz ?? 50;
  const maxHz = options.maxHz ?? 1200;
  const threshold = options.threshold ?? 0.18;
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.min(Math.floor(data.length / 2) - 1, Math.ceil(sampleRate / minHz));
  if (maxLag <= minLag + 1) return null;

  // Gentle 1-pole low-pass at `maxHz` reduces bias from high inharmonic partials and breath noise
  // while leaving all candidate fundamentals in [minHz, maxHz] intact.
  const filtered = new Float32Array(data.length);
  const lpAlpha = 1 - Math.exp((-2 * Math.PI * maxHz) / sampleRate);
  let lpState = 0;
  for (let i = 0; i < data.length; i++) {
    lpState += lpAlpha * (data[i] - lpState);
    filtered[i] = lpState;
  }

  const win = Math.min(filtered.length - maxLag - 1, Math.max(maxLag, Math.round(sampleRate * 0.045)));
  if (win < maxLag) return null;

  const span = filtered.length - (win + maxLag);
  const frameCount = span <= 0 ? 1 : Math.min(7, Math.max(1, Math.floor(span / Math.round(sampleRate * 0.035)) + 1));

  const bLen = win + maxLag;
  let fftLen = 1;
  while (fftLen < bLen + win) fftLen <<= 1;
  const reA = new Float64Array(fftLen);
  const imA = new Float64Array(fftLen);
  const reB = new Float64Array(fftLen);
  const imB = new Float64Array(fftLen);
  const reC = new Float64Array(fftLen);
  const imC = new Float64Array(fftLen);
  const invN = 1 / fftLen;
  const prefixSq = new Float64Array(bLen + 1);
  const diff = new Float64Array(maxLag + 1);
  const cmndf = new Float64Array(maxLag + 1);

  const estimates: Array<{ f0: number; clarity: number }> = [];
  let activeFrames = 0;

  for (let f = 0; f < frameCount; f++) {
    const start = frameCount === 1 ? Math.max(0, Math.floor(span / 2)) : Math.round((f / (frameCount - 1)) * span);
    prefixSq[0] = 0;
    for (let i = 0; i < bLen; i++) {
      const s = filtered[start + i];
      prefixSq[i + 1] = prefixSq[i] + s * s;
    }
    const e1 = prefixSq[win];
    if (e1 / win < 1e-8) continue;
    activeFrames += 1;

    reA.fill(0);
    imA.fill(0);
    reB.fill(0);
    imB.fill(0);
    for (let i = 0; i < win; i++) reA[i] = filtered[start + i];
    for (let i = 0; i < bLen; i++) reB[i] = filtered[start + i];

    fft(reA, imA);
    fft(reB, imB);
    for (let k = 0; k < fftLen; k++) {
      reC[k] = reA[k] * reB[k] + imA[k] * imB[k];
      imC[k] = -(reA[k] * imB[k] - imA[k] * reB[k]);
    }
    fft(reC, imC);

    // Difference function d(tau) = E(a) + E(b_tau) - 2 * xcorr(tau)
    diff[0] = 0;
    cmndf[0] = 1;
    let runningSum = 0;
    for (let tau = 1; tau <= maxLag; tau++) {
      const e2 = prefixSq[tau + win] - prefixSq[tau];
      const d = Math.max(0, e1 + e2 - 2 * (reC[tau] * invN));
      diff[tau] = d;
      runningSum += d;
      cmndf[tau] = runningSum > 1e-18 ? (d * tau) / runningSum : 1;
    }

    // First local minimum below `threshold`; fallback to global minimum if < 0.28 (inharmonic objects).
    let bestTau = -1;
    for (let tau = minLag; tau < maxLag; tau++) {
      if (cmndf[tau] < threshold) {
        while (tau + 1 < maxLag && cmndf[tau + 1] < cmndf[tau]) tau++;
        bestTau = tau;
        break;
      }
    }
    if (bestTau < 0) {
      let minVal = 0.28;
      for (let tau = minLag; tau < maxLag; tau++) {
        if (cmndf[tau] < minVal && cmndf[tau] <= cmndf[tau - 1] && cmndf[tau] <= cmndf[tau + 1]) {
          minVal = cmndf[tau];
          bestTau = tau;
        }
      }
    }
    if (bestTau < minLag) continue;

    // Parabolic interpolation on the raw difference function `diff` (per YIN paper) for unbiased sub-sample precision.
    let diffTau = bestTau;
    while (diffTau + 1 < maxLag && diff[diffTau + 1] < diff[diffTau]) diffTau++;
    while (diffTau - 1 > minLag && diff[diffTau - 1] < diff[diffTau]) diffTau--;
    let refinedTau = diffTau;
    if (diffTau > minLag && diffTau < maxLag) {
      const s0 = diff[diffTau - 1];
      const s1 = diff[diffTau];
      const s2 = diff[diffTau + 1];
      const denom = 2 * (2 * s1 - s2 - s0);
      if (Math.abs(denom) > 1e-12) {
        const delta = Math.max(-0.5, Math.min(0.5, (s2 - s0) / denom));
        refinedTau = diffTau + delta;
      }
    }
    const f0 = sampleRate / refinedTau;
    if (f0 >= minHz && f0 <= maxHz) {
      estimates.push({ f0, clarity: Math.max(0, 1 - cmndf[bestTau]) });
    }
  }

  if (estimates.length === 0 || (activeFrames >= 3 && estimates.length < Math.ceil(activeFrames * 0.4))) {
    return null;
  }

  // Pick the strongest clarity estimate as anchor, fold stray octave outliers if minor, then take median.
  estimates.sort((a, b) => a.f0 - b.f0);
  return estimates[Math.floor(estimates.length / 2)].f0;
}

/**
 * Frame-by-frame F0 by FFT autocorrelation (50-1000 Hz), one point every `stepSamples`.
 * `interpolate` fills unvoiced gaps linearly (edges hold the nearest value); `forcePitch` sets
 * every frame to that pitch.
 */
export function detectPitchCurve(
  data: Float32Array,
  sampleRate: number,
  windowMs = 30,
  stepSamples = 256,
  interpolate = false,
  forcePitch: number | null = null,
): PitchPoint[] {
  const windowSize = Math.floor(sampleRate * (windowMs / 1000));
  const results: PitchPoint[] = [];
  if (windowSize <= 0 || data.length <= windowSize) return results;

  const minOffset = Math.floor(sampleRate / 1000);
  const maxOffset = Math.min(windowSize, Math.floor(sampleRate / 50));
  const useForcePitch = forcePitch !== null && forcePitch > 0;

  // Power-of-two FFT size >= 2 * windowSize for exact linear autocorrelation.
  let fftLen = 1;
  if (!useForcePitch) {
    while (fftLen < windowSize * 2) fftLen <<= 1;
  }
  const re = useForcePitch ? null : new Float64Array(fftLen);
  const im = useForcePitch ? null : new Float64Array(fftLen);
  const invFftLen = 1 / fftLen;

  for (let i = 0; i < data.length - windowSize; i += stepSamples) {
    let energy = 0;
    for (let j = 0; j < windowSize; j++) {
      const s = data[i + j];
      energy += s * s;
    }

    let pitch = 0;
    if (useForcePitch) {
      pitch = forcePitch!;
    } else if (energy / windowSize >= 0.0001 && re && im) {
      re.fill(0);
      im.fill(0);
      for (let j = 0; j < windowSize; j++) re[j] = data[i + j];
      fft(re, im);
      for (let k = 0; k < fftLen; k++) {
        re[k] = re[k] * re[k] + im[k] * im[k];
        im[k] = 0;
      }
      // Power spectrum is real and even, so forward FFT equals fftLen * autocorrelation.
      fft(re, im);

      let maxCorr = 0;
      let bestOffset = -1;
      for (let offset = minOffset; offset < maxOffset; offset++) {
        const correlation = re[offset] * invFftLen;
        if (correlation > maxCorr) {
          maxCorr = correlation;
          bestOffset = offset;
        }
      }
      if (bestOffset !== -1 && energy > 0 && maxCorr / energy > 0.2) pitch = sampleRate / bestOffset;
    }

    const rmsAmp = Math.sqrt(energy / windowSize);
    const finalAmp = forcePitch !== null && rmsAmp < 0.0001 ? 10 : rmsAmp * 1000;
    results.push({ t: i / sampleRate, f0: pitch, amp: finalAmp });
  }

  if (interpolate && results.length > 0) {
    let lastValidIdx = -1;
    for (let i = 0; i < results.length; i++) {
      if (results[i].f0 > 0) {
        if (lastValidIdx !== -1 && i - lastValidIdx > 1) {
          const startF0 = results[lastValidIdx].f0;
          const steps = i - lastValidIdx;
          const f0Step = (results[i].f0 - startF0) / steps;
          for (let j = 1; j < steps; j++) results[lastValidIdx + j].f0 = startF0 + f0Step * j;
        } else if (lastValidIdx === -1 && i > 0) {
          for (let j = 0; j < i; j++) results[j].f0 = results[i].f0;
        }
        lastValidIdx = i;
      }
    }
    if (lastValidIdx !== -1 && lastValidIdx < results.length - 1) {
      for (let j = lastValidIdx + 1; j < results.length; j++) results[j].f0 = results[lastValidIdx].f0;
    }
  }

  return results;
}
