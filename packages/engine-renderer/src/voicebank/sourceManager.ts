import { detectYinPitch } from '../pitch.js';
import { pitchShiftFormantPreservingPcm } from '../pitchShift.js';
import { UTAU_SAMPLE_RATE, resamplePcm } from '../utauPcm.js';
import { analyzeSource, type SourceAnalysis } from './analysis.js';
import type { CheckIssue } from './check.js';
import { materialTintedNoise } from './texture.js';
import { prepareVowelSource, type PreparedVowelSource, type VowelMode } from './vowel.js';

/** Raw mono PCM input before resampling/analysis. */
export interface MonoAudioSource {
  samples: Float32Array;
  sampleRate: number;
}

/**
 * Conceptual source mapping for Easy Mode recipes: one default vowel source, optional per-vowel
 * overrides keyed by the language adapter's canonical vowel key, an optional default consonant
 * source, and optional per-consonant overrides keyed by the language adapter's consonant key.
 */
export interface SourceMapping {
  defaultVowelSourceId: string | null;
  vowelSources: Record<string, string | null>;
  consonantSourceId: string | null;
  consonantSources?: Record<string, string | null>;
}

/** Optional per-vowel audio overrides passed to `prepareTandoku` / `prepareVoicebankSources`. */
export type ExtraVowelSources = Record<string, MonoAudioSource | null | undefined>;

/** Optional per-consonant audio overrides passed to `prepareTandoku` / `prepareVoicebankSources`. */
export type ExtraConsonantSources = Record<string, MonoAudioSource | null | undefined>;

/** One independently analysed and pitch-normalized vowel source. */
export interface PreparedVowelSourceEntry {
  /** 'default' or the language vowel key (e.g. 'a', 'i', 'eo', 'iy'). */
  key: string;
  /** Analysis of this source; `f0` is replaced by any manual pitch override. */
  analysis: SourceAnalysis;
  /** Detected pitch before manual override (null when unpitched). */
  detectedF0: number | null;
  /** Pitched, loop/stretch-ready vowel material. */
  vowelSource: PreparedVowelSource;
  /** Material-tinted consonant noise derived from this source (when no consonant source is given). */
  materialNoise?: Float32Array;
}

export interface SourcePrepareOptions {
  targetHz: number;
  sourceHz?: number | null;
  vowelSourceHz?: Record<string, number | null>;
  flattenPitch?: boolean;
  /**
   * When true (set for consonants imported from an existing voicebank), preserves each
   * consonant clip's relative loudness instead of normalizing every clip to -24 dBFS.
   */
  consonantPreserveLevel?: boolean;
}

export interface PreparedSourceSet {
  defaultEntry: PreparedVowelSourceEntry;
  /** Per-vowel prepared sources (only entries explicitly assigned). */
  vowelSources: Record<string, PreparedVowelSourceEntry>;
  consonantNoise?: Float32Array;
  /** Per-consonant resampled noise/texture buffers keyed by language consonant key. */
  consonantNoises: Record<string, Float32Array>;
  /** Per-consonant silence-trimmed, RMS-leveled direct clip buffers (for 'clip' mode). */
  consonantClips: Record<string, Float32Array>;
}

/** Resolves a file-id mapping for a given vowel key, falling back to the default vowel source. */
export function resolveVowelSourceId(mapping: SourceMapping, vowelKey?: string | null): string | null {
  if (vowelKey) {
    const specific = mapping.vowelSources[vowelKey];
    if (specific) return specific;
  }
  return mapping.defaultVowelSourceId;
}

/** Resolves a file-id mapping for a given consonant key, falling back to the default consonant source. */
export function resolveConsonantSourceId(mapping: SourceMapping, consonantKey?: string | null): string | null {
  if (consonantKey) {
    const specific = mapping.consonantSources?.[consonantKey];
    if (specific) return specific;
  }
  return mapping.consonantSourceId;
}

const toUtauRate = (s: MonoAudioSource) => resamplePcm(s.samples, s.sampleRate, UTAU_SAMPLE_RATE);

