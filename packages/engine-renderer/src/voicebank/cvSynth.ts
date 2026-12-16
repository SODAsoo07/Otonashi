/**
 * One consonant + vowel through the voicebank engine (the 자모음 합성기's engine mode): the same
 * phoneme-sequence render as an easy-mode cell, so the consonant follows the vowel, the vowel's
 * formants start from the consonant's place, and level and length are matched to the material.
 * The consonant is any spec (a preset, an edited preset, a custom one) or a recorded clip
 * (any file), which is used as recorded and crossfaded into the engine's vowel. The vowel is a
 * Japanese one, a Korean one (with its glide), a custom one (the user's formants), or the vowel
 * file itself as recorded.
 */
import type { ConsonantSpec, VowelFormants } from '../consonant/types.js';
import { JAPANESE_VOWEL_FORMANTS, type JapaneseVowel } from '../consonant/vowels.js';
import { wsolaStretch } from '../pitchShift.js';
import { UTAU_SAMPLE_RATE, resamplePcm } from '../utauPcm.js';
import { analyzeSource } from './analysis.js';
import { DEFAULT_TANDOKU_SETTINGS, renderTandokuLine, tandokuLine, type MonoSource, type PreparedTandoku, type TandokuSettings } from './build.js';
import type { VowelMode } from './vowel.js';
import type { TandokuEntry } from './japanese.js';
import type { KoreanVowel } from './korean.js';
import { consonantLocus, renderPhonemeSequence, type Phoneme, type PhonemeBoundary } from './sequence.js';
import { toMaterialNoiseMap, toPreparedVowelSourceMap } from './sourceManager.js';

/** Where the consonant is made: sets the vowel's formant transition out of it. */
export type ConsonantPlace = 'auto' | 'labial' | 'alveolar' | 'velar' | 'palatal' | 'none';
export const CONSONANT_PLACES: ConsonantPlace[] = ['auto', 'labial', 'alveolar', 'velar', 'palatal', 'none'];

/** A preset id that stands for each place in the transition table (consonantLocus). */
const PLACE_ID: Record<Exclude<ConsonantPlace, 'auto' | 'none'>, string> = { labial: 'p', alveolar: 't', velar: 'k', palatal: 'sh' };

/** The place a consonant id has in the transition table, or 'none'. */
export function placeOfConsonant(id: string): Exclude<ConsonantPlace, 'auto'> {
  if (!consonantLocus(id, 'a')) return 'none';
  if (['p', 'b', 'm', 'ɸ', 'w'].includes(id)) return 'labial';
  if (['k', 'g'].includes(id)) return 'velar';
  if (['sh', 'j', 'ch', 'ç', 'y'].includes(id)) return 'palatal';
  return 'alveolar';
}

export interface CvSynthSettings {
  /** null: the vowel alone (or the clip, when one is given). */
  consonant: ConsonantSpec | null;
  /** A recorded consonant (see prepareConsonantClip); used instead of `consonant`. */
  consonantClip?: Float32Array;
  /** Name shown for the clip in the boundaries. */
  clipLabel?: string;
  /** The clip's crossfade into the vowel, ms (default 5). */
  joinMs?: number;
  place: ConsonantPlace;
  /** The Japanese vowel, or the nearest one to the vowel below (it picks the CV transition). */
  vowel: JapaneseVowel;
  /** The vowel's own formants (a Korean or custom vowel), a diphthong's start, the Korean monophthong. */
  vowelFormants?: VowelFormants;
  vowelGlide?: VowelFormants;
  koreanVowel?: KoreanVowel;
  /** Name shown for the vowel in the boundaries (default the Japanese vowel). */
  vowelLabel?: string;
  /** The vowel file as recorded (see prepareVowelRecording), used instead of the engine's vowel. */
  vowelRecording?: Float32Array;
  /** Vowel strength 0..5 and material strength 0..5 (missing = 5 - level), as in easy mode. */
  level: number;
  material?: number;
  targetHz: number;
  seed: number;
  vowelMs: number;
  leadMs?: number;
  tailMs?: number;
  vowelMode?: VowelMode;
  /** Consonant length multiplier (noise, aspiration, voicing parts) and level offset, dB. */
  consonantLength?: number;
  consonantGainDb?: number;
  /** CV transition length multiplier. */
  transitionScale?: number;
  /** Gender (formant scale). */
  formantScale?: number;
}

export interface CvSynthResult {
  samples: Float32Array;
  sampleRate: number;
  phonemes: PhonemeBoundary[];
  /** Gain applied so the peak sits at -1 dBFS. */
  gain: number;
}

const ALIAS = 'cv';
const rmsOf = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / Math.max(1, x.length));

