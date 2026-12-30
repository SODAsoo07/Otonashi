import { findConsonantPreset } from '../consonant/presets.js';
import type { ConsonantSpec } from '../consonant/types.js';
import { buildFrqCurve, encodeFrq } from '../frq.js';
import { UTAU_SAMPLE_RATE, gainForPeak } from '../utauPcm.js';
import { encodeWav16 } from '../wav.js';
import type { SourceAnalysis } from './analysis.js';
import type { BakedEntry } from './bake.js';
import { checkVoicebank, type VoicebankCheck } from './check.js';
import { JAPANESE_TANDOKU, type TandokuEntry } from './japanese.js';
import { batchimOto, otoLine, standaloneCvOto, type OtoEntry } from './oto.js';
import { BATCHIM_VOWEL_MS } from './korean.js';
import { renderPhonemeSequence, type Phoneme, type PhonemeBoundary } from './sequence.js';
import { encodeShiftJis, isShiftJisSafe } from './sjis.js';
import { aWeightedOffsetDb, speechVowelOffsetDb } from './loudness.js';
import {
  prepareVoicebankSources,
  prepareVoicebankSourcesAsync,
  resolvePreparedVowelSource,
  toMaterialNoiseMap,
  toPreparedVowelSourceMap,
  validateExtraVowelSources,
  type AsyncPrepareOptions,
  type ExtraConsonantSources,
  type ExtraVowelSources,
  type PreparedVowelSourceEntry,
} from './sourceManager.js';
import type { CellTract } from './tractVowel.js';
import type { EnglishVowel } from './english.js';
import type { JapaneseVowel } from '../consonant/vowels.js';
import { renderVowel, type PreparedVowelSource, type VowelMode, type VowelToneOptions } from './vowel.js';
import { JAPANESE_VOWEL_FORMANTS } from '../consonant/vowels.js';

/**
 * Easy mode, end to end (M2 pipeline steps 1-8): sources in, a standalone-CV UTAU voicebank out
 * (wav + frq per mora, Shift_JIS oto.ini / character.txt, character.yaml for OpenUtau, readme)
 * together with the 음원 점검 result. Pure; the UI zips `files`, the sidecar can write them.
 */
export interface MonoSource {
  samples: Float32Array;
  sampleRate: number;
}

/**
 * Per-cell changes on top of the bank settings (the recipe's third layer). Only what the user
 * changed is stored; removing a field returns that cell to the default.
 */
export interface EntryOverride {
  seed?: number;
  /** A full consonant spec (e.g. edited in the advanced consonant generator). */
  consonant?: ConsonantSpec;
  vowelMs?: number;
  /** Easy edit: consonant length multiplier (all segments). */
  consonantScale?: number;
  /** Easy edit: consonant level offset, dB. */
  consonantGainDb?: number;
  /** Easy edit: this cell's naturalness strength (자연스러움 강도), 0..5. */
  level?: number;
  /** Easy edit: CV transition length multiplier. */
  transitionScale?: number;
  /** The vowel edited in the tract tab, kept as its articulator tracks (see tractVowel.ts). */
  tract?: CellTract;
  /**
   * The cell is baked: its audio is a file-rack file edited by hand, used as is (see bake.ts).
   * `gain` is the bank gain it was exported at (divided out so the bank levels it again);
   * `phonemes` are the rendered boundaries realigned to the edited audio. The caller supplies
   * the samples (BakedEntry) when rendering.
   */
  baked?: { fileId: string; gain: number; phonemes: PhonemeBoundary[] };
}

/** The consonant spec a cell renders with: override or preset, then the easy-edit length/level. */
export function cellConsonantSpec(entry: TandokuEntry, override: EntryOverride = {}): ConsonantSpec | undefined {
  if (!entry.consonant) return undefined;
  const base = override.consonant ?? entry.consonantSpec ?? findConsonantPreset(entry.consonant);
  if (!base) return undefined;
  const scale = override.consonantScale ?? 1;
  const gain = override.consonantGainDb ?? 0;
  if (scale === 1 && gain === 0) return base;
  return { ...base, segments: base.segments.map(s => ({ ...s, durationMs: s.durationMs * scale, levelDb: s.levelDb + gain })) };
}

/**
 * How much longer a bank makes its consonants: the user's length times a stretch that grows as
 * the strength falls (up to x1.4 at 0), because a raw-material vowel gives the ear no formant
 * cues and the consonant itself has to carry the syllable.
 */
