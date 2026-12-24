import { findConsonantPreset } from '../consonant/presets.js';
import { glottalSource, renderConsonant } from '../consonant/render.js';
import type { ConsonantSpec, VowelFormants } from '../consonant/types.js';
import { JAPANESE_VOWEL_FORMANTS, type JapaneseVowel } from '../consonant/vowels.js';
import { wsolaStretch } from '../pitchShift.js';
import { removeDcOffsetInPlace, softLimitPeaksInPlace } from '../utauPcm.js';
import { rotatedNoise } from './texture.js';
import { ENGLISH_TRACT_SET, ENGLISH_VOWEL_SHAPES, KOREAN_TRACT_SET, cellTractFormantsAt, type CellTract, type FormantsAt } from './tractVowel.js';
import type { EnglishVowel } from './english.js';
import type { KoreanVowel } from './korean.js';
import { ADAPTIVE_PULSE_MIN, MATERIAL_SHARE, SINGLE_PATH_RICHNESS, extendLoop, flattenEnvelope, renderVowel, sourceFormantRichness, trimToSeamlessLoop, type PreparedVowelSource, type VowelMode, type VowelToneOptions } from './vowel.js';

/**
 * Phoneme-sequence renderer (M2): one recording-list line in, continuous audio and phoneme
 * boundaries out. Standalone CV, CVVC and VCV differ only in their lists and oto templates.
 */
export type Phoneme =
  | { kind: 'rest'; ms: number }
  /**
   * `clip`: a recorded consonant (at the source's rate, level already set) used as is instead of
   * a rendered spec; `joinMs`: its crossfade into the following vowel (default the usual 5 ms).
   */
  | { kind: 'consonant'; id: string; spec?: ConsonantSpec; clip?: Float32Array; joinMs?: number; clipScale?: number }
  /** `tract`: the vowel as edited in the tract tab (keyframe ms from the vowel's start). */
  /**
   * `formants`: the vowel's own (another language's vowel; tract edits then don't apply unless mapped);
   * `glide`: a diphthong's starting formants, glided from as from a previous vowel;
   * `offGlide`: a diphthong's ending formants (e.g. English ay/aw/oy/ey/ow), glided to at the tail;
   * `vowelKey`: canonical language-specific vowel key (e.g. 'a', 'eo', 'iy') for per-vowel source selection.
   */
  /** `recording`: a recorded vowel (source rate, level set) used as is; `ms` and the shaping are then ignored. */
  | {
      kind: 'vowel';
      vowel: JapaneseVowel;
      vowelKey?: string;
      ms: number;
      tract?: CellTract;
      formants?: VowelFormants;
      glide?: VowelFormants;
      /** Optional duration (ms) for `glide` (defaults to GLIDE_MS = 90 ms). */
      glideMs?: number;
      offGlide?: VowelFormants;
      korean?: KoreanVowel;
      recording?: Float32Array;
    }
  /** Moraic nasal ん: a sustained nasal murmur on the vowel source. */
  | { kind: 'moraic-nasal'; ms: number };

export interface PhonemeBoundary {
  label: string;
  kind: Phoneme['kind'];
  start: number;
  end: number;
}

export interface SequenceContext {
  vowelSource: PreparedVowelSource;
  /** Optional per-vowel prepared sources keyed by language vowel key (e.g. 'a', 'i', 'eo', 'iy'). */
  vowelSources?: Record<string, PreparedVowelSource>;
  /** Optional per-vowel material-tinted consonant noise when no consonantNoise is provided. */
  vowelMaterialNoises?: Record<string, Float32Array>;
  /** Optional found sound used as consonant noise (burst / frication / aspiration). */
  consonantNoise?: Float32Array;
  /** Optional per-consonant found sound overrides keyed by consonant id (e.g. 'k', 's', 'ㄱ', 'sh'). */
  consonantNoises?: Record<string, Float32Array>;
  /** Optional per-consonant direct waveform clips used when `consonantSourceMode === 'clip'`. */
  consonantClips?: Record<string, Float32Array>;
  /**
   * Optional preserved original CV recordings keyed by alias (e.g. "k aa", "s iy") for
   * cross-language / line-format CV reuse: splices the authentic consonant + onset transition
   * directly into the following vowel.
   */
  bakedCvs?: Record<string, { samples: Float32Array; phonemes: PhonemeBoundary[] }>;
  /** How per-consonant WAV sources are applied: 'texture' (Klatt shaping, default) or 'clip' (direct splice). */
  consonantSourceMode?: 'texture' | 'clip';
  /** Length multiplier applied to direct consonant clips in 'clip' mode (default 1). */
  consonantClipScale?: number;
  /** Without one: noise coloured like the vowel source (see materialTintedNoise), started per seed. */
  materialNoise?: Float32Array;
  /** Vowel formant strength 0..5 (see renderVowel). */
  level: number;
  /** Material strength 0..5 (see renderVowel); default 5 - level. */
  material?: number;
  /** Raw Direct (Zero-Glottal / Dry-First) mode (see renderVowel). */
  rawVowelDirect?: boolean;
  /**
   * Vowel keys directly extracted from an existing voicebank (human or finished inanimate).
   * Skips redundant formant EQ on those bare monophthongs unless overridden by a tract edit,
   * keeping original tone consistent with preserved CV syllables.
   */
  directVowelKeys?: readonly string[];
  /** Spectral tilt shelf in dB (-18..+12) at ~1.1 kHz for voice color shaping. */
  vowelTiltDb?: number;
  /** Airy breath noise mix (0..1) for falsetto / soft voice colors. */
  vowelBreathiness?: number;
  /** Extended voice-color shaping options (nasality, presence, HPF/LPF, H1 boost, drive, breath shape). */
  vowelTone?: VowelToneOptions;
  /** When true, vowel loops start at sample 0 instead of a seed offset (used for time-aligned TD-PSOLA portamento). */
  fixedLoopStart?: boolean;
  /** Vowel reference loudness (dBFS); consonant presets are relative to it. */
  vowelRmsDb: number;
  seed: number;
  /** Added to every consonant's preset levels, dB (match to the source + user offset); default 0. */
  consonantLevelDb?: number;
  /** Optional per-vowel consonant level offsets (dB) when vowel sources differ in perceptual loudness. */
  consonantLevelDbByVowel?: Record<string, number>;
  /** How vowels reach their length (see VowelMode); default 'loop'. */
  vowelMode?: VowelMode;
  /** Multiplies CV transition lengths (easy-mode "transition speed"; 1 = preset). */
  transitionScale?: number;
  /** Bank-wide vowel shapes edited in the tract tab; a vowel's own `tract` (a cell's) wins. */
  vowelTracts?: Partial<Record<JapaneseVowel, CellTract>>;
  /** The same for Korean monophthongs (vowels with `korean` set). */
  koreanVowelTracts?: Partial<Record<KoreanVowel, CellTract>>;
  /** The same for English ARPAbet vowels (vowels with `vowelKey` in ENGLISH_VOWEL_SHAPES). */
  englishVowelTracts?: Partial<Record<EnglishVowel, CellTract>>;
  /**
   * Bank-wide gender: every formant (vowel targets, glides, consonant loci and the consonants'
   * vowel context) times this; below 1 a longer, darker tract, above 1 a shorter one. Default 1.
   */
  formantScale?: number;
}

export interface SequenceResult {
  samples: Float32Array;
  sampleRate: number;
  phonemes: PhonemeBoundary[];
}

export interface ConsonantLocus {
  f1: number;
  f2: number;
  f3?: number;
  ms: number;
}

const clampHz = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