/**
 * A recorded consonant ready for the engine: at the bank rate, silence trimmed (5 ms kept on each
 * side), and scaled by the gain that sets the vowel file's steady part to `vowelRmsDb`, so the two
 * recordings keep the loudness they had relative to each other.
 */
export function prepareConsonantClip(clip: MonoSource, vowel: MonoSource, vowelRmsDb = DEFAULT_TANDOKU_SETTINGS.vowelRmsDb): Float32Array {
  const x = resamplePcm(clip.samples, clip.sampleRate, UTAU_SAMPLE_RATE);
  const a = analyzeSource(x, UTAU_SAMPLE_RATE);
  const margin = Math.round(0.005 * UTAU_SAMPLE_RATE);
  const from = Math.max(0, a.start - margin);
  const to = Math.min(x.length, a.end + margin);
  const trimmed = to - from > margin ? x.slice(from, to) : x.slice();
  const va = analyzeSource(vowel.samples, vowel.sampleRate);
  const steady = vowel.samples.subarray(va.stableStart, va.stableEnd);
  const ref = rmsOf(steady.length ? steady : vowel.samples);
  const g = ref > 1e-9 ? Math.pow(10, vowelRmsDb / 20) / ref : 1;
  for (let i = 0; i < trimmed.length; i++) trimmed[i] *= g;
  return trimmed;
}

/** The vowel file used as recorded: at the bank rate, silence trimmed, its steady part at `vowelRmsDb`. */
export function prepareVowelRecording(vowel: MonoSource, vowelRmsDb = DEFAULT_TANDOKU_SETTINGS.vowelRmsDb): Float32Array {
  return prepareConsonantClip(vowel, vowel, vowelRmsDb);
}

/** A user-made vowel: a name and its first three formants (Hz). */
export interface CustomVowel {
  id: string;
  f1: number;
  f2: number;
  f3: number;
}

export const CUSTOM_VOWEL_RANGE = { f1: [150, 1200], f2: [500, 3200], f3: [1500, 4200] } as const;
const clampTo = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));

/** The full formant set the renderer uses for a custom vowel (upper formants and bandwidths as the presets'). */
export function customVowelFormants(v: Pick<CustomVowel, 'f1' | 'f2' | 'f3'>): VowelFormants {
  const f1 = clampTo(v.f1, CUSTOM_VOWEL_RANGE.f1);
  const f2 = Math.max(f1 + 100, clampTo(v.f2, CUSTOM_VOWEL_RANGE.f2));
  const f3 = Math.max(f2 + 200, clampTo(v.f3, CUSTOM_VOWEL_RANGE.f3));
  const f4 = Math.max(3500, f3 + 500);
  return { ...JAPANESE_VOWEL_FORMANTS.a, f1, f2, f3, f4, f5: Math.max(4500, f4 + 800) };
}

/** The Japanese vowel closest to these formants (log F1/F2 distance). */
export function nearestJapaneseVowel(f: Pick<VowelFormants, 'f1' | 'f2'>): JapaneseVowel {
  let best: JapaneseVowel = 'a';
  let bestD = Infinity;
  for (const [v, r] of Object.entries(JAPANESE_VOWEL_FORMANTS) as Array<[JapaneseVowel, VowelFormants]>) {
    const d = Math.log(f.f1 / r.f1) ** 2 + Math.log(f.f2 / r.f2) ** 2;
    if (d < bestD) { best = v; bestD = d; }
  }
  return best;
}

/** A well-formed custom vowel read from storage, or null. */
export function sanitizeCustomVowel(value: unknown): CustomVowel | null {
  if (!value || typeof value !== 'object') return null;
  const c = value as Record<string, unknown>;
  if (typeof c.id !== 'string' || !c.id.trim()) return null;
  const n = (x: unknown, fallback: number, r: readonly [number, number]) => clampTo(typeof x === 'number' && Number.isFinite(x) ? x : fallback, r);
  return { id: c.id.trim().slice(0, 32), f1: n(c.f1, 600, CUSTOM_VOWEL_RANGE.f1), f2: n(c.f2, 1500, CUSTOM_VOWEL_RANGE.f2), f3: n(c.f3, 2600, CUSTOM_VOWEL_RANGE.f3) };
}

/** The engine settings prepareTandoku needs for this synth (pitch, source handling). */
export function cvSynthTandokuSettings(s: CvSynthSettings): TandokuSettings {
  return {
    ...DEFAULT_TANDOKU_SETTINGS,
    level: s.level,
    material: s.material,
    targetHz: s.targetHz,
    seed: s.seed,
    vowelMs: s.vowelMs,
    leadMs: s.leadMs ?? 60,
    tailMs: s.tailMs ?? 60,
    vowelMode: s.vowelMode,
    consonantLength: s.consonantLength,
    consonantGainDb: s.consonantGainDb,
    formantScale: s.formantScale,
    overrides: {
      [ALIAS]: { seed: s.seed, transitionScale: s.transitionScale, ...(s.consonant ? { consonant: s.consonant } : {}) },
    },
  };
}