export const LOW_STRENGTH_CONSONANT_STRETCH = 0.4;
export function consonantLengthFactor(settings: TandokuSettings, level: number): number {
  const low = 1 - Math.max(0, Math.min(1, level / 5));
  return Math.max(0.25, settings.consonantLength ?? 1) * (1 + LOW_STRENGTH_CONSONANT_STRETCH * low);
}

/** Lengthens the parts of a consonant that carry it (noise, aspiration, voicing); closures and bursts keep their length. */
export function scaleConsonantBody(spec: ConsonantSpec, factor: number): ConsonantSpec {
  if (Math.abs(factor - 1) < 1e-6) return spec;
  return {
    ...spec,
    segments: spec.segments.map(s => (s.kind === 'closure' || s.kind === 'burst' ? s : { ...s, durationMs: Math.round(s.durationMs * factor * 10) / 10 })),
  };
}

/**
 * A cell's consonant as the bank actually renders it (bank length and level applied), for
 * showing it in the advanced editor; `withoutBankConsonant` takes them back out of the edited
 * spec so the bank does not apply them twice.
 */
export function withBankConsonant(spec: ConsonantSpec, lengthFactor: number, levelDb: number): ConsonantSpec {
  const scaled = scaleConsonantBody(spec, lengthFactor);
  if (Math.abs(levelDb) < 1e-6) return scaled;
  return {
    ...scaled,
    segments: scaled.segments.map(s => ({
      ...s,
      levelDb: Math.round((s.levelDb + levelDb) * 10) / 10,
      ...(s.kind === 'frication' && s.voiceBarDb !== null ? { voiceBarDb: Math.round((s.voiceBarDb + levelDb) * 10) / 10 } : {}),
    })),
  };
}
export function withoutBankConsonant(spec: ConsonantSpec, lengthFactor: number, levelDb: number): ConsonantSpec {
  return withBankConsonant(spec, lengthFactor > 0 ? 1 / lengthFactor : 1, -levelDb);
}

const loudnessCache = new WeakMap<PreparedTandoku, Map<string, number>>();

/**
 * Consonant level match to the source, dB: how much quieter (negative) or louder the bank's own
 * vowel sounds than a voice vowel of the same RMS. Consonant presets are levels against a voice,
 * so they move by the same amount: a low hum gets softer consonants, a bright rasp louder ones.
 * Clamped to +-10 dB.
 */
export function consonantLoudnessMatchDb(prepared: PreparedTandoku, settings: TandokuSettings, level: number, vowelKey?: string | null): number {
  const vSrc = resolvePreparedVowelSource(prepared, vowelKey);
  const key = `${vSrc === prepared.vowelSource ? 'default' : vowelKey ?? 'default'}|${level}|${settings.material ?? ''}|${settings.vowelMode ?? 'loop'}`;
  let cache = loudnessCache.get(prepared);
  if (!cache) loudnessCache.set(prepared, (cache = new Map()));
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const sr = vSrc.sampleRate;
  const vowel = renderVowel(vSrc, {
    durationMs: 600, formants: JAPANESE_VOWEL_FORMANTS.a, level, material: settings.material, withAttack: false, loopOffset: 0, rmsDb: -18, mode: settings.vowelMode,
  });
  const steady = vowel.subarray(Math.round(sr * 0.1), Math.round(sr * 0.55));
  const match = Math.max(-10, Math.min(10, aWeightedOffsetDb(steady, sr) - speechVowelOffsetDb(vSrc.f0, sr)));
  cache.set(key, match);
  return match;
}

/** Everything added to the consonant presets' levels for this bank: the match plus the user's offset. */
export function consonantLevelDb(prepared: PreparedTandoku, settings: TandokuSettings, level: number, vowelKey?: string | null): number {
  return consonantLoudnessMatchDb(prepared, settings, level, vowelKey) + (settings.consonantGainDb ?? 0);
}

/** Per-vowel consonant level offsets (dB) when custom vowel sources are present; undefined otherwise. */
export function consonantLevelDbByVowel(prepared: PreparedTandoku, settings: TandokuSettings, level: number): Record<string, number> | undefined {
  if (!prepared.vowelSources) return undefined;
  const keys = Object.keys(prepared.vowelSources);
  if (keys.length === 0) return undefined;
  const out: Record<string, number> = {};
  for (const key of keys) out[key] = consonantLevelDb(prepared, settings, level, key);
  return out;
}