const STOP_AFFRICATE_IDS = new Set(['p', 'b', 't', 'd', 'k', 'g', 'ts', 'ch', 'j', 'jh']);
const NASAL_IDS = new Set(['m', 'n', 'ng']);
const SONORANT_LIQUID_GLIDE_IDS = new Set(['w', 'y', 'r', 'r_en', 'l', 'dx']);

/**
 * Context-dependent formant locus (locus equations + manner-specific F1 start/end and duration)
 * for CV/VC transitions. Accepts either a JapaneseVowel key or exact VowelFormants (for KO/EN).
 */
export function consonantLocus(
  id: string,
  vowel: JapaneseVowel | VowelFormants,
  position: 'cv' | 'vc' = 'cv',
): ConsonantLocus | null {
  const v = typeof vowel === 'string' ? JAPANESE_VOWEL_FORMANTS[vowel] : vowel;
  const isStopAff = STOP_AFFRICATE_IDS.has(id);
  const isNasal = NASAL_IDS.has(id);
  const isLiqGlide = SONORANT_LIQUID_GLIDE_IDS.has(id);
  const f1 = isStopAff
    ? Math.min(v.f1, Math.max(220, v.f1 * (position === 'vc' ? 0.58 : 0.75)))
    : isNasal
      ? Math.min(v.f1, 300)
      : isLiqGlide
        ? Math.min(v.f1, id === 'y' || id === 'w' ? 340 : 380)
        : Math.min(v.f1, Math.max(240, v.f1 * 0.82));

  if (id === 'w') {
    return { f1, f2: clampHz(360 + 0.35 * v.f2, 700, 1300), ms: position === 'vc' ? 40 : 50 };
  }
  if (['p', 'b', 'm', 'ɸ', 'f', 'v'].includes(id)) {
    return {
      f1,
      f2: clampHz(320 + 0.50 * v.f2, 800, 1650),
      ms: isNasal ? (position === 'vc' ? 40 : 48) : (position === 'vc' ? 38 : 42),
    };
  }
  if (id === 'r_en') {
    return {
      f1,
      f2: clampHz(980 + 0.30 * v.f2, 1200, 1650),
      f3: clampHz(1550 + 0.08 * v.f3, 1550, 1850),
      ms: 50,
    };
  }
  if (['t', 'd', 'n', 's', 'z', 'ts', 'r', 'th', 'dh', 'l', 'dx'].includes(id)) {
    const f2 = clampHz(1180 + 0.36 * v.f2, 1450, 2150);
    const f3 = id === 'l' ? clampHz(v.f3 * 1.08, 2600, 3200) : undefined;
    const ms = id === 'r' || id === 'dx' ? 32 : isNasal ? (position === 'vc' ? 40 : 48) : (position === 'vc' ? 38 : 42);
    return { f1, f2, ...(f3 !== undefined ? { f3 } : {}), ms };
  }
  if (['k', 'g', 'ng'].includes(id)) {
    const isFront = v.f2 > 1650;
    const f2 = isFront
      ? clampHz(v.f2 + (v.f3 - v.f2) * 0.22, 2000, 2750)
      : clampHz(v.f2 + (v.f3 - v.f2) * 0.25, 1250, 2150);
    // Gentle velar pinch: pull F3 smoothly toward F2 without crushing vowel onset contrast.
    const f3 = isFront
      ? Math.max(f2 + 300, Math.min(v.f3, v.f3 - (v.f3 - f2) * 0.20))
      : Math.max(f2 + 380, Math.min(v.f3, v.f3 - (v.f3 - f2) * 0.22));
    return { f1, f2, f3, ms: isNasal ? (position === 'vc' ? 40 : 48) : 45 };
  }
  if (['sh', 'j', 'ch', 'ç', 'y', 'zh', 'jh'].includes(id)) {
    return {
      f1,
      f2: clampHz(1480 + 0.35 * v.f2, 1850, 2450),
      f3: clampHz(v.f3, 2500, 3100),
      ms: id === 'y' ? 35 : (position === 'vc' ? 38 : 40),
    };
  }
  return null;
}

const OVERLAP_MS = 5;
/** Voiced stop / fricative overlap into a following vowel, ms (clamped to ~35% of the consonant). */
const VOICED_STOP_FRIC_CV_OVERLAP_MS = 10;
/** Nasal murmur overlap into a following vowel, ms (keeps bilabial/alveolar murmur distinct while smoothing the seam). */
const NASAL_CV_OVERLAP_MS = 14;
/** Liquid / glide overlap into a following vowel, ms (clamped to ~35% of the consonant). */
const LIQUID_GLIDE_CV_OVERLAP_MS = 18;
/** Preceding vowel overlap into a voiced sonorant consonant, ms (clamped to ~35% of the consonant). */
const VOICED_VC_OVERLAP_MS = 18;
/** Preceding vowel overlap into a voice-bar closure / voiced fricative, ms (clamped to ~35% of the consonant). */
const VOICED_BAR_VC_OVERLAP_MS = 10;
/** Consonant-to-consonant crossfade when consecutive consonants have no closure between them. */
const CC_OVERLAP_MS = 8;
/** Vowel-to-vowel (and vowel-to-ん) crossfade, with a formant glide in the second vowel (M4). */
export const VV_OVERLAP_MS = 40;
const VV_GLIDE_MS = 70;
/** A diphthong's on-glide (y-, w-, ㅢ), from its starting formants to the vowel. */
const GLIDE_MS = 90;
/** VC transition: the vowel's last stretch moves toward the consonant's place (M4). */
const VC_TRANSITION_MS = 40;

const clipVoicingCache = new WeakMap<Float32Array, { voicedHead: boolean; voicedTail: boolean; nasal: boolean }>();

function windowIsVoiced(x: Float32Array, from: number, len: number, sr: number): { voiced: boolean; nasal: boolean } {
  if (len < Math.round(sr * 0.02)) return { voiced: false, nasal: false };
  const end = Math.min(x.length, from + len);
  const n = end - from;
  if (n < 64) return { voiced: false, nasal: false };
  let crossings = 0;
  let energy = 0;
  for (let i = from; i < end; i++) {
    energy += x[i] * x[i];
    if (i > from && ((x[i - 1] >= 0 && x[i] < 0) || (x[i - 1] < 0 && x[i] >= 0))) crossings++;
  }
  if (energy / n < 1e-6) return { voiced: false, nasal: false };
  const zcr = crossings / Math.max(1, n - 1);
  if (zcr > 0.14) return { voiced: false, nasal: false };

  // Normalized autocorrelation peak across 65..900 Hz.
  const minLag = Math.max(4, Math.floor(sr / 900));
  const maxLag = Math.min(Math.floor(n * 0.65), Math.ceil(sr / 65));
  let best = 0;
  for (let lag = minLag; lag <= maxLag; lag += 2) {
    let dot = 0;
    let e1 = 0;
    let e2 = 0;
    const lim = end - lag;
    for (let i = from; i < lim; i += 2) {
      const a = x[i];
      const b = x[i + lag];
      dot += a * b;
      e1 += a * a;
      e2 += b * b;
    }
    const r = e1 > 1e-12 && e2 > 1e-12 ? dot / Math.sqrt(e1 * e2) : 0;
    if (r > best) best = r;
  }
  // Rough low-ZCR nasal proxy: nasal murmurs typically stay below ~0.045 ZCR (~1 kHz).
  return { voiced: best >= 0.45, nasal: zcr < 0.045 };
}