/**
 * Prepares a resampled consonant WAV for direct clip splicing ('clip' mode): trims leading/trailing
 * silence (5 ms margins), caps length at 240 ms, pitch-matches clearly pitched voiced sonorants
 * (m/n/l/r/w/y) to `targetHz` with formant preservation, applies 3 ms edge fades, and normalizes
 * audible RMS to `targetDb` (-24 dBFS by default, matching consonant presets relative to -18 dBFS vowels).
 */
export function prepareDirectConsonantClip(
  samples44: Float32Array,
  targetDb = -24,
  targetHz?: number,
  preserveRelativeLevel = false,
): Float32Array {
  const sr = UTAU_SAMPLE_RATE;
  const a = analyzeSource(samples44, sr, { skipPitch: true });
  const margin = Math.round(0.005 * sr);
  const from = Math.max(0, a.start - margin);
  const maxSamples = Math.round(0.24 * sr);
  const to = Math.min(samples44.length, Math.min(a.end + margin, from + maxSamples));
  const minSamples = Math.round(0.025 * sr);
  let clip = to - from >= minSamples ? samples44.slice(from, to) : samples44.slice(0, Math.min(samples44.length, maxSamples));

  // Pitch-match clearly pitched low-ZCR voiced sonorants (nasals, liquids, glides) to targetHz
  // while leaving unvoiced bursts/fricatives untouched.
  if (targetHz && targetHz > 50 && clip.length >= Math.round(0.045 * sr)) {
    let crossings = 0;
    for (let i = 1; i < clip.length; i++) {
      if ((clip[i - 1] >= 0 && clip[i] < 0) || (clip[i - 1] < 0 && clip[i] >= 0)) crossings++;
    }
    const zcr = crossings / Math.max(1, clip.length - 1);
    if (zcr < 0.11) {
      const pitchAnalysis = analyzeSource(clip, sr);
      if (pitchAnalysis.f0 && pitchAnalysis.f0 >= 65 && pitchAnalysis.f0 <= 900) {
        const ratio = targetHz / pitchAnalysis.f0;
        if (ratio >= 0.5 && ratio <= 2.0 && Math.abs(ratio - 1) > 0.02) {
          clip = pitchShiftFormantPreservingPcm(clip, sr, ratio, pitchAnalysis.f0);
        }
      }
    }
  }

  // Measure audible frames (> -50 dB) so silent closures don't distort normalization.
  const hop = Math.max(1, Math.round(sr * 0.005));
  let sumSq = 0;
  let count = 0;
  for (let i = 0; i + hop <= clip.length; i += hop) {
    let e = 0;
    for (let j = i; j < i + hop; j++) e += clip[j] * clip[j];
    if (e / hop > 1e-6) { sumSq += e; count += hop; }
  }
  const rms = count > 0 ? Math.sqrt(sumSq / count) : Math.sqrt(clip.reduce((acc, v) => acc + v * v, 0) / Math.max(1, clip.length));
  if (rms > 1e-9) {
    const curDb = 20 * Math.log10(rms);
    // When preserving relative loudness from an imported voicebank, keep the authentic
    // consonant-to-vowel ratio untouched unless it falls outside safe [-42, -12] dBFS bounds.
    const desiredDb = preserveRelativeLevel
      ? Math.max(-42, Math.min(-12, curDb))
      : targetDb;
    if (!preserveRelativeLevel || Math.abs(desiredDb - curDb) > 0.05) {
      const g = Math.min(16, Math.pow(10, desiredDb / 20) / rms);
      for (let i = 0; i < clip.length; i++) clip[i] *= g;
    }
  }
  const fade = Math.min(Math.round(0.003 * sr), Math.floor(clip.length / 4));
  for (let i = 0; i < fade; i++) {
    const w = i / fade;
    clip[i] *= w;
    clip[clip.length - 1 - i] *= w;
  }
  return clip;
}

