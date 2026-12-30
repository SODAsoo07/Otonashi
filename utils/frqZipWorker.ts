// Builds .frq files off the main thread for the studio FRQ panel's ZIP export.
import { buildFrqCurve, encodeFrq } from '../packages/engine-renderer/src/frq';

self.onmessage = (e: MessageEvent) => {
  const { id, samples, sampleRate, stepSamples, interpolate, forcePitch } = e.data || {};
  try {
    const curve = buildFrqCurve(samples as Float32Array, sampleRate, {
      stepSamples,
      interpolate,
      forceAudiblePitch: forcePitch,
    });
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