function analyzeClipVoicing(clip: Float32Array, sr: number): { voicedHead: boolean; voicedTail: boolean; nasal: boolean } {
  const hit = clipVoicingCache.get(clip);
  if (hit) return hit;
  const win = Math.min(clip.length, Math.round(sr * 0.04));
  const head = windowIsVoiced(clip, 0, win, sr);
  const tail = windowIsVoiced(clip, Math.max(0, clip.length - win), win, sr);
  const res = { voicedHead: head.voiced, voicedTail: tail.voiced, nasal: head.nasal || tail.nasal };
  clipVoicingCache.set(clip, res);
  return res;
}

const alignPadMsForF0 = (f0: number) => Math.ceil(1000 / Math.max(65, f0)) + 2;

function hasVoicedHead(spec: ConsonantSpec): boolean {
  const first = spec.segments[0];
  if (!first) return false;
  // Phase-align VC overlap only into periodic voiced segments (sonorant voicing or voice-bar
  // closure); frication segments are noise-dominant with their own riseMs ramp.
  if (first.kind === 'voicing') return true;
  if (first.kind === 'closure' && first.voiceBar) return true;
  return false;
}

function vcOverlapMsForSpec(spec: ConsonantSpec | undefined): number {
  if (!spec || !hasVoicedHead(spec)) return 0;
  const first = spec.segments[0];
  if (first.kind === 'voicing') {
    return Math.max(OVERLAP_MS, Math.min(VOICED_VC_OVERLAP_MS, Math.round(first.durationMs * 0.35)));
  }
  return Math.max(OVERLAP_MS, Math.min(VOICED_BAR_VC_OVERLAP_MS, Math.round(first.durationMs * 0.35)));
}

function cvOverlapMsForTail(spec: ConsonantSpec | undefined): number {
  if (!spec) return OVERLAP_MS;
  const last = spec.segments[spec.segments.length - 1];
  if (!last) return OVERLAP_MS;
  if (last.kind === 'voicing') {
    const cap = spec.family === 'sonorant'
      ? (last.nasal ? NASAL_CV_OVERLAP_MS : LIQUID_GLIDE_CV_OVERLAP_MS)
      : VOICED_STOP_FRIC_CV_OVERLAP_MS;
    return Math.max(OVERLAP_MS, Math.min(cap, Math.round(last.durationMs * 0.35)));
  }
  if (last.kind === 'frication' && (last.voiceBarDb !== null || last.voicingDepth > 0.2)) {
    return Math.max(OVERLAP_MS, Math.min(VOICED_STOP_FRIC_CV_OVERLAP_MS, Math.round(last.durationMs * 0.35)));
  }
  return OVERLAP_MS;
}

/** Formants of the moraic nasal's murmur, for gliding out of / into it. */
const NASAL_FORMANTS = { ...JAPANESE_VOWEL_FORMANTS.u, f1: 250, f2: 1300, f3: 2500 };

const voicedKind = (ph: Phoneme | undefined) => ph?.kind === 'vowel' || ph?.kind === 'moraic-nasal';

const voicedExcitationCache = new WeakMap<PreparedVowelSource, { normal?: Float32Array; raw?: Float32Array }>();

function getCachedVoicedExcitation(src: PreparedVowelSource, rawDirect: boolean): Float32Array {
  let slot = voicedExcitationCache.get(src);
  if (!slot) {
    slot = {};
    voicedExcitationCache.set(src, slot);
  }
  const existing = rawDirect ? slot.raw : slot.normal;
  if (existing) return existing;
  const built = voicedExcitation(src, src.sampleRate * 2, rawDirect);
  if (rawDirect) slot.raw = built;
  else slot.normal = built;
  return built;
}

function specNeedsVoice(spec: ConsonantSpec): boolean {
  for (let i = 0; i < spec.segments.length; i++) {
    const seg = spec.segments[i];
    if (seg.kind === 'voicing') return true;
    if (seg.kind === 'closure' && seg.voiceBar) return true;
    if (seg.kind === 'frication' && seg.voiceBarDb !== null) return true;
  }
  return false;
}

function rmsOfArray(x: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / Math.max(1, x.length));
}

