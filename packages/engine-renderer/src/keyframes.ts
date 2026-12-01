/**
 * Keyframe interpolation for the tract tab's timeline. (In OpenOtonashi this lives in
 * engine-core/automation.ts, shared with the sidecar; Otonashi has no sidecar, so it stands alone.)
 */

function cubicHermite(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const a = 2 * p0 - 5 * p1 + 4 * p2 - p3;
  const b = -p0 + 3 * p1 - 3 * p2 + p3;
  const c = p2 - p0;
  const d = 2 * p1;
  return 0.5 * (a * t * t * t + b * t * t + c * t + d);
}

export interface KeyframePointLike {
  t: number;
  v: number;
}

export type KeyframeInterpolation = 'linear' | 'curve' | 'step';

/**
 * Value of keyframes at `t`: held flat before the first and after the last key, otherwise
 * stepped, linear, or Catmull-Rom ('curve'). Raw value, no clamping. `points` must be non-empty and
 * sorted by `t`. Shared by the tract tab's timeline (sampleKeyframeTrack) and the sidecar's
 * automation (sampleAutomationTrack).
 */
export function interpolateKeyframes(points: ReadonlyArray<KeyframePointLike>, interpolation: KeyframeInterpolation | undefined, t: number): number {
  const first = points[0];
  const last = points[points.length - 1];
  if (t <= first.t) return first.v;
  if (t >= last.t) return last.v;

  if (interpolation === 'step') {
    for (let i = 0; i < points.length - 1; i += 1) {
      if (t >= points[i].t && t < points[i + 1].t) return points[i].v;
    }
    return last.v;
  }

  if (interpolation === 'curve') {
    let i = 0;
    while (i < points.length - 1 && points[i + 1].t < t) i += 1;
    const p0 = i > 0 ? points[i - 1] : points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = i < points.length - 2 ? points[i + 2] : points[i + 1];
    const range = p2.t - p1.t;
    if (range <= 0) return p1.v;
    return cubicHermite(p0.v, p1.v, p2.v, p3.v, (t - p1.t) / range);
  }

  for (let i = 0; i < points.length - 1; i += 1) {
    if (t >= points[i].t && t <= points[i + 1].t) {
      const range = points[i + 1].t - points[i].t;
      if (range <= 0) return points[i].v;
      return points[i].v + (points[i + 1].v - points[i].v) * ((t - points[i].t) / range);
    }
  }
  return first.v;
}

/**
 * The tract tab's timeline track value at `t` (0..1). An empty track reads as its minimum.
 * Between keys, stepped and curved values are clamped to [min, max] (curves can overshoot);
 * linear values and the held edge values are returned as keyed.
 */
export function sampleKeyframeTrack(
  track: { points: ReadonlyArray<KeyframePointLike>; min: number; max: number; interpolation?: KeyframeInterpolation },
  t: number,
): number {
  const pts = track.points;
  if (pts.length === 0) return track.min;
  const value = interpolateKeyframes(pts, track.interpolation, t);
  const inside = t > pts[0].t && t < pts[pts.length - 1].t;
  if (inside && (track.interpolation === 'step' || track.interpolation === 'curve')) {
    return Math.max(track.min, Math.min(track.max, value));
  }
  return value;
}