/** The recipe: everything needed to re-render the same bank. JSON-serializable apart from audio. */
export interface TandokuSettings {
  /** Voicebank name; kept to ASCII/kana in character.txt (UTAU reads it as Shift_JIS). */
  name: string;
  /** Vowel formant strength (모음 강도), 0..5: how far the vowels take on voice formants. */
  level: number;
  /**
   * Material strength (소재 강도), 0..5: how much of the material the formants shape (5 = the
   * material alone, 0 = material with glottal pulses) and how much of its attack the bursts
   * carry. Missing = 5 - level, the coupling of the earlier single naturalness slider, so older
   * recipes render as before.
   */
  material?: number;
  /** Pitch every vowel is set to, Hz. */
  targetHz: number;
  seed: number;
  vowelMs: number;
  leadMs: number;
  tailMs: number;
  /** Vowel loudness the consonant presets are relative to, dBFS (before the bank-wide gain). */
  vowelRmsDb: number;
  overrides: Record<string, EntryOverride>;
  /** Loop the source's steady stretch (default) or stretch the whole sound after its attack. */
  vowelMode?: VowelMode;
  /**
   * Pitch of the vowel source, Hz, when detection fails or is wrong; null/undefined = detected.
   * The source is shifted from this to `targetHz`.
   */
  sourceHz?: number | null;
  /** Optional per-vowel manual source pitch overrides (Hz), keyed by language vowel key. */
  vowelSourceHz?: Record<string, number | null>;
  /**
   * Even out the source's own pitch wobble (vibrato, glides) after shifting it to the target
   * (default true; sources steadier than 25 cents and hand-set pitches are left alone).
   */
  flattenPitch?: boolean;
  /** Bank-wide consonant length multiplier for the noise / aspiration / voiced parts (default 1). */
  consonantLength?: number;
  /** Bank-wide consonant level offset, dB, on top of the automatic match to the source (default 0). */
  consonantGainDb?: number;
  /** How per-consonant WAV sources are used: 'texture' (Klatt shaping, default) or 'clip' (direct splice). */
  consonantSourceMode?: 'texture' | 'clip';
  /** Raw Direct (Zero-Glottal / Dry-First) mode: disables synthetic glottal pulses and the 80 ms TRANSITION_WET Klatt burst. */
  rawVowelDirect?: boolean;
  /** Preserve each imported consonant clip's relative loudness instead of normalizing to -24 dBFS. */
  consonantPreserveLevel?: boolean;
  /** Vowel keys directly imported from an existing voicebank (skips redundant steady-body formant EQ). */
  directVowelKeys?: string[];
  /** Spectral tilt shelf in dB (-18..+12) at ~1.1 kHz (negative = H1-dominant falsetto/soft). */
  vowelTiltDb?: number;
  /** Airy aspiration noise mix (0..1, 1.4..7.5 kHz bandpass) following the vowel envelope. */
  vowelBreathiness?: number;
  /** Extended voice-color shaping options (nasality, presence, HPF/LPF, H1 boost, drive, breath shape). */
  vowelTone?: VowelToneOptions;
  /** Optional bank-wide CV/VC transition scale override from timbre presets. */
  transitionScale?: number;
  /** Per recording line (CVVC / VCV) seed, set by "re-roll this line"; missing = derived from `seed`. */
  lineSeeds?: Record<string, number>;
  /**
   * Bank-wide vowel shapes edited in the tract tab, used wherever the vowel is sung (CV cells,
   * VC / VV / VCV lines); a cell's own `tract` wins for that cell. Missing = the preset formants.
   */
  vowelTracts?: Partial<Record<JapaneseVowel, CellTract>>;
  /** Bank-wide gender (formant scale): below 1 darker / longer tract, above 1 brighter (default 1). */
  formantScale?: number;
  /** The same for a Korean bank's monophthongs (ㅏ ㅓ ㅗ ㅜ ㅡ ㅣ ㅔ, by romanization). */
  koreanVowelTracts?: Partial<Record<'a' | 'eo' | 'o' | 'u' | 'eu' | 'i' | 'e', CellTract>>;
  /** The same for an English ARPAsing bank's 16 ARPAbet vowels. */
  englishVowelTracts?: Partial<Record<EnglishVowel, CellTract>>;
  /** Optional extra non-lyric parts: breath (`br1`, `br2`), vocal fry (`vf`, `vf {v}`), and ending breaths (`{v} R`). */
  includeExtras?: boolean;
}