export function renderPhonemeSequence(line: Phoneme[], ctx: SequenceContext): SequenceResult {
  const sr = ctx.vowelSource.sampleRate;
  const ms = (x: number) => Math.round((x / 1000) * sr);
  const rawDirect = Boolean(ctx.rawVowelDirect);
  const voiceFor = (src: PreparedVowelSource): Float32Array => getCachedVoicedExcitation(src, rawDirect);
  const vowelKeyOf = (ph: Phoneme | undefined): string | undefined =>
    ph?.kind === 'vowel' ? (ph.vowelKey ?? ph.korean ?? ph.vowel) : undefined;
  const vowelSourceOf = (ph: Phoneme | undefined): PreparedVowelSource => {
    if (ph?.kind === 'vowel' && ctx.vowelSources) {
      const key = vowelKeyOf(ph);
      if (key && ctx.vowelSources[key]) return ctx.vowelSources[key];
      if (ctx.vowelSources[ph.vowel]) return ctx.vowelSources[ph.vowel];
    }
    return ctx.vowelSource;
  };
  const materialNoiseOf = (ph: Phoneme | undefined): Float32Array | undefined => {
    if (ph?.kind === 'vowel' && ctx.vowelMaterialNoises) {
      const key = vowelKeyOf(ph);
      if (key && ctx.vowelMaterialNoises[key]) return ctx.vowelMaterialNoises[key];
      if (ctx.vowelMaterialNoises[ph.vowel]) return ctx.vowelMaterialNoises[ph.vowel];
    }
    return ctx.materialNoise;
  };
  const pieces: Array<{ samples: Float32Array; overlap: number; label: string; kind: Phoneme['kind']; bakedJoinMs?: number; voicedTail?: boolean; cvOverlapMs?: number }> = [];
  // A vowel's shape: its own (a cell's edit), else the bank's for that vowel, else the preset formants.
  // Korean vowels (`korean`) use Korean shapes on the Korean calibration; other vowels with their
  // own `formants` take no tract.
  const englishKeyOf = (ph: Phoneme | undefined): EnglishVowel | undefined =>
    ph?.kind === 'vowel' && ph.vowelKey && ph.vowelKey in ENGLISH_VOWEL_SHAPES ? (ph.vowelKey as EnglishVowel) : undefined;
  const tractOf = (ph: Phoneme | undefined) => {
    if (ph?.kind !== 'vowel') return undefined;
    if (ph.korean) return ph.tract ?? ctx.koreanVowelTracts?.[ph.korean];
    const enKey = englishKeyOf(ph);
    if (enKey) return ph.tract ?? ctx.englishVowelTracts?.[enKey];
    return ph.formants ? undefined : ph.tract ?? ctx.vowelTracts?.[ph.vowel];
  };
  const tractFormantsAt = (ph: Phoneme & { kind: 'vowel' }, tract: CellTract) => {
    if (ph.korean) return cellTractFormantsAt(tract, ph.korean, KOREAN_TRACT_SET);
    const enKey = englishKeyOf(ph);
    if (enKey) return cellTractFormantsAt(tract, enKey, ENGLISH_TRACT_SET);
    return cellTractFormantsAt(tract, ph.vowel);
  };
  const customVoiceCache = new Map<Float32Array, Float32Array | null>();
  const customSonorantVoice = (src: Float32Array, f0: number): Float32Array | null => {
    if (customVoiceCache.has(src)) return customVoiceCache.get(src)!;
    // Short or strongly ramped onset clips (e.g. a 62 ms Japanese 'r' flap extracted from CV)
    // gurgle/croak when looped verbatim by `extendLoop`. Require >= 120 ms and a reasonably
    // steady envelope; otherwise return null so the caller uses the flat, phase-locked vowel voice.
    if (src.length < Math.round(sr * 0.12)) {
      customVoiceCache.set(src, null);
      return null;
    }
    const win = Math.min(Math.round(sr * 0.03), Math.floor(src.length / 3));
    const headRms = rmsOfArray(src.subarray(0, win));
    const tailRms = rmsOfArray(src.subarray(src.length - win));
    if (headRms < 1e-6 || tailRms < 1e-6 || Math.abs(20 * Math.log10(tailRms / headRms)) > 6) {
      customVoiceCache.set(src, null);
      return null;
    }
    const flatLoop = trimToSeamlessLoop(flattenEnvelope(src, sr), sr, f0, true);
    const built = voicedExcitation({ sampleRate: sr, loop: flatLoop, attack: new Float32Array(0), tail: flatLoop, f0 }, sr * 2, Boolean(ctx.rawVowelDirect));
    customVoiceCache.set(src, built);
    return built;
  };
  const fs = ctx.formantScale ?? 1;
  const scaleF = (f: VowelFormants): VowelFormants => fs === 1 ? f : { ...f, f1: f.f1 * fs, f2: f.f2 * fs, f3: f.f3 * fs, f4: f.f4 * fs, f5: f.f5 * fs };
  const formantsOf = (ph: Phoneme & { kind: 'vowel' }, atMs: number) => {
    if (atMs <= 0 && ph.glide) return scaleF(ph.glide);
    if (atMs >= ph.ms && ph.offGlide) return scaleF(ph.offGlide);
    const tract = tractOf(ph);
    if (tract) return scaleF(tractFormantsAt(ph, tract)(atMs).formants);
    return scaleF(ph.formants ?? JAPANESE_VOWEL_FORMANTS[ph.vowel]);
  };
  const scaledAt = (at: FormantsAt): FormantsAt => fs === 1 ? at : ms => {
    const r = at(ms);
    return { formants: scaleF(r.formants), lowpassHz: r.lowpassHz === null ? null : r.lowpassHz * fs };
  };

  line.forEach((ph, index) => {
    const next = line[index + 1];
    const prev = line[index - 1];
    const seed = (ctx.seed + 7919 * (index + 1)) >>> 0;
    if (ph.kind === 'rest') {
      pieces.push({ samples: new Float32Array(ms(ph.ms)), overlap: 0, label: '_', kind: 'rest' });
      return;
    }
    if (ph.kind === 'consonant' && ph.clip) {
      const x = ph.clip.slice();
      if (next?.kind === 'vowel') crossfadeOut(x, ms(Math.max(OVERLAP_MS, ph.joinMs ?? 0)));
      pieces.push({ samples: x, overlap: 0, label: ph.id, kind: 'consonant' });
      return;
    }
    if (ph.kind === 'consonant') {
      const spec = ph.spec ?? findConsonantPreset(ph.id);
      if (!spec) throw new Error(`no consonant preset for "${ph.id}"`);
      // Match voiced excitation and burst texture to the adjacent vowel's source (next vowel for onset, else previous).
      const adjVowel = next?.kind === 'vowel' ? next : prev?.kind === 'vowel' ? prev : undefined;
      const adjSrc = vowelSourceOf(adjVowel);
      const adjNoise = materialNoiseOf(adjVowel);
      const adjKey = vowelKeyOf(adjVowel);
      const cLevelDb = (adjKey && ctx.consonantLevelDbByVowel?.[adjKey] !== undefined)
        ? ctx.consonantLevelDbByVowel[adjKey]
        : (ctx.consonantLevelDb ?? 0);
      const isStrictCoda = !next || next.kind === 'rest';
      const specTotalMs = spec.segments.reduce((acc, seg) => acc + seg.durationMs, 0);
      // Unreleased stop codas (e.g. Korean batchim ㄱ/ㄷ/ㅂ, including ㄱ's closure + damped burst check) and long sustained codas (ㄴ/ㅁ/ㅇ/ㄹ)
      // stay on synthesis so onset bursts never leak into unreleased codas and held murmurs keep full length.
      const isCodaBurstStop = isStrictCoda
        && spec.segments.length === 2
        && spec.segments[0].kind === 'closure'
        && spec.segments[1].kind === 'burst';
      const isUnreleasedCoda = (spec.segments.length > 0 && spec.segments.every(seg => seg.kind === 'closure')) || isCodaBurstStop;
      const isLongSustainedCoda = isStrictCoda && specTotalMs > 260;
      // Cross-language / line-format original CV preservation: when a baked original CV matches
      // this exact consonant + following non-glide vowel (e.g. "k aa" / "k a" / "ㄱ a"), splice its
      // authentic consonant + 16 ms vowel onset directly instead of synthesizing the consonant and CV glide.
      const nextVKey = next?.kind === 'vowel' && !next.glide ? vowelKeyOf(next) : undefined;
      const bakedCvMatch = nextVKey && ctx.bakedCvs && !isStrictCoda
        ? (ctx.bakedCvs[`${ph.id} ${nextVKey}`] ?? ctx.bakedCvs[`${spec.id} ${nextVKey}`])
        : undefined;
      if (bakedCvMatch && bakedCvMatch.samples.length > 0) {
        const bCons = bakedCvMatch.phonemes.find(p => p.kind === 'consonant');
        const bVow = bakedCvMatch.phonemes.find(p => p.kind === 'vowel');
        if (bCons && bVow && bVow.start > bCons.start && bVow.end > bVow.start) {
          const joinMs = 16;
          const tailSamples = Math.min(ms(joinMs), Math.max(0, bVow.end - bVow.start));
          const sliceStart = Math.max(0, bCons.start);
          const sliceEnd = Math.min(bakedCvMatch.samples.length, bVow.start + tailSamples);
          if (sliceEnd - sliceStart >= Math.round(sr * 0.015)) {
            const x = bakedCvMatch.samples.slice(sliceStart, sliceEnd);
            // Match baked vowel loudness to ctx.vowelRmsDb so the splice has zero loudness step.
            const vMeasStart = Math.min(bakedCvMatch.samples.length - 1, bVow.start + Math.round(sr * 0.04));
            const vMeasEnd = Math.max(vMeasStart + 1, Math.min(bakedCvMatch.samples.length, bVow.end - Math.round(sr * 0.03)));
            let vSq = 0;
            for (let k = vMeasStart; k < vMeasEnd; k++) vSq += bakedCvMatch.samples[k] * bakedCvMatch.samples[k];
            const vRms = Math.sqrt(vSq / Math.max(1, vMeasEnd - vMeasStart));
            if (vRms > 1e-6) {
              const g = Math.min(4, Math.max(0.25, Math.pow(10, ctx.vowelRmsDb / 20) / vRms));
              for (let k = 0; k < x.length; k++) x[k] *= g;
            }
            const fadeIn = Math.min(Math.round(sr * 0.003), Math.floor(x.length / 4));
            for (let k = 0; k < fadeIn; k++) x[k] *= k / fadeIn;
            // Only fade tail when followed by a recorded vowel or rest; for synthesized vowels,
            // let `phaseAlignAndCrossfade` apply correlation-compensated equal-power fading on both sides.
            const nextIsSynthVowel = Boolean(next?.kind === 'vowel' && !next.recording);
            if (!nextIsSynthVowel && tailSamples > 2) crossfadeOut(x, tailSamples);
            const prevCons = prev?.kind === 'consonant';
            let overlap = 0;
            if (prevCons && pieces.length > 0) {
              const ccFade = Math.min(ms(CC_OVERLAP_MS), Math.floor(x.length / 3), Math.floor(pieces[pieces.length - 1].samples.length / 3));
              if (ccFade > 2) {
                crossfadeOut(pieces[pieces.length - 1].samples, ccFade);
                crossfadeIn(x, ccFade);
                overlap = ccFade;
              }
            }
            pieces.push({ samples: x, overlap, label: ph.id, kind: 'consonant', bakedJoinMs: Math.max(OVERLAP_MS, Math.round((tailSamples / sr) * 1000)), voicedTail: nextIsSynthVowel });
            return;
          }
        }
      }

      const directClip = ctx.consonantSourceMode === 'clip' && !isUnreleasedCoda && !isLongSustainedCoda
        ? (ctx.consonantClips?.[spec.id] ?? ctx.consonantClips?.[ph.id])
        : undefined;
      if (directClip && directClip.length > 0) {
        const clipScale = Math.max(0.5, Math.min(2.0, (ctx.consonantClipScale ?? 1) * (ph.clipScale ?? 1)));
        let x: Float32Array;
        if (Math.abs(clipScale - 1) > 0.03 && directClip.length >= Math.round(sr * 0.025)) {
          x = wsolaStretch(directClip, sr, clipScale);
          const edgeFade = Math.min(Math.round(sr * 0.003), Math.floor(x.length / 4));
          for (let i = 0; i < edgeFade; i++) {
            const w = i / edgeFade;
            x[i] *= w;
            x[x.length - 1 - i] *= w;
          }
        } else {
          x = directClip.slice();
        }
        const g = Math.pow(10, Math.max(-12, Math.min(12, cLevelDb)) / 20);
        if (Math.abs(g - 1) > 1e-4) for (let i = 0; i < x.length; i++) x[i] *= g;
        const clipVoice = analyzeClipVoicing(x, sr);
        const clipDurMs = (x.length / sr) * 1000;
        const prevCons = prev?.kind === 'consonant';
        let overlap = 0;
        if (!prevCons && voicedKind(prev) && clipVoice.voicedHead && pieces.length > 0) {
          const vcOv = Math.min(
            ms(Math.max(OVERLAP_MS, Math.min(clipVoice.nasal ? 12 : 16, Math.round(clipDurMs * 0.35)))),
            Math.floor(pieces[pieces.length - 1].samples.length / 2),
            Math.floor(x.length / 2),
          );
          if (vcOv > 2) {
            // Re-run correlation-compensated equal-power crossfade without truncating the clip head.
            const prevS = pieces[pieces.length - 1].samples;
            let dot = 0, e1 = 0, e2 = 0;
            const prevStart = prevS.length - vcOv;
            for (let i = 0; i < vcOv; i++) {
              const a = prevS[prevStart + i];
              const b = x[i];
              dot += a * b;
              e1 += a * a;
              e2 += b * b;
            }
            const rho = e1 > 1e-12 && e2 > 1e-12 ? Math.max(0, Math.min(1, dot / Math.sqrt(e1 * e2))) : 0;
            for (let i = 0; i < vcOv; i++) {
              const p = (i + 1) / (vcOv + 1);
              const wa = Math.cos((p * Math.PI) / 2);
              const wb = Math.sin((p * Math.PI) / 2);
              const norm = Math.sqrt(wa * wa + wb * wb + 2 * wa * wb * rho);
              prevS[prevStart + i] *= wa / norm;
              x[i] *= wb / norm;
            }
            overlap = vcOv;
          }
        } else if (prevCons && pieces.length > 0) {
          const ccFade = Math.min(ms(CC_OVERLAP_MS), Math.floor(x.length / 3), Math.floor(pieces[pieces.length - 1].samples.length / 3));
          if (ccFade > 2) {
            crossfadeOut(pieces[pieces.length - 1].samples, ccFade);
            crossfadeIn(x, ccFade);
            overlap = ccFade;
          }
        }
        const nextIsSynthVowel = Boolean(next?.kind === 'vowel' && !next.recording);
        if (next?.kind === 'vowel' && !(nextIsSynthVowel && clipVoice.voicedTail)) {
          crossfadeOut(x, ms(Math.max(OVERLAP_MS, ph.joinMs ?? 0)));
        } else if (isStrictCoda && x.length > ms(25)) {
          // Smoothly release voiced coda clips (e.g. "are" r coda) so rising onset ramps don't cut off abruptly.
          crossfadeOut(x, ms(25));
        }
        const clipCvOvMs = nextIsSynthVowel && clipVoice.voicedTail
          ? Math.max(OVERLAP_MS, Math.min(clipVoice.nasal ? 12 : 16, Math.round(clipDurMs * 0.35)))
          : OVERLAP_MS;
        pieces.push({ samples: x, overlap, label: ph.id, kind: 'consonant', voicedTail: clipVoice.voicedTail, cvOverlapMs: clipCvOvMs });
        return;
      }
      const specificConsonant = ctx.consonantNoises?.[spec.id] ?? ctx.consonantNoises?.[ph.id];
      const noise = specificConsonant ?? ctx.consonantNoise ?? (adjNoise ? rotatedNoise(adjNoise, seed) : undefined);
      const baseSpecForRender = isCodaBurstStop && spec.id === 'ㄱ' && prev?.kind === 'vowel'
        ? (() => {
            const vf = scaleF(prev.formants ?? JAPANESE_VOWEL_FORMANTS[prev.vowel]);
            const isFront = vf.f2 > 1650;
            const peakHz = isFront
              ? Math.round(Math.max(2000, Math.min(2800, (vf.f2 + vf.f3) * 0.5 - 150)))
              : Math.round(Math.max(1100, Math.min(1750, vf.f2 + 250)));
            const lowpassHz = isFront ? Math.min(4800, peakHz + 1700) : Math.min(3400, Math.max(2300, peakHz + 1250));
            return {
              ...spec,
              segments: spec.segments.map(seg => (seg.kind === 'burst' ? { ...seg, peakHz, lowpassHz } : seg)),
            };
          })()
        : spec;
      const prevCons = prev?.kind === 'consonant';
      const startsWithClosure = spec.segments[0]?.kind === 'closure';
      const vcJoinMs = !prevCons && voicedKind(prev) && pieces.length > 0 && hasVoicedHead(baseSpecForRender)
        ? vcOverlapMsForSpec(baseSpecForRender)
        : 0;
      const lastSegRaw = baseSpecForRender.segments[baseSpecForRender.segments.length - 1];
      const nextVowelFormants = next?.kind === 'vowel' ? formantsOf(next, 0) : undefined;
      const nextRawV = next?.kind === 'vowel' && !next.glide && !next.recording
        ? scaleF(next.formants ?? JAPANESE_VOWEL_FORMANTS[next.vowel])
        : undefined;
      const nextCvLocus = next?.kind === 'vowel' && !next.glide && !next.recording
        ? consonantLocus(ph.id, nextRawV ?? scaleF(JAPANESE_VOWEL_FORMANTS[next.vowel]), 'cv')
        : null;
      // Onset nasals release their murmur smoothly into the CV onset target instead of abruptly cutting off.
      const isOnsetNasal = Boolean(
        !isStrictCoda
        && next?.kind === 'vowel'
        && !next.recording
        && baseSpecForRender.family === 'sonorant'
        && lastSegRaw?.kind === 'voicing'
        && lastSegRaw.nasal
        && !lastSegRaw.toVowel,
      );
      const specForRender: ConsonantSpec = isOnsetNasal
        ? {
            ...baseSpecForRender,
            segments: baseSpecForRender.segments.map((seg, si) =>
              si === baseSpecForRender.segments.length - 1 && seg.kind === 'voicing'
                ? { ...seg, toVowel: true }
                : seg,
            ),
          }
        : baseSpecForRender;
      const transitionTarget = nextCvLocus && nextRawV
        ? { f1: nextCvLocus.f1, f2: nextCvLocus.f2, f3: nextCvLocus.f3 ?? nextRawV.f3 }
        : undefined;
      const voice = specNeedsVoice(specForRender)
        ? (specificConsonant && spec.family === 'sonorant' && !isStrictCoda
            ? (customSonorantVoice(specificConsonant, adjSrc.f0) ?? voiceFor(adjSrc))
            : voiceFor(adjSrc))
        : undefined;
      const alignPadMs = vcJoinMs > 0 ? alignPadMsForF0(adjSrc.f0) : 0;
      const renderSpecWithPad: ConsonantSpec = alignPadMs > 0
        ? {
            ...specForRender,
            segments: specForRender.segments.map((seg, si) =>
              si === 0 ? { ...seg, durationMs: seg.durationMs + alignPadMs } : seg,
            ),
          }
        : specForRender;
      const expectedConsMs = specForRender.segments.reduce((acc, seg) => acc + seg.durationMs, 0);
      const r = renderConsonant(renderSpecWithPad, {
        sampleRate: sr,
        vowel: nextVowelFormants ?? (prev?.kind === 'vowel' ? formantsOf(prev, prev.ms) : scaleF(JAPANESE_VOWEL_FORMANTS.a)),
        f0: adjSrc.f0,
        vowelRmsDb: ctx.vowelRmsDb + cLevelDb,
        seed,
        transitionTarget,
        skipLeadingFade: vcJoinMs > 0,
      }, { noise, voice });
      blendSourceAttackIntoBurst(r.samples, r.segments, ctx, adjSrc);
      let consSamples = r.samples;
      let overlap = 0;
      if (vcJoinMs > 0 && pieces.length > 0) {
        const targetLen = Math.max(1, ms(expectedConsMs));
        const ov = Math.min(ms(vcJoinMs), Math.floor(pieces[pieces.length - 1].samples.length / 2), Math.floor(targetLen * 0.5));
        consSamples = phaseAlignAndCrossfade(pieces[pieces.length - 1].samples, consSamples, targetLen, ov, adjSrc.f0, sr, false);
        overlap = ov;
      } else if (prevCons && !startsWithClosure && pieces.length > 0) {
        // Smooth consonant-to-consonant transitions (e.g. English clusters) when no closure separates them.
        const ccFade = Math.min(ms(CC_OVERLAP_MS), Math.floor(consSamples.length / 3), Math.floor(pieces[pieces.length - 1].samples.length / 3));
        if (ccFade > 2) {
          crossfadeOut(pieces[pieces.length - 1].samples, ccFade);
          crossfadeIn(consSamples, ccFade);
          overlap = ccFade;
        }
      }
      // Into a recorded vowel: the consonant's end fades over the join.
      if (next?.kind === 'vowel' && next.recording) crossfadeOut(consSamples, ms(Math.max(OVERLAP_MS, ph.joinMs ?? 0)));
      const lastSeg = specForRender.segments[specForRender.segments.length - 1];
      const voicedTail = Boolean(
        lastSeg
        && (lastSeg.kind === 'voicing'
          || (lastSeg.kind === 'frication' && (lastSeg.voiceBarDb !== null || lastSeg.voicingDepth > 0.2))),
      );
      const cvOvMs = next?.kind === 'vowel' && !next.recording ? cvOverlapMsForTail(specForRender) : OVERLAP_MS;
      pieces.push({ samples: consSamples, overlap, label: ph.id, kind: 'consonant', voicedTail, cvOverlapMs: cvOvMs });
      return;
    }
    const afterVoiced = voicedKind(prev);
    if (ph.kind === 'moraic-nasal') {
      const spec = findConsonantPreset('N')!;
      const nasalSrc = ctx.vowelSources?.['n'] ?? ctx.vowelSource;
      const total = ph.ms + (afterVoiced ? VV_OVERLAP_MS : 0);
      const alignPadMs = afterVoiced && pieces.length > 0 ? alignPadMsForF0(nasalSrc.f0) : 0;
      const scaled: ConsonantSpec = { ...spec, segments: spec.segments.map(s => ({ ...s, durationMs: total + alignPadMs })) };
      const r = renderConsonant(scaled, {
        sampleRate: sr, vowel: scaleF(JAPANESE_VOWEL_FORMANTS.u), f0: nasalSrc.f0, vowelRmsDb: ctx.vowelRmsDb, seed, skipLeadingFade: afterVoiced && pieces.length > 0,
      }, { voice: voiceFor(nasalSrc) });
      let samples = r.samples;
      if (afterVoiced && pieces.length > 0) {
        const targetLen = Math.max(1, ms(total));
        samples = phaseAlignAndCrossfade(pieces[pieces.length - 1].samples, samples, targetLen, ms(VV_OVERLAP_MS), nasalSrc.f0, sr, false);
      }
      if (voicedKind(next)) crossfadeOut(samples, ms(VV_OVERLAP_MS));
      pieces.push({ samples, overlap: afterVoiced ? ms(VV_OVERLAP_MS) : 0, label: 'N', kind: 'moraic-nasal', voicedTail: true, cvOverlapMs: NASAL_CV_OVERLAP_MS });
      return;
    }
    const afterConsonant = prev?.kind === 'consonant';
    const prevBakedJoinMs = afterConsonant && pieces.length > 0 ? (pieces[pieces.length - 1].bakedJoinMs ?? 0) : 0;
    // After a recorded clip or baked CV onset, the vowel fades in smoothly over the clip's crossfade.
    const clipJoinMs = prevBakedJoinMs || (prev?.kind === 'consonant' && (prev.clip || ph.recording) ? Math.max(OVERLAP_MS, prev.joinMs ?? 0) : 0);
    const prevPieceCvOvMs = afterConsonant && pieces.length > 0 && !prevBakedJoinMs && !ph.recording ? (pieces[pieces.length - 1].cvOverlapMs ?? OVERLAP_MS) : OVERLAP_MS;
    const consonantOverlapMs = clipJoinMs || prevPieceCvOvMs;
    if (ph.recording) {
      // A recorded vowel as it is: faded in over the join (or briefly, alone), faded out at its end.
      const x = ph.recording.slice();
      if (afterConsonant) crossfadeIn(x, ms(consonantOverlapMs));
      else crossfadeIn(x, ms(OVERLAP_MS));
      crossfadeOut(x, ms(OVERLAP_MS));
      pieces.push({ samples: x, overlap: afterConsonant ? ms(consonantOverlapMs) : 0, label: ph.vowelKey ?? ph.vowel, kind: 'vowel' });
      return;
    }
    const vSrc = vowelSourceOf(ph);
    const prevVowelSrc = prev?.kind === 'vowel' ? vowelSourceOf(prev) : null;
    const nextVowelSrc = next?.kind === 'vowel' ? vowelSourceOf(next) : null;
    const directVvIn = prev?.kind === 'vowel' && (Boolean(ctx.rawVowelDirect) || (prevVowelSrc !== null && prevVowelSrc !== vSrc));
    const directVvOut = next?.kind === 'vowel' && (Boolean(ctx.rawVowelDirect) || (nextVowelSrc !== null && nextVowelSrc !== vSrc));
    const phFormants = ph.formants ?? JAPANESE_VOWEL_FORMANTS[ph.vowel];
    const locus = afterConsonant && !prevBakedJoinMs ? consonantLocus(prev.id, phFormants, 'cv') : null;
    // What follows shapes the vowel's end: a consonant pulls F2 toward its place (VC); a stop's
    // closure cuts the vowel short; another vowel or ん crossfades into it (VV).
    const nextConsonant = next?.kind === 'consonant' ? next : null;
    const nextSpec = nextConsonant ? nextConsonant.spec ?? findConsonantPreset(nextConsonant.id) : undefined;
    const nextVcOverlapMs = nextConsonant && !nextConsonant.clip ? vcOverlapMsForSpec(nextSpec) : 0;
    const isKoreanKCodaNext = Boolean(
      nextConsonant
      && nextSpec?.id === 'ㄱ'
      && nextSpec.segments.length === 2
      && nextSpec.segments[0].kind === 'closure'
      && nextSpec.segments[1].kind === 'burst',
    );
    const endLocus = isKoreanKCodaNext
      ? (() => {
          const isFront = phFormants.f2 > 1650;
          const fullF2 = isFront ? phFormants.f2 + 40 : phFormants.f2 + 80;
          const fullF3 = isFront
            ? Math.min(phFormants.f3, fullF2 + 520)
            : Math.max(fullF2 + 450, Math.min(phFormants.f3 - 400, 1950 + (phFormants.f2 - 1300) * 0.35));
          // Half-strength VC velar pinch: clear ㄱ cue without sounding clenched/tense like 앆.
          return {
            f1: Math.min(phFormants.f1, Math.max(240, phFormants.f1 * 0.72)),
            f2: phFormants.f2 + (fullF2 - phFormants.f2) * 0.5,
            f3: phFormants.f3 + (fullF3 - phFormants.f3) * 0.5,
            ms: VC_TRANSITION_MS,
          };
        })()
      : nextConsonant ? consonantLocus(nextConsonant.id, phFormants, 'vc') : next?.kind === 'moraic-nasal' ? { f1: Math.min(phFormants.f1, 300), f2: 1800, ms: VC_TRANSITION_MS } : null;
    const intoClosure = nextSpec?.segments[0]?.kind === 'closure';
    const fromFormants = ph.glide
      ? scaleF(ph.glide)
      : prev?.kind === 'vowel'
        ? (directVvIn ? undefined : formantsOf(prev, prev.ms))
        : prev?.kind === 'moraic-nasal'
          ? scaleF(NASAL_FORMANTS)
          : undefined;
    const startGlideMs = ph.glide ? (ph.glideMs ?? GLIDE_MS) : locus ? locus.ms : fromFormants ? VV_GLIDE_MS : undefined;
    const diphthongOffKey = ph.offGlide && ph.vowelKey
      ? ({ ay: 'iy', aw: 'uw', oy: 'iy', ey: 'iy', ow: 'uw' } as Record<string, string>)[ph.vowelKey]
      : undefined;
    const toSource = diphthongOffKey ? ctx.vowelSources?.[diphthongOffKey] : undefined;
    const overlapMs = afterConsonant ? consonantOverlapMs : afterVoiced ? VV_OVERLAP_MS : 0;
    const targetDurMs = ph.ms + overlapMs + nextVcOverlapMs;
    const prevPieceRef = pieces.length > 0 ? pieces[pieces.length - 1] : null;
    const voicedConsonantIn = Boolean(afterConsonant && prevPieceRef?.voicedTail);
    const alignSeamIn = Boolean(prevPieceRef && (directVvIn || voicedConsonantIn || prevBakedJoinMs > 0 || prev?.kind === 'moraic-nasal'));
    const alignPadMs = alignSeamIn ? alignPadMsForF0(vSrc.f0) : 0;
    const phVKey = vowelKeyOf(ph);
    const isDirectImportedVowel = Boolean(
      phVKey
      && ctx.directVowelKeys?.includes(phVKey)
      && !tractOf(ph)
      && !ph.offGlide,
    );
    const effLevel = isDirectImportedVowel ? 0 : ctx.level;
    const effRawDirect = isDirectImportedVowel ? true : ctx.rawVowelDirect;
    let samples = renderVowel(vSrc, {
      durationMs: targetDurMs + alignPadMs,
      formants: scaleF(phFormants),
      level: effLevel,
      material: ctx.material,
      rawDirect: effRawDirect,
      tiltDb: ctx.vowelTiltDb,
      breathiness: ctx.vowelBreathiness,
      tone: ctx.vowelTone,
      vvHeadMs: directVvIn ? VV_GLIDE_MS : undefined,
      locusF1: locus ? locus.f1 * fs : undefined,
      locusF2: locus ? locus.f2 * fs : undefined,
      locusF3: locus?.f3 ? locus.f3 * fs : undefined,
      fromFormants,
      toFormants: ph.offGlide ? scaleF(ph.offGlide) : undefined,
      toSource,
      transitionMs: startGlideMs !== undefined ? startGlideMs * (ctx.transitionScale ?? 1) : undefined,
      endLocusF1: endLocus ? endLocus.f1 * fs : undefined,
      endLocusF2: endLocus ? endLocus.f2 * fs : undefined,
      endLocusF3: endLocus?.f3 ? endLocus.f3 * fs : undefined,
      endTransitionMs: endLocus ? (endLocus.ms ?? VC_TRANSITION_MS) * (ctx.transitionScale ?? 1) : undefined,
      preClosureDamp: Boolean(intoClosure && !nextVcOverlapMs),
      withAttack: !afterConsonant && !afterVoiced,
      fadeInMs: alignSeamIn ? 0 : afterVoiced ? VV_OVERLAP_MS : clipJoinMs || undefined,
      fadeOutMs: directVvOut || next?.kind === 'moraic-nasal' || nextVcOverlapMs > 0 ? 0 : voicedKind(next) ? VV_OVERLAP_MS : intoClosure ? 10 : undefined,
      loopOffset: ctx.fixedLoopStart ? 0 : seed % Math.max(1, vSrc.loop.length),
      rmsDb: ctx.vowelRmsDb,
      mode: ctx.vowelMode,
      formantsAt: tractOf(ph) ? shiftedFormantsAt(scaledAt(tractFormantsAt(ph, tractOf(ph)!)), overlapMs) : undefined,
    });
    if (alignSeamIn && prevPieceRef) {
      const targetLen = Math.max(1, Math.round((targetDurMs / 1000) * sr));
      const ov = Math.min(ms(overlapMs), prevPieceRef.samples.length, targetLen);
      // When `prev` already applied its own fade-out (e.g. moraic-nasal -> vowel), only scale `samples`
      // after phase alignment; otherwise apply correlation-compensated crossfade to both sides.
      const prevAlreadyFaded = prev?.kind === 'moraic-nasal';
      samples = phaseAlignAndCrossfade(prevPieceRef.samples, samples, targetLen, ov, vSrc.f0, sr, prevAlreadyFaded);
    }
    pieces.push({ samples, overlap: afterConsonant ? ms(consonantOverlapMs) : afterVoiced ? ms(VV_OVERLAP_MS) : 0, label: ph.vowelKey ?? ph.vowel, kind: 'vowel', voicedTail: true });
  });

  // Lay pieces end to end; a vowel after a consonant starts `overlap` early and is summed in.
  let total = 0;
  for (const p of pieces) total += p.samples.length - p.overlap;
  const out = new Float32Array(Math.max(1, total));
  const phonemes: PhonemeBoundary[] = [];
  let cursor = 0;
  for (const p of pieces) {
    const at = Math.max(0, cursor - p.overlap);
    for (let i = 0; i < p.samples.length && at + i < out.length; i++) out[at + i] += p.samples[i];
    phonemes.push({ label: p.label, kind: p.kind, start: cursor, end: at + p.samples.length });
    cursor = at + p.samples.length;
  }
  // Clean subsonic/DC drift and tame brief plosive/summed spikes on synthesized lines while leaving
  // "File as is" recorded-vowel lines sample-identical.
  const hasRecordedVowel = line.some(p => p.kind === 'vowel' && Boolean(p.recording));
  if (!hasRecordedVowel) {
    removeDcOffsetInPlace(out, sr, 22);
    softLimitPeaksInPlace(out, -1.5, 3.0);
  }
  return { samples: out, sampleRate: sr, phonemes };
}

