/**
 * Loudness helpers on per-channel sample arrays (an AudioBuffer's channels or a PcmBuffer's).
 * Moved from AudioUtils (measureBufferRmsDb / measureBufferPeak / applyGainInPlace /
 * applyPeakLimiterInPlace / matchOutputLevelInPlace), which now delegate here.
 */

type Channels = ReadonlyArray<Float32Array>;

/** -1 dBFS. */
export const DEFAULT_LIMITER_CEILING = 0.8912509381337456;

function range(channels: Channels, startSample: number, endSample?: number): [number, number] {
  const length = channels[0]?.length ?? 0;
  const start = Math.max(0, Math.floor(startSample));
  const end = Math.max(start + 1, Math.min(length, Math.floor(endSample ?? length)));
  return [start, end];
}

/** RMS over all channels in dBFS; silence reports -120. */
export function measureRmsDb(channels: Channels, startSample = 0, endSample?: number): number {
  const [start, end] = range(channels, startSample, endSample);
  let sumSq = 0;
  for (const data of channels) {
    for (let i = start; i < end; i++) sumSq += data[i] * data[i];
  }
  const rms = Math.sqrt(sumSq / Math.max(1, (end - start) * channels.length));
  if (!Number.isFinite(rms) || rms <= 1e-12) return -120;
  return 20 * Math.log10(rms);
}

export function measurePeak(channels: Channels, startSample = 0, endSample?: number): number {
  const [start, end] = range(channels, startSample, endSample);
  let peak = 0;
  for (const data of channels) {
    for (let i = start; i < end; i++) {
      const abs = Math.abs(data[i]);
      if (abs > peak) peak = abs;
    }
  }
  return peak;
}

export function applyGain(channels: Channels, gain: number, startSample = 0, endSample?: number): void {
  if (!Number.isFinite(gain)) return;
  const [start, end] = range(channels, startSample, endSample);
  for (const data of channels) {
    for (let i = start; i < end; i++) data[i] *= gain;
  }
}

/** Scales everything down so the peak sits at `ceiling`. Returns the gain applied in dB (0 when under the ceiling). */
export function applyPeakLimit(channels: Channels, ceiling = DEFAULT_LIMITER_CEILING): number {
  const peak = measurePeak(channels);
  if (peak <= 0 || peak <= ceiling) return 0;
  const gain = ceiling / peak;
  applyGain(channels, gain);
  return 20 * Math.log10(gain);
}

export interface LevelMatchResult {
  levelDb: number;
  limiterDb: number;
  totalDb: number;
}

/**
 * Brings `processed` to the RMS of `reference` over the first `compareLength` samples (clamped to
 * ±maxCompensationDb), then peak-limits it. Modifies `processed` in place.
 */
export function matchLevel(
  reference: Channels,
  processed: Channels,
  compareLength = reference[0]?.length ?? 0,
  maxCompensationDb = 12,
): LevelMatchResult {
  const samples = Math.max(1, Math.min(compareLength, reference[0]?.length ?? 0, processed[0]?.length ?? 0));
  const refDb = measureRmsDb(reference, 0, samples);
  const outDb = measureRmsDb(processed, 0, samples);
  let levelDb = 0;
  if (Number.isFinite(refDb) && Number.isFinite(outDb)) {
    levelDb = Math.max(-maxCompensationDb, Math.min(maxCompensationDb, refDb - outDb));
    if (Math.abs(levelDb) > 0.01) applyGain(processed, Math.pow(10, levelDb / 20));
  }
  const limiterDb = applyPeakLimit(processed);
  return { levelDb, limiterDb, totalDb: levelDb + limiterDb };
}