export const DEFAULT_TANDOKU_SETTINGS: TandokuSettings = {
  name: 'otonashi-tandoku',
  level: 3,
  targetHz: 261.63,
  seed: 1,
  vowelMs: 500,
  leadMs: 150,
  tailMs: 80,
  vowelRmsDb: -18,
  overrides: {},
};

/** Sources resampled and analysed once; every entry renders from this. */
export interface PreparedTandoku {
  /** Analysis of the default vowel source; `f0` is the hand-set pitch when there is one. */
  analysis: SourceAnalysis;
  /** What pitch detection found on the default vowel source (null = none), whatever was set by hand. */
  detectedF0: number | null;
  /** Consonant noise coloured like the default vowel source (when there is no consonant source). */
  materialNoise?: Float32Array;
  vowelSource: PreparedVowelSource;
  /** Optional per-vowel independently prepared sources, keyed by language vowel key. */
  vowelSources?: Record<string, PreparedVowelSourceEntry>;
  consonantNoise?: Float32Array;
  /** Optional per-consonant resampled noise/texture buffers keyed by language consonant key. */
  consonantNoises?: Record<string, Float32Array>;
  /** Optional per-consonant direct waveform clips for `consonantSourceMode === 'clip'`. */
  consonantClips?: Record<string, Float32Array>;
}

export function prepareTandoku(
  vowel: MonoSource,
  consonant: MonoSource | undefined,
  settings: TandokuSettings,
  extraVowelSources?: ExtraVowelSources,
  extraConsonantSources?: ExtraConsonantSources,
): PreparedTandoku {
  const prepared = prepareVoicebankSources(
    vowel,
    consonant,
    {
      targetHz: settings.targetHz,
      sourceHz: settings.sourceHz,
      vowelSourceHz: settings.vowelSourceHz,
      flattenPitch: settings.flattenPitch,
      consonantPreserveLevel: settings.consonantPreserveLevel,
    },
    extraVowelSources,
    extraConsonantSources,
  );
  const hasExtras = Object.keys(prepared.vowelSources).length > 0;
  const hasExtraConsonants = Object.keys(prepared.consonantNoises).length > 0;
  return {
    analysis: prepared.defaultEntry.analysis,
    detectedF0: prepared.defaultEntry.detectedF0,
    vowelSource: prepared.defaultEntry.vowelSource,
    materialNoise: prepared.defaultEntry.materialNoise,
    vowelSources: hasExtras ? prepared.vowelSources : undefined,
    consonantNoise: prepared.consonantNoise,
    consonantNoises: hasExtraConsonants ? prepared.consonantNoises : undefined,
    consonantClips: hasExtraConsonants ? prepared.consonantClips : undefined,
  };
}

/** Async, cancellable, progress-reporting version of `prepareTandoku`. */
export async function prepareTandokuAsync(
  vowel: MonoSource,
  consonant: MonoSource | undefined,
  settings: TandokuSettings,
  extraVowelSources?: ExtraVowelSources,
  extraConsonantSources?: ExtraConsonantSources,
  asyncOptions?: AsyncPrepareOptions,
): Promise<PreparedTandoku | null> {
  const prepared = await prepareVoicebankSourcesAsync(
    vowel,
    consonant,
    {
      targetHz: settings.targetHz,
      sourceHz: settings.sourceHz,
      vowelSourceHz: settings.vowelSourceHz,
      flattenPitch: settings.flattenPitch,
      consonantPreserveLevel: settings.consonantPreserveLevel,
    },
    extraVowelSources,
    extraConsonantSources,
    asyncOptions,
  );
  if (!prepared) return null;
  const hasExtras = Object.keys(prepared.vowelSources).length > 0;
  const hasExtraConsonants = Object.keys(prepared.consonantNoises).length > 0;
  return {
    analysis: prepared.defaultEntry.analysis,
    detectedF0: prepared.defaultEntry.detectedF0,
    vowelSource: prepared.defaultEntry.vowelSource,
    materialNoise: prepared.defaultEntry.materialNoise,
    vowelSources: hasExtras ? prepared.vowelSources : undefined,
    consonantNoise: prepared.consonantNoise,
    consonantNoises: hasExtraConsonants ? prepared.consonantNoises : undefined,
    consonantClips: hasExtraConsonants ? prepared.consonantClips : undefined,
  };
}

export interface RenderedEntry {
  entry: TandokuEntry;
  /** Before the bank-wide gain. */
  samples: Float32Array;
  phonemes: PhonemeBoundary[];
}