/** Renders the CV, peak-normalised to -1 dBFS. */
export function renderCvSynth(prepared: PreparedTandoku, s: CvSynthSettings): CvSynthResult {
  const r = s.consonantClip && s.consonantClip.length ? renderClipCv(prepared, s, s.consonantClip) : renderSpecCv(prepared, s);
  let peak = 0;
  for (let i = 0; i < r.samples.length; i++) peak = Math.max(peak, Math.abs(r.samples[i]));
  const gain = peak > 1e-9 ? Math.pow(10, -1 / 20) / peak : 1;
  const samples = new Float32Array(r.samples.length);
  for (let i = 0; i < samples.length; i++) samples[i] = r.samples[i] * gain;
  // Boundaries are labelled with the consonant's and the vowel's own names.
  const name = s.consonantClip?.length ? s.clipLabel ?? 'C' : s.consonant?.id;
  const phonemes = r.phonemes.map(p =>
    p.kind === 'consonant' && name ? { ...p, label: name } : p.kind === 'vowel' && s.vowelLabel ? { ...p, label: s.vowelLabel } : p);
  return { samples, sampleRate: prepared.vowelSource.sampleRate, phonemes, gain };
}

/** A transition-table id for the place: the sound comes from elsewhere, the id only picks the CV transition. */
function placeId(place: Exclude<ConsonantPlace, 'auto'>, name: string): string {
  if (place !== 'none') return PLACE_ID[place];
  return consonantLocus(name, 'a') ? `~${name}` : name;
}

function renderSpecCv(prepared: PreparedTandoku, s: CvSynthSettings) {
  const place = s.consonant ? (s.place === 'auto' ? placeOfConsonant(s.consonant.id) : s.place) : 'none';
  const id = s.consonant ? placeId(place, s.consonant.id) : null;
  const entry: TandokuEntry = {
    alias: ALIAS, roman: ALIAS, consonant: id, vowel: s.vowel, row: ALIAS,
    formants: s.vowelFormants, glide: s.vowelGlide, korean: s.koreanVowel,
  };
  const t = cvSynthTandokuSettings(s);
  return renderTandokuLine(prepared, entry, t, withRecordedVowel(tandokuLine(entry, t), s));
}

/** The vowel file as recorded in place of the engine's vowel (joined over joinMs). */
function withRecordedVowel(line: Phoneme[], s: CvSynthSettings): Phoneme[] {
  const rec = s.vowelRecording;
  if (!rec?.length) return line;
  return line.map(p => p.kind === 'vowel' ? { ...p, recording: rec } : p.kind === 'consonant' ? { ...p, joinMs: s.joinMs } : p);
}

/** The clip as recorded (length and level adjustable), then the engine's vowel. */
function renderClipCv(prepared: PreparedTandoku, s: CvSynthSettings, source: Float32Array) {
  const sr = prepared.vowelSource.sampleRate;
  const t = cvSynthTandokuSettings(s);
  const stretch = Math.max(0.25, Math.min(4, s.consonantLength ?? 1));
  // WSOLA keeps the clip's pitch; too short to hold a grain, it stays as it is.
  let clip = Math.abs(stretch - 1) > 1e-3 && source.length > sr * 0.1 ? wsolaStretch(source, sr, stretch) : source.slice();
  const g = Math.pow(10, (s.consonantGainDb ?? 0) / 20);
  if (g !== 1) clip = clip.map(v => v * g);
  const place = s.place === 'auto' ? 'none' : s.place;
  return renderPhonemeSequence(withRecordedVowel([
    { kind: 'rest', ms: t.leadMs },
    { kind: 'consonant', id: placeId(place, '~clip'), clip, joinMs: s.joinMs },
    { kind: 'vowel', vowel: s.vowel, ms: t.vowelMs, formants: s.vowelFormants, glide: s.vowelGlide, korean: s.koreanVowel },
    { kind: 'rest', ms: t.tailMs },
  ], s), {
    vowelSource: prepared.vowelSource,
    vowelSources: toPreparedVowelSourceMap(prepared),
    vowelMaterialNoises: toMaterialNoiseMap(prepared),
    consonantNoise: prepared.consonantNoise,
    consonantNoises: prepared.consonantNoises,
    materialNoise: prepared.materialNoise,
    level: s.level,
    material: s.material,
    vowelRmsDb: t.vowelRmsDb,
    vowelMode: s.vowelMode,
    formantScale: s.formantScale,
    seed: s.seed,
    transitionScale: s.transitionScale,
  });
}
