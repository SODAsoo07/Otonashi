import { JAPANESE_VOWEL_FORMANTS, type JapaneseVowel } from '../consonant/vowels.js';
import type { VowelFormants } from '../consonant/types.js';
import { interpolateKeyframes, type KeyframeInterpolation } from '../keyframes.js';
import { TRACT_VOWEL_PRESETS, tractFormants, tractNasalLowpassHz, type TractShape } from '../tract.js';
import { renderVowel, type PreparedVowelSource, type VowelMode } from './vowel.js';
import { ENGLISH_VOWEL_FORMANTS, type EnglishVowel } from './english.js';
import { KOREAN_VOWEL_FORMANTS, type KoreanVowel } from './korean.js';

/**
 * A bank cell's vowel as tract-tab parameters (articulator tracks plus the formant scale), so it
 * can be opened in the tract tab, edited there and kept as parameters, not as baked audio.
 *
 * Keyframe times are milliseconds from the vowel's start (negative = inside the consonant), so
 * they stay on the vowel when the consonant or vowel length changes.
 */
export type CellTractTrackId = 'tongueX' | 'tongueY' | 'lips' | 'lipLen' | 'throat' | 'nasal' | 'gender';
export const CELL_TRACT_TRACK_IDS: readonly CellTractTrackId[] = ['tongueX', 'tongueY', 'lips', 'lipLen', 'throat', 'nasal', 'gender'];

export interface CellTractKey {
  ms: number;
  v: number;
}

export interface CellTractTrack {
  points: CellTractKey[];
  interpolation: KeyframeInterpolation;
}

export interface CellTract {
  tracks: Record<CellTractTrackId, CellTractTrack>;
}

/** Each Japanese vowel's starting shape: the tract tab's own preset, so its preset buttons land on it. */
export const JAPANESE_VOWEL_SHAPES: Record<JapaneseVowel, TractShape> = {
  a: TRACT_VOWEL_PRESETS.A,
  i: TRACT_VOWEL_PRESETS.I,
  u: TRACT_VOWEL_PRESETS.U,
  e: TRACT_VOWEL_PRESETS.E,
  o: TRACT_VOWEL_PRESETS.O,
};

/** Korean monophthongs' starting shapes (ㅓ and ㅡ have presets of their own). */
export const KOREAN_VOWEL_SHAPES: Record<KoreanVowel, TractShape> = {
  a: TRACT_VOWEL_PRESETS.A,
  eo: TRACT_VOWEL_PRESETS.EO,
  o: TRACT_VOWEL_PRESETS.O,
  u: TRACT_VOWEL_PRESETS.U,
  eu: TRACT_VOWEL_PRESETS.EU,
  i: TRACT_VOWEL_PRESETS.I,
  e: TRACT_VOWEL_PRESETS.E,
};

/**
 * English ARPAbet vowels' starting vocal-tract shapes (distinct in articulator space so the
 * inverse-distance calibration reproduces every vowel's F1-F3 accurately in the tract tab).
 */
export const ENGLISH_VOWEL_SHAPES: Record<EnglishVowel, TractShape> = {
  aa: { x: 0.22, y: 0.10, lips: 0.86, lipLen: 0.36, nasal: 0.0, throat: 0.16 },
  ae: { x: 0.68, y: 0.16, lips: 0.82, lipLen: 0.28, nasal: 0.0, throat: 0.18 },
  ah: { x: 0.36, y: 0.26, lips: 0.74, lipLen: 0.34, nasal: 0.0, throat: 0.24 },
  ao: { x: 0.16, y: 0.34, lips: 0.44, lipLen: 0.62, nasal: 0.0, throat: 0.36 },
  aw: { x: 0.24, y: 0.14, lips: 0.72, lipLen: 0.44, nasal: 0.0, throat: 0.20 },
  ax: { x: 0.46, y: 0.46, lips: 0.62, lipLen: 0.36, nasal: 0.0, throat: 0.28 },
  ay: { x: 0.32, y: 0.14, lips: 0.84, lipLen: 0.32, nasal: 0.0, throat: 0.16 },
  eh: { x: 0.72, y: 0.48, lips: 0.64, lipLen: 0.32, nasal: 0.0, throat: 0.22 },
  er: { x: 0.42, y: 0.56, lips: 0.42, lipLen: 0.54, nasal: 0.0, throat: 0.42 },
  ey: { x: 0.78, y: 0.64, lips: 0.52, lipLen: 0.28, nasal: 0.0, throat: 0.20 },
  ih: { x: 0.84, y: 0.76, lips: 0.38, lipLen: 0.26, nasal: 0.0, throat: 0.18 },
  iy: { x: 0.96, y: 0.92, lips: 0.18, lipLen: 0.22, nasal: 0.0, throat: 0.14 },
  ow: { x: 0.18, y: 0.48, lips: 0.32, lipLen: 0.72, nasal: 0.0, throat: 0.40 },
  oy: { x: 0.22, y: 0.40, lips: 0.38, lipLen: 0.66, nasal: 0.0, throat: 0.38 },
  uh: { x: 0.28, y: 0.70, lips: 0.30, lipLen: 0.72, nasal: 0.0, throat: 0.44 },
  uw: { x: 0.10, y: 0.88, lips: 0.12, lipLen: 0.90, nasal: 0.0, throat: 0.48 },
};

