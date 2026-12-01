import { detectFundamentalPitch } from '../pitch.js';

/**
 * Step 1 of the easy-mode pipeline: find where a found sound starts, where its attack settles,
 * which stretch is steady enough to loop into a vowel, and its pitch.
 */
export interface SourceAnalysis {
  sampleRate: number;
  /** Trimmed bounds (samples) of the audible part. */
  start: number;
  end: number;
  /** End of the attack: first frame at 90% of the loudest after the onset. */
  attackEnd: number;
  /** Longest steady stretch after the attack (frames within 6 dB of its median). */
  stableStart: number;
  stableEnd: number;
  /** True when the steady stretch is long enough (>= 80 ms) to loop into a vowel. */
  sustained: boolean;
  /** Detected F0 of the steady part, or null for unpitched sources. */
  f0: number | null;
  peak: number;
}

const FRAME_MS = 10;

export function analyzeSource(samples: Float32Array, sampleRate: number): SourceAnalysis {
  const hop = Math.max(1, Math.round((FRAME_MS / 1000) * sampleRate));
  const rms: number[] = [];
  let peak = 0;
  for (let i = 0; i < samples.length; i += hop) {
    let s = 0;
    const end = Math.min(samples.length, i + hop);
    for (let j = i; j < end; j++) {
      s += samples[j] * samples[j];
      peak = Math.max(peak, Math.abs(samples[j]));
    }
    rms.push(Math.sqrt(s / Math.max(1, end - i)));
  }
  const maxRms = Math.max(0, ...rms);
  const empty: SourceAnalysis = { sampleRate, start: 0, end: samples.length, attackEnd: 0, stableStart: 0, stableEnd: samples.length, sustained: false, f0: null, peak };
  if (maxRms <= 1e-6) return empty;

  // Audible part: frames above -45 dB from the loudest.
  const floor = maxRms * Math.pow(10, -45 / 20);
  let first = rms.findIndex(v => v > floor);
  let last = rms.length - 1;
  while (last > first && rms[last] <= floor) last--;
  first = Math.max(0, first);

  let attackFrame = first;
  while (attackFrame < last && rms[attackFrame] < maxRms * 0.9) attackFrame++;

  // Steady stretch: longest run whose level stays within 6 dB of the median, searched from 30 ms
  // after the attack peak so the transient itself is never looped into a vowel.
  const searchFrom = Math.min(last, attackFrame + 3);
  const tail = rms.slice(searchFrom, last + 1);
  const sorted = [...tail].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || maxRms;
  const lo = median / 2;
  const hi = median * 2;
  let bestStart = searchFrom;
  let bestLen = 0;
  let runStart = -1;
  for (let k = searchFrom; k <= last + 1; k++) {
    const inside = k <= last && rms[k] >= lo && rms[k] <= hi;
    if (inside && runStart < 0) runStart = k;
    if (!inside && runStart >= 0) {
      if (k - runStart > bestLen) {
        bestLen = k - runStart;
        bestStart = runStart;
      }
      runStart = -1;
    }
  }
  if (bestLen === 0) {
    bestStart = searchFrom;
    bestLen = Math.max(1, last - searchFrom + 1);
  }

  const stableStart = bestStart * hop;
  const stableEnd = Math.min(samples.length, (bestStart + bestLen) * hop);
  const steady = samples.subarray(stableStart, stableEnd);
  const f0 = steady.length > sampleRate * 0.04 ? detectFundamentalPitch(steady, sampleRate) : null;

  return {
    sampleRate,
    start: first * hop,
    end: Math.min(samples.length, (last + 1) * hop),
    attackEnd: attackFrame * hop,
    stableStart,
    stableEnd,
    sustained: (stableEnd - stableStart) / sampleRate >= 0.08,
    f0: f0 && f0 >= 50 && f0 <= 1200 ? f0 : null,
    peak,
  };
}