/**
 * Excitation for voiced consonant segments (nasal murmur, flap, glides, voice bars): the
 * material loop plus glottal pulses at the same loudness, MATERIAL_SHARE of it material, as in
 * the vowel's formant path. The loop alone gave the resonators too little to shape (a ringing
 * cup has a handful of partials), so at strength 0, where the vowel is that same raw loop,
 * な, ま, ら, や and わ melted into their vowel.
 */
export function voicedExcitation(source: PreparedVowelSource, length: number, rawDirect = false): Float32Array {
  const sr = source.sampleRate;
  const loop = extendLoop(source.loop, length, sr);
  if (rawDirect) return loop;
  const pulses = glottalSource(length, source.f0, sr);
  const loopRms = rmsOfArray(loop);
  const pulseRms = rmsOfArray(pulses);
  if (loopRms < 1e-9 || pulseRms < 1e-9) return loop;
  const g = loopRms / pulseRms;
  // Scale synthetic pulse injection adaptively by source formant richness: sparse materials
  // keep full harmonic support so nasals/glides stay distinct, while rich voices keep their timbre.
  const richness = sourceFormantRichness(source);
  const pulseShare = (1 - MATERIAL_SHARE) * Math.max(ADAPTIVE_PULSE_MIN, 1 - richness / SINGLE_PATH_RICHNESS);
  const out = new Float32Array(length);
  if (pulseShare <= 1e-4) return loop;
  for (let i = 0; i < length; i++) out[i] = loop[i] * (1 - pulseShare) + pulses[i] * g * pulseShare;
  return out;
}