export function tandokuLine(entry: TandokuEntry, settings: TandokuSettings): Phoneme[] {
  const o = settings.overrides[entry.alias] ?? {};
  const vowelMs = o.vowelMs ?? settings.vowelMs;
  const vowelKey = entry.vowelKey ?? entry.korean ?? entry.vowel ?? undefined;
  const line: Phoneme[] = [{ kind: 'rest', ms: settings.leadMs }];
  if (entry.coda) {
    // Batchim ("a k"): the vowel, then the coda (an unreleased closure or a held murmur).
    line.push({ kind: 'vowel', vowel: entry.vowel ?? 'a', vowelKey, ms: BATCHIM_VOWEL_MS, formants: entry.formants, offGlide: entry.offGlide, korean: entry.korean, tract: o.tract });
    // A coda edited in advanced mode (override.consonant) replaces the list's.
    line.push({ kind: 'consonant', id: entry.coda.id, spec: o.consonant ?? entry.coda.spec });
    line.push({ kind: 'rest', ms: settings.tailMs });
    return line;
  }
  if (entry.consonant) {
    const spec = cellConsonantSpec(entry, o);
    line.push({ kind: 'consonant', id: entry.consonant, spec: spec && scaleConsonantBody(spec, consonantLengthFactor(settings, o.level ?? settings.level)), clipScale: o.consonantScale });
  }
  line.push(entry.vowel ? { kind: 'vowel', vowel: entry.vowel, vowelKey, ms: vowelMs, tract: o.tract, formants: entry.formants, glide: entry.glide, offGlide: entry.offGlide, korean: entry.korean } : { kind: 'moraic-nasal', ms: vowelMs });
  line.push({ kind: 'rest', ms: settings.tailMs });
  return line;
}

/**
 * One entry, for instant preview in the grid. Deterministic per (settings.seed or override, alias).
 * A baked cell returns its baked audio unchanged.
 */
export function renderTandokuEntry(prepared: PreparedTandoku, entry: TandokuEntry, settings: TandokuSettings, baked?: BakedEntry): RenderedEntry {
  if (baked) return { entry, samples: baked.samples.slice(), phonemes: baked.phonemes.map(p => ({ ...p })) };
  return renderTandokuLine(prepared, entry, settings, tandokuLine(entry, settings));
}

const JAPANESE_TANDOKU_INDEX = new Map<string, number>();
JAPANESE_TANDOKU.forEach((e, i) => {
  if (!JAPANESE_TANDOKU_INDEX.has(e.alias)) JAPANESE_TANDOKU_INDEX.set(e.alias, i);
});

/** renderTandokuEntry with the cell's line changed by the caller (e.g. a recorded vowel put in). */
export function renderTandokuLine(prepared: PreparedTandoku, entry: TandokuEntry, settings: TandokuSettings, line: Phoneme[]): RenderedEntry {
  // Japanese cells keep their seeds; others (not in that list) take one from the alias.
  const jaIndex = JAPANESE_TANDOKU_INDEX.get(entry.alias) ?? -1;
  const index = jaIndex >= 0 ? jaIndex : [...entry.alias].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 100003;
  const o = settings.overrides[entry.alias] ?? {};
  const seed = o.seed ?? ((settings.seed * 1000003 + Math.max(0, index) * 131) >>> 0);
  const vowelKey = entry.vowelKey ?? entry.korean ?? entry.vowel ?? undefined;
  const r = renderPhonemeSequence(line, {
    vowelSource: prepared.vowelSource,
    vowelSources: toPreparedVowelSourceMap(prepared),
    vowelMaterialNoises: toMaterialNoiseMap(prepared),
    consonantNoise: prepared.consonantNoise,
    consonantNoises: prepared.consonantNoises,
    consonantClips: prepared.consonantClips,
    consonantSourceMode: settings.consonantSourceMode,
    consonantClipScale: consonantLengthFactor(settings, o.level ?? settings.level),
    materialNoise: prepared.materialNoise,
    level: o.level ?? settings.level,
    material: settings.material,
    rawVowelDirect: settings.rawVowelDirect,
    directVowelKeys: settings.directVowelKeys,
    vowelTiltDb: settings.vowelTiltDb,
    vowelBreathiness: settings.vowelBreathiness,
    vowelTone: settings.vowelTone,
    vowelRmsDb: settings.vowelRmsDb,
    vowelMode: settings.vowelMode,
    vowelTracts: settings.vowelTracts,
    koreanVowelTracts: settings.koreanVowelTracts,
    englishVowelTracts: settings.englishVowelTracts,
    formantScale: settings.formantScale,
    consonantLevelDb: consonantLevelDb(prepared, settings, o.level ?? settings.level, vowelKey),
    consonantLevelDbByVowel: consonantLevelDbByVowel(prepared, settings, o.level ?? settings.level),
    seed,
    transitionScale: o.transitionScale ?? settings.transitionScale,
  });
  return { entry, samples: r.samples, phonemes: r.phonemes };
}

