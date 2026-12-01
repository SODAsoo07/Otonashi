// Builds .frq files off the main thread for the studio FRQ panel's ZIP export.
import { detectPitchCurve } from '../packages/engine-renderer/src/pitch';
import { encodeFrq } from '../packages/engine-renderer/src/frq';

self.onmessage = (e: MessageEvent) => {
  const { id, samples, sampleRate, windowMs, stepSamples, interpolate, forcePitch } = e.data || {};
  try {
    const curve = detectPitchCurve(samples as Float32Array, sampleRate, windowMs, stepSamples, interpolate, forcePitch);
    if (!curve.length) {
      (self as any).postMessage({ id, buffer: null });
      return;
    }
    const buffer = encodeFrq(curve, stepSamples);
    (self as any).postMessage({ id, buffer }, [buffer]);
  } catch (err: any) {
    (self as any).postMessage({ id, error: err?.message || 'FRQ worker error' });
  }
};