/** A language's vowels for the tract model: their preset shapes and the bank formants they stand for. */
export interface TractVowelSet {
  shapes: Record<string, TractShape>;
  formants: Record<string, VowelFormants>;
}
export const JAPANESE_TRACT_SET: TractVowelSet = { shapes: JAPANESE_VOWEL_SHAPES, formants: JAPANESE_VOWEL_FORMANTS };
export const KOREAN_TRACT_SET: TractVowelSet = { shapes: KOREAN_VOWEL_SHAPES, formants: KOREAN_VOWEL_FORMANTS };
export const ENGLISH_TRACT_SET: TractVowelSet = { shapes: ENGLISH_VOWEL_SHAPES, formants: ENGLISH_VOWEL_FORMANTS };

const SHAPE_KEY: Record<Exclude<CellTractTrackId, 'gender'>, keyof TractShape> = {
  tongueX: 'x', tongueY: 'y', lips: 'lips', lipLen: 'lipLen', throat: 'throat', nasal: 'nasal',
};

/** A cell vowel held at its preset shape, formant scale 1. */
export function defaultCellTract(vowel: string, set: TractVowelSet = JAPANESE_TRACT_SET): CellTract {
  const shape = set.shapes[vowel];
  const flat = (v: number): CellTractTrack => ({ points: [{ ms: 0, v }], interpolation: 'curve' });
  return {
    tracks: {
      tongueX: flat(shape.x), tongueY: flat(shape.y), lips: flat(shape.lips), lipLen: flat(shape.lipLen),
      throat: flat(shape.throat), nasal: flat(shape.nasal), gender: { points: [{ ms: 0, v: 1 }], interpolation: 'linear' },
    },
  };
}

/** Shape and formant scale at `ms` from the vowel start. */
export function cellTractAt(tract: CellTract, ms: number): { shape: TractShape; gender: number } {
  const at = (id: CellTractTrackId, fallback: number) => {
    const t = tract.tracks[id];
    if (!t || t.points.length === 0) return fallback;
    const points = [...t.points].sort((a, b) => a.ms - b.ms).map(p => ({ t: p.ms, v: p.v }));
    return interpolateKeyframes(points, t.interpolation, ms);
  };
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const shape = {} as TractShape;
  for (const id of Object.keys(SHAPE_KEY) as Array<keyof typeof SHAPE_KEY>) shape[SHAPE_KEY[id]] = clamp(at(id, 0.5));
  return { shape, gender: Math.max(0.5, Math.min(2, at('gender', 1))) };
}

/**
 * Formants for a tract shape in the bank's vowel model. The tract mapping cannot reach every
 * Japanese vowel (its F1 and F3 move together through the lips), so it is calibrated: at each
 * vowel's preset shape the bank's own formants come out exactly, and in between the correction is
 * blended by distance to the presets. Edits move the formants the way they move in the tract tab.
 * Bandwidths and F4 / F5 come from `base` (the cell's vowel), the upper formants scaled by gender.
 */
export function tractVowelFormants(shape: TractShape, gender: number, base: VowelFormants, set: TractVowelSet = JAPANESE_TRACT_SET): VowelFormants {
  const raw = tractFormants(shape, 1);
  const ratio = [0, 0, 0];
  let total = 0;
  for (const v of Object.keys(set.shapes)) {
    const p = set.shapes[v];
    const d2 = (shape.x - p.x) ** 2 + (shape.y - p.y) ** 2 + (shape.lips - p.lips) ** 2 + (shape.lipLen - p.lipLen) ** 2 + (shape.throat - p.throat) ** 2;
    const w = 1 / (d2 * d2 + 1e-9);
    const ref = tractFormants(p, 1);
    const target = set.formants[v];
    ratio[0] += w * (target.f1 / ref[0]);
    ratio[1] += w * (target.f2 / ref[1]);
    ratio[2] += w * (target.f3 / ref[2]);
    total += w;
  }
  return {
    ...base,
    f1: raw[0] * (ratio[0] / total) * gender,
    f2: raw[1] * (ratio[1] / total) * gender,
    f3: raw[2] * (ratio[2] / total) * gender,
    f4: base.f4 * gender,
    f5: base.f5 * gender,
  };
}

/** The vowel's formants (and nasal low-pass, Hz, null when open) at `ms` from its start. */
export type FormantsAt = (ms: number) => { formants: VowelFormants; lowpassHz: number | null };

export function cellTractFormantsAt(tract: CellTract, vowel: string, set: TractVowelSet = JAPANESE_TRACT_SET): FormantsAt {
  const base = set.formants[vowel];
  return ms => {
    const { shape, gender } = cellTractAt(tract, ms);
    return {
      formants: tractVowelFormants(shape, gender, base, set),
      lowpassHz: shape.nasal > 0.001 ? tractNasalLowpassHz(shape.nasal, gender) : null,
    };
  };
}

