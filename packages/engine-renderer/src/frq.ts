import type { PitchPoint } from './pitch.js';

/**
 * UTAU .frq (FREQ0003) encoding. Moved from AudioUtils.getFrqAvg / generateFrqBuffer and the
 * duplicate in utils/frqZipWorker.ts.
 *
 * Layout (little endian): "FREQ0003", int32 samples-per-frame, float64 average F0, 16 unused
 * bytes, int32 frame count, then per frame float64 F0 + float64 amplitude.
 */

/** Weighted average F0 that discounts frames far from their neighbours (as UTAU's frq tools do). */
export function frqAverage(curve: ReadonlyArray<PitchPoint>): number {
  const p = new Array(6).fill(0);
  let freqAvg = 0;
  let baseValue = 0;

  for (let i = 0; i < curve.length; i++) {
    const value = curve[i].f0;
    if (value < 1000.0 && value > 55.0) {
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