/** Independently analyses, pitch-shifts and prepares a single vowel WAV source. */
export function prepareSingleVowelSource(
  key: string,
  source: MonoAudioSource,
  hasConsonantSource: boolean,
  targetHz: number,
  manualSourceHz?: number | null,
  flattenPitch = true,
): PreparedVowelSourceEntry {
  const samples = toUtauRate(source);
  const detected = analyzeSource(samples, UTAU_SAMPLE_RATE);
  const manualPitch = Boolean(manualSourceHz && manualSourceHz > 0);
  const analysis = manualPitch ? { ...detected, f0: manualSourceHz! } : detected;
  const vowelSource = prepareVowelSource(samples, analysis, targetHz, {
    flattenPitch: flattenPitch && !manualPitch,
  });
  return {
    key,
    analysis,
    detectedF0: detected.f0,
    vowelSource,
    materialNoise: hasConsonantSource
      ? undefined
      : materialTintedNoise(vowelSource.tail.length ? vowelSource.tail : vowelSource.loop, vowelSource.sampleRate),
  };
}

/**
 * Cross-vowel octave-outlier correction for multi-vowel banks (>= 3 unique auto-detected vowels):
 * if a single vowel's auto-detected F0 jumped to ~2x, ~3x, or ~0.5x of the bank's median F0
 * (a classic octave error that makes that vowel shift down into a dark monster-like voice),
 * fold it back to the bank's octave and re-prepare only that outlier buffer.
 */
function foldCrossVowelOctaveOutliers(
  defaultEntry: PreparedVowelSourceEntry,
  defaultSrc: MonoAudioSource,
  vowelSources: Record<string, PreparedVowelSourceEntry>,
  extraVowelSources: ExtraVowelSources | undefined,
  options: SourcePrepareOptions,
  hasConsonant: boolean,
  flatten: boolean,
): PreparedVowelSourceEntry {
  if (!extraVowelSources) return defaultEntry;
  const autoByBuf = new Map<Float32Array, { src: MonoAudioSource; entry: PreparedVowelSourceEntry; f0: number | null }>();
  if (!(options.sourceHz && options.sourceHz > 0)) {
    autoByBuf.set(defaultSrc.samples, { src: defaultSrc, entry: defaultEntry, f0: defaultEntry.detectedF0 });
  }
  for (const [vKey, src] of Object.entries(extraVowelSources)) {
    if (!src || src.samples.length === 0) continue;
    const manualHz = options.vowelSourceHz?.[vKey];
    if (manualHz && manualHz > 0) continue;
    const entry = vowelSources[vKey];
    if (!entry) continue;
    if (!autoByBuf.has(src.samples)) {
      autoByBuf.set(src.samples, { src, entry, f0: entry.detectedF0 });
    }
  }
  const pitchedF0s = [...autoByBuf.values()]
    .map(v => v.f0)
    .filter((f): f is number => f !== null && f > 0)
    .sort((a, b) => a - b);
  if (pitchedF0s.length < 3) return defaultEntry;

  const medianF0 = pitchedF0s[Math.floor(pitchedF0s.length / 2)];
  const fixedByBuf = new Map<Float32Array, PreparedVowelSourceEntry>();

  for (const [buf, item] of autoByBuf.entries()) {
    let folded: number | null = null;
    if (item.f0 !== null && item.f0 > 0) {
      const r = item.f0 / medianF0;
      if (r >= 1.82 && r <= 2.2) folded = item.f0 / 2;
      else if (r >= 2.75 && r <= 3.25) folded = item.f0 / 3;
      else if (r >= 0.45 && r <= 0.55) folded = item.f0 * 2;
      else if (r > 1.35 || r < 0.74) {
        // Non-octave harmonic lock (e.g. 1.5x fifth / 0.67x): re-check strictly around bank medianF0.
        const samples = toUtauRate(item.src);
        const steady = samples.subarray(item.entry.analysis.stableStart, item.entry.analysis.stableEnd);
        const rescued = detectYinPitch(steady, UTAU_SAMPLE_RATE, {
          minHz: Math.max(50, medianF0 * 0.75),
          maxHz: Math.min(1200, medianF0 * 1.33),
          threshold: 0.24,
        });
        if (rescued !== null) folded = rescued;
      }
    } else {
      // Single vowel missed global YIN (e.g. breathy/quiet): attempt targeted YIN strictly around bank medianF0
      // so a pitched vowel never falls through unshifted and beats against glottalSource/PSOLA.
      const samples = toUtauRate(item.src);
      const steady = samples.subarray(item.entry.analysis.stableStart, item.entry.analysis.stableEnd);
      const rescued = detectYinPitch(steady, UTAU_SAMPLE_RATE, {
        minHz: Math.max(50, medianF0 * 0.72),
        maxHz: Math.min(1200, medianF0 * 1.38),
        threshold: 0.28,
      });
      if (rescued !== null) folded = rescued;
    }
    if (folded !== null && folded >= 50 && folded <= 1200) {
      const samples = toUtauRate(item.src);
      const analysis = { ...item.entry.analysis, f0: folded };
      const vowelSource = prepareVowelSource(samples, analysis, options.targetHz, { flattenPitch: flatten });
      fixedByBuf.set(buf, {
        key: item.entry.key,
        analysis,
        detectedF0: folded,
        vowelSource,
        materialNoise: hasConsonant
          ? undefined
          : materialTintedNoise(vowelSource.tail.length ? vowelSource.tail : vowelSource.loop, vowelSource.sampleRate),
      });
    }
  }
  if (fixedByBuf.size === 0) return defaultEntry;

  let nextDefault = defaultEntry;
  if (!(options.sourceHz && options.sourceHz > 0) && fixedByBuf.has(defaultSrc.samples)) {
    nextDefault = { ...fixedByBuf.get(defaultSrc.samples)!, key: 'default' };
  }
  for (const [vKey, src] of Object.entries(extraVowelSources)) {
    if (!src || (options.vowelSourceHz?.[vKey] ?? 0) > 0) continue;
    const fixed = fixedByBuf.get(src.samples);
    if (fixed) vowelSources[vKey] = { ...fixed, key: vKey };
  }
  return nextDefault;
}

