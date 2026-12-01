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

/** One F0 for the whole clip (average-magnitude-difference over up to the first second), or null. */
export function detectFundamentalPitch(data: Float32Array, sampleRate: number): number | null {
  let maxSamples = Math.floor(data.length / 2);
  if (maxSamples > sampleRate) maxSamples = sampleRate;

  let bestOffset = -1;
  let bestCorrelation = 0;
  let foundGoodCorrelation = false;

  let lastCorrelation = 1;
  for (let offset = 0; offset < maxSamples; offset++) {
    let correlation = 0;
    for (let i = 0; i < maxSamples; i++) {
      correlation += Math.abs(data[i] - data[i + offset]);
    }
    correlation = 1 - correlation / maxSamples;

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
 * Frame-by-frame F0 by autocorrelation (50-1000 Hz), one point every `stepSamples`.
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
  const minOffset = Math.floor(sampleRate / 1000);
  const maxOffset = Math.floor(sampleRate / 50);

  for (let i = 0; i < data.length - windowSize; i += stepSamples) {
    let maxCorr = 0;
    let bestOffset = -1;
    let energy = 0;

    for (let j = 0; j < windowSize; j++) energy += data[i + j] * data[i + j];

    let pitch = 0;
    if (forcePitch !== null && forcePitch > 0) {
      pitch = forcePitch;
    } else if (energy / windowSize >= 0.0001) {
      for (let offset = minOffset; offset < maxOffset; offset++) {
        let correlation = 0;
        for (let j = 0; j < windowSize - offset; j++) correlation += data[i + j] * data[i + j + offset];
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