/**
 * Whether two tracts sound the same: equal shape and formant scale at every 5 ms from 0.5 s
 * before the vowel to 3 s into it (a timeline round trip redraws keys, so keys are not compared).
 */
export function sameCellTract(a: CellTract, b: CellTract): boolean {
  for (let ms = -500; ms <= 3000; ms += 5) {
    const x = cellTractAt(a, ms);
    const y = cellTractAt(b, ms);
    if (Math.abs(x.gender - y.gender) > 1e-4) return false;
    for (const k of Object.keys(x.shape) as Array<keyof TractShape>) if (Math.abs(x.shape[k] - y.shape[k]) > 1e-4) return false;
  }
  return true;
}

/** Whether a tract is still the vowel's untouched preset (then nothing needs keeping). */
export function isDefaultCellTract(tract: CellTract, vowel: string, set: TractVowelSet = JAPANESE_TRACT_SET): boolean {
  return sameCellTract(tract, defaultCellTract(vowel, set));
}

export interface LiveVowelOptions {
  level: number;
  material?: number;
  rmsDb: number;
  mode?: VowelMode;
  /** Loop length, ms (default 400). */
  ms?: number;
}

/**
 * A short, seamlessly looping steady vowel for one tract shape: the tract tab's live sound while
 * the articulators are dragged during a cell / bank-vowel edit (the bank's engine, no consonant).
 */
export function renderLiveTractVowel(source: PreparedVowelSource, vowel: string, shape: TractShape, gender: number, o: LiveVowelOptions, set: TractVowelSet = JAPANESE_TRACT_SET): Float32Array {
  const sr = source.sampleRate;
  const loopMs = o.ms ?? 400;
  const xfade = Math.round(sr * 0.03);
  const base = set.formants[vowel];
  const at = { formants: tractVowelFormants(shape, gender, base, set), lowpassHz: shape.nasal > 0.001 ? tractNasalLowpassHz(shape.nasal, gender) : null };
  const raw = renderVowel(source, {
    durationMs: loopMs + 60 + (xfade / sr) * 1000, formants: at.formants, formantsAt: () => at, level: o.level, material: o.material,
    withAttack: false, fadeInMs: 0, fadeOutMs: 0, loopOffset: 0, rmsDb: o.rmsDb, mode: o.mode,
  });
  // Skip the first 60 ms (filters settling), then fold the tail over the head so the loop has no seam.
  const from = Math.round(sr * 0.06);
  const n = Math.round(sr * loopMs / 1000);
  const out = raw.slice(from, from + n);
  for (let i = 0; i < xfade && from + n + i < raw.length; i++) {
    const w = i / xfade;
    out[i] = out[i] * w + raw[from + n + i] * (1 - w);
  }
  return out;
}

/** A tract-tab timeline track as far as a cell needs it (the tab's AdvTrack fits it). */
export interface TimelineTrackLike {
  id: string;
  points: Array<{ t: number; v: number }>;
  interpolation?: 'linear' | 'curve';
}

/** Tract-tab tracks that belong to a bank cell's vowel (the rest are hidden while editing a cell). */
export const CELL_TRACT_TRACKS: ReadonlySet<string> = new Set(CELL_TRACT_TRACK_IDS);

/**
 * The tract tab's tracks (time 0..1 over `durationSec`) as a cell tract (ms from the vowel's
 * start). Keyframes are kept one for one, so a round trip gives the same timeline back.
 */
export function toCellTract(tracks: TimelineTrackLike[], durationSec: number, vowelStartSec: number): CellTract {
  const out = {} as CellTract['tracks'];
  for (const id of CELL_TRACT_TRACK_IDS) {
    const track = tracks.find(t => t.id === id);
    out[id] = {
      points: (track?.points ?? []).map(p => ({ ms: Math.round((p.t * durationSec - vowelStartSec) * 1e5) / 1e2, v: p.v })),
      interpolation: track?.interpolation ?? 'linear',
    };
  }
  return { tracks: out };
}

/** A cell tract on the tract tab's timeline: the cell's tracks get its keys, the others stay as they are. */
export function fromCellTract<T extends TimelineTrackLike>(tract: CellTract, tracks: T[], durationSec: number, vowelStartSec: number): T[] {
  return tracks.map(track => {
    if (!CELL_TRACT_TRACKS.has(track.id)) return track;
    const cell = tract.tracks[track.id as CellTractTrackId];
    if (!cell || cell.points.length === 0) return track;
    const points = cell.points
      .map(p => ({ t: Math.max(0, Math.min(1, (vowelStartSec + p.ms / 1000) / Math.max(1e-6, durationSec))), v: p.v }))
      .sort((a, b) => a.t - b.t);
    // A single key (an untouched vowel) is drawn as a flat line across the whole cell.
    const drawn = points.length === 1 ? [{ t: 0, v: points[0].v }, { t: 1, v: points[0].v }] : points;
    return { ...track, points: drawn, interpolation: cell.interpolation === 'step' ? 'linear' : cell.interpolation };
  });
}