/**
 * Prepares the default vowel source, optional per-vowel overrides, and optional consonant source.
 * Identical PCM buffers with identical pitch settings are analysed and pitch-shifted only once.
 */
export function prepareVoicebankSources(
  defaultVowel: MonoAudioSource,
  consonant: MonoAudioSource | undefined,
  options: SourcePrepareOptions,
  extraVowelSources?: ExtraVowelSources,
  extraConsonantSources?: ExtraConsonantSources,
): PreparedSourceSet {
  const hasConsonant = Boolean(consonant);
  const flatten = options.flattenPitch !== false;
  const defaultEntry = prepareSingleVowelSource(
    'default',
    defaultVowel,
    hasConsonant,
    options.targetHz,
    options.sourceHz,
    flatten,
  );

  const vowelSources: Record<string, PreparedVowelSourceEntry> = {};
  if (extraVowelSources) {
    // Deduplicate identical buffers when multiple vowels share the same uploaded file and manual pitch.
    const cache = new Map<Float32Array, Map<string, PreparedVowelSourceEntry>>();
    const cacheKey = (hz?: number | null) => `${hz ?? ''}`;
    const putCache = (buf: Float32Array, hz: number | null | undefined, entry: PreparedVowelSourceEntry) => {
      let inner = cache.get(buf);
      if (!inner) cache.set(buf, (inner = new Map()));
      inner.set(cacheKey(hz), entry);
    };
    putCache(defaultVowel.samples, options.sourceHz, defaultEntry);

    for (const [vowelKey, src] of Object.entries(extraVowelSources)) {
      if (!src || src.samples.length === 0) continue;
      const manualHz = options.vowelSourceHz?.[vowelKey] ?? null;
      const cached = cache.get(src.samples)?.get(cacheKey(manualHz));
      if (cached) {
        vowelSources[vowelKey] = { ...cached, key: vowelKey };
        continue;
      }
      const entry = prepareSingleVowelSource(
        vowelKey,
        src,
        hasConsonant,
        options.targetHz,
        manualHz,
        flatten,
      );
      putCache(src.samples, manualHz, entry);
      vowelSources[vowelKey] = entry;
    }
  }

  const consonantNoise = consonant ? toUtauRate(consonant) : undefined;
  const consonantNoises: Record<string, Float32Array> = {};
  const consonantClips: Record<string, Float32Array> = {};
  if (extraConsonantSources) {
    const cCache = new Map<Float32Array, { noise: Float32Array; clip: Float32Array }>();
    if (consonant && consonantNoise) {
      cCache.set(consonant.samples, { noise: consonantNoise, clip: prepareDirectConsonantClip(consonantNoise, -24, options.targetHz, Boolean(options.consonantPreserveLevel)) });
    }
    for (const [cKey, src] of Object.entries(extraConsonantSources)) {
      if (!src || src.samples.length === 0) continue;
      let entry = cCache.get(src.samples);
      if (!entry) {
        const noise = toUtauRate(src);
        entry = { noise, clip: prepareDirectConsonantClip(noise, -24, options.targetHz, Boolean(options.consonantPreserveLevel)) };
        cCache.set(src.samples, entry);
      }
      consonantNoises[cKey] = entry.noise;
      consonantClips[cKey] = entry.clip;
    }
  }

  const finalDefaultEntry = foldCrossVowelOctaveOutliers(
    defaultEntry,
    defaultVowel,
    vowelSources,
    extraVowelSources,
    options,
    hasConsonant,
    flatten,
  );

  return {
    defaultEntry: finalDefaultEntry,
    vowelSources,
    consonantNoise,
    consonantNoises,
    consonantClips,
  };
}