/** A tract's formants on the vowel piece's own clock, which starts `leadMs` before the vowel does. */
function shiftedFormantsAt(at: FormantsAt, leadMs: number): FormantsAt {
  return ms => at(ms - leadMs);
}

/** Raised-cosine fade over the first / last `n` samples, for smooth click-free crossfades. */
function crossfadeIn(x: Float32Array, n: number): void {
  const m = Math.min(n, x.length);
  for (let i = 0; i < m; i++) x[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / m));
}
function crossfadeOut(x: Float32Array, n: number): void {
  const m = Math.min(n, x.length);
  for (let i = 0; i < m; i++) x[x.length - 1 - i] *= 0.5 * (1 - Math.cos((Math.PI * i) / m));
}

/**
 * Phase-aligns `nextSamples` to the tail of `prevPiece` over up to 1 pitch period using normalized
 * cross-correlation, slices it to `targetLen`, and applies a correlation-compensated equal-power
 * crossfade (`1 / sqrt(a^2 + b^2 + 2*a*b*rho)`) so voiced C-V, V-N, and V-V seams never dip or comb.
 */
function phaseAlignAndCrossfade(
  prevPiece: Float32Array,
  nextSamples: Float32Array,
  targetLen: number,
  overlapSamples: number,
  f0: number,
  sr: number,
  prevAlreadyFaded: boolean,
): Float32Array {
  const ov = Math.min(overlapSamples, prevPiece.length, targetLen);
  const maxLag = Math.min(Math.round(sr / Math.max(65, f0)), Math.max(0, nextSamples.length - targetLen));
  let bestLag = 0;
  const alignWin = Math.min(ov, Math.max(32, Math.round((sr / Math.max(65, f0)) * 1.5)));
  if (maxLag > 0 && alignWin >= 32 && prevPiece.length >= ov) {
    const prevStart = prevPiece.length - ov;
    let ePrev = 0;
    for (let k = 0; k < alignWin; k += 2) {
      const v = prevPiece[prevStart + k];
      ePrev += v * v;
    }
    if (ePrev > 1e-12) {
      let bestScore = -Infinity;
      for (let lag = 0; lag <= maxLag; lag += 2) {
        let dot = 0;
        let eNext = 0;
        for (let k = 0; k < alignWin; k += 2) {
          const a = prevPiece[prevStart + k];
          const b = nextSamples[lag + k];
          dot += a * b;
          eNext += b * b;
        }
        const score = dot / Math.sqrt(ePrev * eNext + 1e-12);
        if (score > bestScore) {
          bestScore = score;
          bestLag = lag;
        }
      }
      const fLo = Math.max(0, bestLag - 2);
      const fHi = Math.min(maxLag, bestLag + 2);
      let ePrevFine = 0;
      for (let k = 0; k < alignWin; k++) {
        const v = prevPiece[prevStart + k];
        ePrevFine += v * v;
      }
      bestScore = -Infinity;
      for (let lag = fLo; lag <= fHi; lag++) {
        let dot = 0;
        let eNext = 0;
        for (let k = 0; k < alignWin; k++) {
          const a = prevPiece[prevStart + k];
          const b = nextSamples[lag + k];
          dot += a * b;
          eNext += b * b;
        }
        const score = dot / Math.sqrt(ePrevFine * eNext + 1e-12);
        if (score > bestScore) {
          bestScore = score;
          bestLag = lag;
        }
      }
    }
  }
  const aligned = nextSamples.slice(bestLag, bestLag + targetLen);
  if (ov <= 1) return aligned;

  const prevStart = prevPiece.length - ov;
  if (prevAlreadyFaded) {
    crossfadeIn(aligned, ov);
    return aligned;
  }

  let dot = 0;
  let e1 = 0;
  let e2 = 0;
  for (let i = 0; i < ov; i++) {
    const x = prevPiece[prevStart + i];
    const y = aligned[i];
    dot += x * y;
    e1 += x * x;
    e2 += y * y;
  }
  const rho = e1 > 1e-12 && e2 > 1e-12 ? Math.max(0, Math.min(1, dot / Math.sqrt(e1 * e2))) : 0;
  for (let i = 0; i < ov; i++) {
    const p = (i + 1) / (ov + 1);
    const a = Math.cos((p * Math.PI) / 2);
    const b = Math.sin((p * Math.PI) / 2);
    const norm = Math.sqrt(a * a + b * b + 2 * a * b * rho);
    prevPiece[prevStart + i] *= a / norm;
    aligned[i] *= b / norm;
  }
  return aligned;
}