export interface VoicebankFile {
  path: string;
  bytes: Uint8Array;
}

export interface TandokuBuildResult {
  files: VoicebankFile[];
  /** The same files made in slices with progress (for an export from the page); null when cancelled. */
  filesAsync: (options?: BuildOptions) => Promise<VoicebankFile[] | null>;
  entries: Array<RenderedEntry & { oto: OtoEntry }>;
  /** Linear gain applied to every entry (loudest peak at -1 dBFS). */
  gain: number;
  check: VoicebankCheck;
  analysis: SourceAnalysis;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

export function buildTandokuVoicebank(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  entries: TandokuEntry[] = JAPANESE_TANDOKU,
  baked: Record<string, BakedEntry> = {},
  format: 'tandoku' | 'ko-cv' = 'tandoku',
): TandokuBuildResult {
  return assembleTandoku(prepared, settings, entries.map(entry => renderTandokuEntry(prepared, entry, settings, baked[entry.alias])), format);
}

/** Cancels a build in progress (set `cancelled`), and reports how far it got. */
export interface BuildOptions {
  signal?: { cancelled: boolean };
  onProgress?: (done: number, total: number) => void;
}

/** Yields to the page so a long build does not freeze it (taps and sliders stay responsive). */
export const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));
/** How long a build renders before yielding, ms. */
const SLICE_MS = 12;

/**
 * renderEach, yielding about every SLICE_MS: the same items as `items.map(render)`, or null when
 * cancelled on the way.
 */
export async function renderSliced<T, R>(items: T[], render: (item: T, index: number) => R, options: BuildOptions = {}, progressOffset = 0, progressTotal = items.length): Promise<R[] | null> {
  const out: R[] = [];
  let sliceStart = Date.now();
  for (let i = 0; i < items.length; i++) {
    if (options.signal?.cancelled) return null;
    out.push(render(items[i], i));
    if (Date.now() - sliceStart > SLICE_MS) {
      options.onProgress?.(progressOffset + i + 1, progressTotal);
      await nextTask();
      sliceStart = Date.now();
    }
  }
  return options.signal?.cancelled ? null : out;
}

/** buildTandokuVoicebank without freezing the page: renders in slices; null when cancelled. */
export async function buildTandokuVoicebankAsync(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  entries: TandokuEntry[] = JAPANESE_TANDOKU,
  baked: Record<string, BakedEntry> = {},
  format: 'tandoku' | 'ko-cv' = 'tandoku',
  options: BuildOptions = {},
): Promise<TandokuBuildResult | null> {
  const rendered = await renderSliced(entries, entry => renderTandokuEntry(prepared, entry, settings, baked[entry.alias]), options);
  if (!rendered) return null;
  await nextTask();
  return options.signal?.cancelled ? null : assembleTandoku(prepared, settings, rendered, format);
}