export interface AsyncPrepareOptions {
  signal?: { cancelled: boolean };
  onProgress?: (done: number, total: number) => void;
}

const yieldTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/**
 * Async version of `prepareVoicebankSources`: yields between unique sources so cancellation
 * and progress updates happen smoothly both in a Web Worker and on a main-thread fallback.
 */
export async function prepareVoicebankSourcesAsync(
  defaultVowel: MonoAudioSource,
  consonant: MonoAudioSource | undefined,
  options: SourcePrepareOptions,
  extraVowelSources?: ExtraVowelSources,
  extraConsonantSources?: ExtraConsonantSources,
  asyncOptions: AsyncPrepareOptions = {},
): Promise<PreparedSourceSet | null> {
  const hasConsonant = Boolean(consonant);
  const flatten = options.flattenPitch !== false;
  const uniqueVowelBufs = new Set<Float32Array>([defaultVowel.samples]);
  if (extraVowelSources) {
    for (const src of Object.values(extraVowelSources)) {
      if (src && src.samples.length > 0) uniqueVowelBufs.add(src.samples);
    }
  }
  const uniqueConsBufs = new Set<Float32Array>();
  if (consonant && consonant.samples.length > 0) uniqueConsBufs.add(consonant.samples);
  if (extraConsonantSources) {
    for (const src of Object.values(extraConsonantSources)) {
      if (src && src.samples.length > 0) uniqueConsBufs.add(src.samples);
    }
  }
  const totalSteps = uniqueVowelBufs.size + (uniqueConsBufs.size > 0 ? 1 : 0);
  let doneSteps = 0;

  if (asyncOptions.signal?.cancelled) return null;
  const defaultEntry = prepareSingleVowelSource(
    'default',
    defaultVowel,
    hasConsonant,
    options.targetHz,
    options.sourceHz,
    flatten,
  );
  doneSteps += 1;
  asyncOptions.onProgress?.(doneSteps, totalSteps);
  await yieldTask();
  if (asyncOptions.signal?.cancelled) return null;

  const vowelSources: Record<string, PreparedVowelSourceEntry> = {};
  if (extraVowelSources) {
    const cache = new Map<Float32Array, Map<string, PreparedVowelSourceEntry>>();
    const cacheKey = (hz: number | null | undefined) => (hz ? hz.toFixed(3) : 'auto');
    const putCache = (buf: Float32Array, hz: number | null | undefined, entry: PreparedVowelSourceEntry) => {
      let inner = cache.get(buf);
      if (!inner) cache.set(buf, (inner = new Map()));
      inner.set(cacheKey(hz), entry);
    };
    putCache(defaultVowel.samples, options.sourceHz, defaultEntry);

    for (const [vowelKey, src] of Object.entries(extraVowelSources)) {
      if (asyncOptions.signal?.cancelled) return null;
      if (!src || src.samples.length === 0) continue;
      const manualHz = options.vowelSourceHz?.[vowelKey] ?? null;
      const cached = cache.get(src.samples)?.get(cacheKey(manualHz));
      if (cached) {
        vowelSources[vowelKey] = { ...cached, key: vowelKey };
        continue;
      }
      const entry = prepareSingleVowelSource(
        vowelKey,
        src,
        hasConsonant,
        options.targetHz,
        manualHz,
        flatten,
      );
      putCache(src.samples, manualHz, entry);
      vowelSources[vowelKey] = entry;
      doneSteps = Math.min(totalSteps, doneSteps + 1);
      asyncOptions.onProgress?.(doneSteps, totalSteps);
      await yieldTask();
    }
  }
  if (asyncOptions.signal?.cancelled) return null;

  const consonantNoise = consonant ? toUtauRate(consonant) : undefined;
  const consonantNoises: Record<string, Float32Array> = {};
  const consonantClips: Record<string, Float32Array> = {};
  if (extraConsonantSources) {
    const cCache = new Map<Float32Array, { noise: Float32Array; clip: Float32Array }>();
    if (consonant && consonantNoise) {
      cCache.set(consonant.samples, { noise: consonantNoise, clip: prepareDirectConsonantClip(consonantNoise, -24, options.targetHz, Boolean(options.consonantPreserveLevel)) });
    }
    let processedCons = 0;
    for (const [cKey, src] of Object.entries(extraConsonantSources)) {
      if (asyncOptions.signal?.cancelled) return null;
      if (!src || src.samples.length === 0) continue;
      let entry = cCache.get(src.samples);
      if (!entry) {
        const noise = toUtauRate(src);
        entry = { noise, clip: prepareDirectConsonantClip(noise, -24, options.targetHz, Boolean(options.consonantPreserveLevel)) };
        cCache.set(src.samples, entry);
        processedCons += 1;
        if (processedCons % 4 === 0) await yieldTask();
      }
      consonantNoises[cKey] = entry.noise;
      consonantClips[cKey] = entry.clip;
    }
  }
  if (uniqueConsBufs.size > 0) {
    asyncOptions.onProgress?.(totalSteps, totalSteps);
  }
  if (asyncOptions.signal?.cancelled) return null;

  const finalDefaultEntry = foldCrossVowelOctaveOutliers(
    defaultEntry,
    defaultVowel,
    vowelSources,
    extraVowelSources,
    options,
    hasConsonant,
    flatten,
  );

  return {
    defaultEntry: finalDefaultEntry,
    vowelSources,
    consonantNoise,
    consonantNoises,
    consonantClips,
  };
}