/**
 * Stop/affricate bursts take on the vowel source's own attack (a tap, a click) with the material
 * strength, so consonants keep the found sound's texture: material 5 = half source attack, half
 * synthetic burst (which carries k / t / p); material 0 = synthetic burst.
 */
function blendSourceAttackIntoBurst(samples: Float32Array, segments: Array<{ kind: string; startSample: number; endSample: number }>, ctx: SequenceContext, vowelSource: PreparedVowelSource = ctx.vowelSource): void {
  // At most half: the synthetic burst carries the place of articulation (k / t / p), so it
  // never disappears entirely, even when the strength asks for the material as it is.
  const amount = 0.5 * Math.max(0, Math.min(1, (ctx.material ?? 5 - ctx.level) / 5));
  const attack = vowelSource.attack;
  if (amount <= 0 || attack.length < 8) return;
  for (const seg of segments) {
    if (seg.kind !== 'burst') continue;
    const n = seg.endSample - seg.startSample;
    const piece = attack.subarray(0, Math.min(n, attack.length));
    const target = rmsOfArray(samples.subarray(seg.startSample, seg.endSample));
    const have = rmsOfArray(piece);
    if (have < 1e-9 || target < 1e-9) continue;
    const g = target / have;
    for (let i = 0; i < n; i++) {
      const src = i < piece.length ? piece[i] * g * (1 - i / n) : 0;
      samples[seg.startSample + i] = samples[seg.startSample + i] * (1 - amount) + src * amount;
    }
  }
}