function assembleTandoku(prepared: PreparedTandoku, settings: TandokuSettings, rendered: RenderedEntry[], format: 'tandoku' | 'ko-cv'): TandokuBuildResult {

  // One gain for the whole bank, so consonant/vowel and entry-to-entry levels are kept.
  let peak = 0;
  for (const r of rendered) for (const v of r.samples) peak = Math.max(peak, Math.abs(v));
  const gain = gainForPeak(peak, -1);
  for (const r of rendered) for (let i = 0; i < r.samples.length; i++) r.samples[i] *= gain;

  const withOto = rendered.map(r => ({
    ...r,
    oto: r.entry.coda
      ? batchimOto(`${r.entry.roman}.wav`, r.entry.alias, r.phonemes, UTAU_SAMPLE_RATE, r.entry.coda.sustained)
      : standaloneCvOto(`${r.entry.roman}.wav`, r.entry.alias, r.phonemes, UTAU_SAMPLE_RATE),
  }));

  const baseCheck = checkVoicebank(withOto.map(r => ({
    alias: r.entry.alias,
    samples: r.samples,
    sampleRate: UTAU_SAMPLE_RATE,
    phonemes: r.phonemes,
    family: cellConsonantSpec(r.entry, settings.overrides[r.entry.alias])?.family ?? null,
    oto: r.oto,
  })), prepared.analysis, { vowelMode: settings.vowelMode, tailLengthSamples: prepared.vowelSource.tail.length });
  const extraIssues = validateExtraVowelSources(prepared, settings.vowelMode);
  const issues = [...baseCheck.issues, ...extraIssues];
  const check: VoicebankCheck = {
    errors: issues.filter(i => i.severity === 'error').length,
    warnings: issues.filter(i => i.severity === 'warning').length,
    issues,
  };

  // The files (wav + frq encoding) are made when first asked for: the check alone doesn't need them.
  let files: VoicebankFile[] | null = null;
  const wavs = () => withOto.map(r => ({ stem: r.entry.roman, samples: r.samples, phonemes: r.phonemes }));
  return {
    get files() {
      return (files ??= voicebankFiles(settings, wavs(), withOto.map(r => r.oto), format));
    },
    filesAsync: async (options?: BuildOptions) => files ?? (files = await voicebankFilesAsync(settings, wavs(), withOto.map(r => r.oto), format, options)),
    entries: withOto,
    gain,
    check,
    analysis: prepared.analysis,
  };
}

export const BANK_FORMATS = {
  tandoku: {
    label: 'Japanese standalone CV (tandoku-on)',
    phonemizer: 'OpenUtau.Plugin.Builtin.JapanesePresampPhonemizer',
  },
  cvvc: {
    label: 'Japanese CVVC (CV + VC / VV / ending aliases)',
    phonemizer: 'OpenUtau.Plugin.Builtin.JapaneseCVVCPhonemizer',
  },
  'ko-cvvc': {
    label: 'Korean CVVC (KO CVVC)',
    phonemizer: 'OpenUtau.Plugin.Builtin.KoreanCVVCPhonemizer',
    encoding: 'utf-8',
  },
  'ko-vcv': {
    label: 'Korean VCV (KO VCV: "- ga" / "a ga" / "n ga" / "l ra" / "a n" / "a R" aliases)',
    phonemizer: 'OpenUtau.Plugin.Builtin.KoreanVCVPhonemizer',
    encoding: 'utf-8',
  },
  'ko-cpv': {
    label: 'Korean C+V (KO C+V)',
    phonemizer: 'OpenUtau.Plugin.KoreanCplusV.KoreanCVPhonemizer',
    encoding: 'utf-8',
    note: 'Requires KoreanC+VPhonemizer.dll (https://github.com/SODAsoo07/UTAU_C-V_Korean). Optional override dictionary: kr-CpV-dict.yaml.',
  },
  vcv: {
    label: 'Japanese VCV (renzokuon: "- か" / "a か" / "a R" aliases)',
    phonemizer: 'OpenUtau.Plugin.Builtin.JapaneseVCVPhonemizer',
  },
  'ko-cv': {
    label: 'Korean standalone CV for KO CV (romanized "ga" / batchim "a k" aliases)',
    phonemizer: 'OpenUtau.Plugin.Builtin.KoreanCVPhonemizer',
    encoding: 'utf-8',
  },
  arpasing: {
    label: 'English ARPAsing diphone voicebank (ARPAbet aliases + CC clusters)',
    phonemizer: 'OpenUtau.Plugin.Builtin.ArpasingPhonemizer',
    encoding: 'utf-8',
  },
  'en-cpv': {
    label: 'English C+V (EN C+V: v, - C, C, C - aliases)',
    phonemizer: 'OpenUtau.Plugin.Builtin.EnglishCpVPhonemizer',
    encoding: 'utf-8',
    note: 'Designed for OpenUtau EN C+V (en-cPv.yaml). If your OpenUtau build does not auto-select the phonemizer, choose EN C+V manually on the track header.',
  },
} as Record<string, { label: string; phonemizer: string; encoding?: 'utf-8'; note?: string }>;

export type VoicebankExportFormat = 'tandoku' | 'cvvc' | 'vcv' | 'ko-cv' | 'ko-cvvc' | 'ko-vcv' | 'ko-cpv' | 'arpasing' | 'en-cpv';