/** Minimal shape shared by PreparedTandoku and PreparedSourceSet for vowel source resolution. */
export interface VowelSourceContainer {
  analysis: SourceAnalysis;
  detectedF0: number | null;
  vowelSource: PreparedVowelSource;
  materialNoise?: Float32Array;
  vowelSources?: Record<string, PreparedVowelSourceEntry>;
  consonantNoise?: Float32Array;
  consonantNoises?: Record<string, Float32Array>;
  consonantClips?: Record<string, Float32Array>;
}

/** Resolves the consonant noise buffer for `consonantKey`, falling back to the default consonantNoise. */
export function resolveConsonantNoise(prepared: VowelSourceContainer, consonantKey?: string | null): Float32Array | undefined {
  if (consonantKey && prepared.consonantNoises?.[consonantKey]) {
    return prepared.consonantNoises[consonantKey];
  }
  return prepared.consonantNoise;
}

/** Returns all consonant keys that have an explicit per-consonant source assigned. */
export function listCustomConsonantSourceKeys(prepared: VowelSourceContainer): string[] {
  return prepared.consonantNoises ? Object.keys(prepared.consonantNoises) : [];
}

/** Resolves the prepared vowel source entry for `vowelKey`, falling back to the default source. */
export function resolveVowelEntry(prepared: VowelSourceContainer, vowelKey?: string | null): PreparedVowelSourceEntry {
  if (vowelKey && prepared.vowelSources?.[vowelKey]) {
    return prepared.vowelSources[vowelKey];
  }
  return {
    key: 'default',
    analysis: prepared.analysis,
    detectedF0: prepared.detectedF0,
    vowelSource: prepared.vowelSource,
    materialNoise: prepared.materialNoise,
  };
}

/** Resolves the PreparedVowelSource for `vowelKey`, falling back to the default vowel source. */
export function resolvePreparedVowelSource(prepared: VowelSourceContainer, vowelKey?: string | null): PreparedVowelSource {
  return resolveVowelEntry(prepared, vowelKey).vowelSource;
}

/** Extracts a plain map of PreparedVowelSource by vowel key for `SequenceContext`. */
export function toPreparedVowelSourceMap(prepared: VowelSourceContainer): Record<string, PreparedVowelSource> | undefined {
  if (!prepared.vowelSources) return undefined;
  const entries = Object.entries(prepared.vowelSources);
  if (entries.length === 0) return undefined;
  const map: Record<string, PreparedVowelSource> = {};
  for (const [k, v] of entries) map[k] = v.vowelSource;
  return map;
}

/** Extracts a plain map of material-tinted consonant noise by vowel key for `SequenceContext`. */
export function toMaterialNoiseMap(prepared: VowelSourceContainer): Record<string, Float32Array> | undefined {
  if (!prepared.vowelSources) return undefined;
  const map: Record<string, Float32Array> = {};
  let count = 0;
  for (const [k, v] of Object.entries(prepared.vowelSources)) {
    if (v.materialNoise) {
      map[k] = v.materialNoise;
      count++;
    }
  }
  return count > 0 ? map : undefined;
}

/** Returns all vowel keys that have an explicit per-vowel source assigned. */
export function listCustomVowelSourceKeys(prepared: VowelSourceContainer): string[] {
  return prepared.vowelSources ? Object.keys(prepared.vowelSources) : [];
}

/** Whether `vowelKey` resolves to a dedicated source distinct from the default vowel source. */
export function hasCustomVowelSource(prepared: VowelSourceContainer, vowelKey?: string | null): boolean {
  return Boolean(vowelKey && prepared.vowelSources?.[vowelKey]);
}

/**
 * Validates any additional per-vowel sources beyond the default (which `checkVoicebank` checks),
 * flagging unpitched or non-sustained custom vowel files without duplicating identical sources.
 */
export function validateExtraVowelSources(prepared: VowelSourceContainer, vowelMode?: VowelMode): CheckIssue[] {
  if (!prepared.vowelSources) return [];
  const issues: CheckIssue[] = [];
  const seen = new Set<PreparedVowelSource>([prepared.vowelSource]);
  for (const [key, entry] of Object.entries(prepared.vowelSources)) {
    if (seen.has(entry.vowelSource)) continue;
    seen.add(entry.vowelSource);
    const stretchCoversTail =
      vowelMode === 'stretch'
      && entry.vowelSource.tail.length >= Math.round(entry.vowelSource.sampleRate * 0.08);
    if (!entry.analysis.sustained && !stretchCoversTail) {
      issues.push({
        severity: 'warning',
        code: 'source-not-sustained',
        message: `Vowel source [${key}] has no steady part longer than 80 ms; it is looped from a very short stretch.`,
      });
    }
    if (entry.analysis.f0 === null) {
      issues.push({
        severity: 'warning',
        code: 'source-unpitched',
        message: `No pitch found in vowel source [${key}]; it was not pitched to the target.`,
      });
    }
  }
  return issues;
}