export interface VoicebankWavInput {
  stem: string;
  samples: Float32Array;
  /** Optional rendered phoneme boundaries, keeping rest spans strictly unvoiced in `.frq`. */
  phonemes?: ReadonlyArray<PhonemeBoundary>;
  /** When true (e.g. breath / vocal fry extras), forces every `.frq` frame to `f0 = 0`. */
  unvoiced?: boolean;
}

/**
 * Everything but the audio decisions: wav + frq per file, Shift_JIS oto.ini and character.txt,
 * character.yaml (OpenUtau's encoding and phonemizer), readme.
 */
export function voicebankFiles(
  settings: TandokuSettings,
  wavs: ReadonlyArray<VoicebankWavInput>,
  oto: OtoEntry[],
  format: VoicebankExportFormat,
): VoicebankFile[] {
  return [...wavs.flatMap(w => wavFiles(settings, w)), ...metaFiles(settings, oto, format)];
}

/** voicebankFiles in slices, reporting progress (a Korean bank encodes 372 wavs); null when cancelled. */
export async function voicebankFilesAsync(
  settings: TandokuSettings,
  wavs: ReadonlyArray<VoicebankWavInput>,
  oto: OtoEntry[],
  format: VoicebankExportFormat,
  options: BuildOptions = {},
): Promise<VoicebankFile[] | null> {
  const encoded = await renderSliced([...wavs], w => wavFiles(settings, w), options);
  return encoded ? [...encoded.flat(), ...metaFiles(settings, oto, format)] : null;
}

/** One recording's wav and frq. */
function wavFiles(settings: TandokuSettings, w: VoicebankWavInput): VoicebankFile[] {
  // Voiced/unvoiced-aware FRQ: silence, unvoiced consonants, and breaths stay f0 = 0 while voiced
  // regions track true pitch with settings.targetHz as an octave-locking prior (Moresampler-safe).
  const curve = buildFrqCurve(w.samples, UTAU_SAMPLE_RATE, {
    stepSamples: 256,
    targetHz: settings.targetHz,
    phonemes: w.phonemes,
    unvoiced: w.unvoiced,
  });
  return [
    { path: `${w.stem}.wav`, bytes: encodeWav16({ sampleRate: UTAU_SAMPLE_RATE, channels: [w.samples] }) },
    { path: `${w.stem}_wav.frq`, bytes: new Uint8Array(encodeFrq(curve, 256)) },
  ];
}

/** oto.ini, character.txt / .yaml and the readme. */
function metaFiles(settings: TandokuSettings, oto: OtoEntry[], format: VoicebankExportFormat): VoicebankFile[] {
  const files: VoicebankFile[] = [];
  const meta = BANK_FORMATS[format];
  // Japanese banks stay Shift_JIS (classic UTAU); Korean ones are UTF-8 (OpenUtau, Hangul names).
  const sjis = meta.encoding !== 'utf-8';
  const text = (t: string) => sjis ? encodeShiftJis(t) : utf8(t);
  const safeName = !sjis || isShiftJisSafe(settings.name) ? settings.name : settings.name.replace(/[^\x20-\x7eぁ-んァ-ヶー]/g, '_');
  files.push({ path: 'oto.ini', bytes: text(`${oto.map(otoLine).join('\r\n')}\r\n`) });
  files.push({ path: 'character.txt', bytes: text(`name=${safeName}\r\nimage=\r\nauthor=\r\nweb=\r\n`) });
  files.push({ path: 'character.yaml', bytes: utf8([
    `name: ${JSON.stringify(settings.name)}`,
    `text_file_encoding: ${sjis ? 'shift_jis' : 'utf-8'}`,
    'singer_type: classic',
    `default_phonemizer: ${meta.phonemizer}`,
    '',
  ].join('\n')) });
  files.push({ path: 'readme.txt', bytes: utf8([
    `${settings.name} - ${meta.label} voicebank made with OTONASHI easy mode.`,
    `Pitch: ${settings.targetHz.toFixed(1)} Hz. Formant: ${settings.level}/5. Material: ${settings.material ?? 5 - settings.level}/5. Gender (formant scale): x${(settings.formantScale ?? 1).toFixed(2)}. Seed: ${settings.seed}.`,
    `Files: 44.1 kHz mono 16-bit wav, .frq per wav, oto.ini (${sjis ? 'Shift_JIS' : 'UTF-8'}).`,
    ...(meta.note ? [meta.note] : []),
    '',
  ].join('\r\n')) });
  return files;
}
