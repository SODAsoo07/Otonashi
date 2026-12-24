import { UTAU_SAMPLE_RATE, resamplePcm } from '../utauPcm.js';
import { analyzeSource } from './analysis.js';
import type { BakedEntry } from './bake.js';
import { DEFAULT_TANDOKU_SETTINGS } from './build.js';
import { ENGLISH_CONSONANT_LIST, ENGLISH_VOWEL_LIST } from './english.js';
import { JAPANESE_TANDOKU, type TandokuEntry } from './japanese.js';
import { KOREAN_ONSET_LIST, KOREAN_TANDOKU } from './korean.js';
import type { VoicebankLanguageId } from './languageAdapter.js';
import {
  detectVoicebankLanguage,
  otoCutoffEndMs,
  stripAliasAffixes,
  type ParsedOtoEntry,
} from './otoParser.js';
import { midiToPitchHz } from './prefixMap.js';
import type { PhonemeBoundary } from './sequence.js';
import type { MonoAudioSource } from './sourceManager.js';

const PITCH_NAME_RE = /(?:^|[^A-Za-z0-9])([A-Ga-g])([#b]?)(-?[0-8])(?:$|[^A-Za-z0-9])/;
const SEMITONE_MAP: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** Extracts a nominal pitch (Hz) from a multi-pitch subfolder name such as `C4`, `G#3`, or `soft_Eb4`. */
export function parsePitchFromFolderName(folder: string): number | null {
  const leaf = folder.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? folder;
  const m = PITCH_NAME_RE.exec(leaf);
  if (!m) return null;
  const base = SEMITONE_MAP[m[1].toLowerCase()];
  if (base === undefined) return null;
  const acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  const octave = parseInt(m[3], 10);
  const midi = (octave + 1) * 12 + base + acc;
  if (midi < 24 || midi > 107) return null;
  return midiToPitchHz(midi);
}

/**
 * Picks the subfolder whose pitch label is closest (in semitones) to `targetHz`.
 * Falls back cleanly to `folders[0] ?? ''` when no folder carries a recognizable pitch name.
 */
export function selectClosestPitchFolder(folders: readonly string[], targetHz: number): string {
  if (folders.length === 0) return '';
  if (folders.length === 1 || !Number.isFinite(targetHz) || targetHz <= 0) return folders[0];
  let best = folders[0];
  let bestDist = Infinity;
  for (const f of folders) {
    const hz = parsePitchFromFolderName(f);
    if (hz === null) continue;
    const dist = Math.abs(Math.log2(hz / targetHz));
    if (dist < bestDist) {
      bestDist = dist;
      best = f;
    }
  }
  return best;
}

/**
 * Extracts reusable vowel WAVs, consonant WAVs, and (optionally) preserved original CV entries
 * (`BakedEntry`) from an existing UTAU voicebank (oto.ini + WAV PCM buffers).
 */

export interface ExtractedAudioSegment {
  key: string;
  sourceFile: string;
  sourceAlias: string;
  samples: Float32Array;
  sampleRate: number;
  detectedF0: number | null;
  sustained: boolean;
}

export interface ExtractedBakedCv extends BakedEntry {
  alias: string;
  filename: string;
}

export interface ExtractedVoicebank {
  sourceLanguage: VoicebankLanguageId;
  folders: string[];
  activeFolder: string;
  vowels: Record<string, ExtractedAudioSegment>;
  consonants: Record<string, ExtractedAudioSegment>;
  bakedCv: Record<string, ExtractedBakedCv>;
  /** Number of bare CV entries eligible for baking even when `includeBakedCv` was false. */
  availableBakedCvCount?: number;
  medianF0: number | null;
  totalWavCount: number;
  totalOtoCount: number;
}

export interface ExtractVoicebankOptions {
  otoEntries: ParsedOtoEntry[];
  /** Map of normalized lowercase relative path (e.g. 'a.wav' or 'c4/a.wav') -> mono PCM. */
  wavs: Record<string, MonoAudioSource>;
  sourceLanguage?: VoicebankLanguageId;
  /** Optional subfolder filter (for multipitch voicebanks). */
  folder?: string;
  stripPrefixes?: string[];
  stripSuffixes?: string[];
  vowelRmsDb?: number;
  /** Whether to build baked original CV entries (default true; pass false when Bake mode is off to skip heavy work). */
  includeBakedCv?: boolean;
  /** Optional total WAV count in the archive when lazy-decoding only needed WAVs. */
  totalArchiveWavCount?: number;
}

const normPath = (p: string) => p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();

function buildWavLookup(wavs: Record<string, MonoAudioSource>): Map<string, MonoAudioSource> {
  const map = new Map<string, MonoAudioSource>();
  for (const [k, v] of Object.entries(wavs)) {
    const n = normPath(k);
    map.set(n, v);
    const base = n.slice(n.lastIndexOf('/') + 1);
    if (!map.has(base)) map.set(base, v);
  }
  return map;
}

function findWavForOto(entry: ParsedOtoEntry, lookup: Map<string, MonoAudioSource>): MonoAudioSource | null {
  const joined = entry.folder ? normPath(`${entry.folder}/${entry.filename}`) : normPath(entry.filename);
  return lookup.get(joined) ?? lookup.get(normPath(entry.filename)) ?? null;
}

function applyEdgeFade(samples: Float32Array, sr: number, fadeMs: number): void {
  const n = Math.min(Math.round((fadeMs / 1000) * sr), Math.floor(samples.length / 4));
  for (let i = 0; i < n; i++) {
    const w = i / n;
    samples[i] *= w;
    samples[samples.length - 1 - i] *= w;
  }
}

const rmsOf = (x: Float32Array): number => {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, x.length));
};

function sliceVowelFromOto(
  pcm: Float32Array,
  entry: ParsedOtoEntry,
  isBareVowel: boolean,
  nextBoundaryMs?: number | null,
  options: { isVcvVowel?: boolean; isMultiEntryFile?: boolean } = {},
): ExtractedAudioSegment | null {
  const sr = UTAU_SAMPLE_RATE;
  const fileMs = (pcm.length / sr) * 1000;
  const cutEndMs = otoCutoffEndMs(entry, fileMs);
  // - Bare standalone vowels start at offsetMs.
  // - VCV pure vowels (`a あ`, `i い`, `aa aa`) skip only the V-V transition (preutter + 25 ms),
  //   NOT offset + consonantMs (which in VCV marks the stretchable anchor and throws away 150-220 ms).
  // - CV fallback vowels skip past the consonant region (`offset + consonantMs`).
  const startMs = isBareVowel
    ? Math.max(0, entry.offsetMs)
    : options.isVcvVowel
      ? Math.max(0, entry.offsetMs + entry.preutterMs + 25)
      : Math.max(entry.offsetMs + entry.consonantMs, entry.offsetMs + entry.preutterMs + 15);

  const isMulti = Boolean(options.isMultiEntryFile || nextBoundaryMs != null);
  // Respect the oto cutoff and never cross into a following entry's preutterance in multi-mora WAVs.
  // (Using nextEntryPreutterAbsMs rather than overlapping nextEntryOffsetMs preserves the full vowel tail.)
  let endMs = nextBoundaryMs != null ? Math.min(cutEndMs, nextBoundaryMs - 10) : cutEndMs;
  if (!isMulti && endMs - startMs < 180) {
    const hop = Math.round(0.01 * sr);
    const sStart = Math.max(0, Math.min(pcm.length, Math.round((startMs / 1000) * sr)));
    const sCut = Math.max(sStart + hop, Math.min(pcm.length, Math.round((endMs / 1000) * sr)));
    const refRms = rmsOf(pcm.subarray(sStart, sCut));
    if (refRms > 1e-5) {
      const floor = refRms * Math.pow(10, -6 / 20);
      const maxS = Math.min(pcm.length, Math.round(((startMs + 500) / 1000) * sr));
      let sExt = sCut;
      while (sExt + hop <= maxS) {
        if (rmsOf(pcm.subarray(sExt, sExt + hop)) < floor) break;
        sExt += hop;
      }
      if (sExt > sCut) endMs = (sExt / sr) * 1000;
    }
  }
  const s0 = Math.max(0, Math.min(pcm.length, Math.round((startMs / 1000) * sr)));
  const s1 = Math.max(s0, Math.min(pcm.length, Math.round((endMs / 1000) * sr)));

  let slice: Float32Array;
  if (s1 - s0 >= Math.round(0.08 * sr)) {
    slice = pcm.slice(s0, s1);
  } else if (isMulti) {
    // NEVER fall back to analyzing the full multi-mora WAV (that pulls in unrelated vowels).
    // Constrain recovery strictly to the current entry's own [offset .. endMs] window.
    const fbStartMs = Math.max(0, entry.offsetMs + (isBareVowel ? 0 : Math.min(entry.preutterMs, Math.max(0, (endMs - entry.offsetMs) * 0.4))));
    const fb0 = Math.max(0, Math.min(pcm.length, Math.round((fbStartMs / 1000) * sr)));
    const fb1 = Math.max(fb0, Math.min(pcm.length, Math.round((Math.max(endMs, cutEndMs) / 1000) * sr)));
    const safeFb1 = nextBoundaryMs != null ? Math.min(fb1, Math.round(((nextBoundaryMs - 10) / 1000) * sr)) : fb1;
    if (safeFb1 - fb0 < Math.round(0.05 * sr)) return null;
    slice = pcm.slice(fb0, safeFb1);
  } else {
    const a = analyzeSource(pcm, sr, { skipPitch: true });
    slice = a.stableEnd - a.stableStart >= Math.round(0.05 * sr)
      ? pcm.slice(a.stableStart, a.stableEnd)
      : pcm.slice(a.start, a.end);
  }
  if (slice.length < Math.round(0.05 * sr)) return null;
  applyEdgeFade(slice, sr, 5);
  const analysis = analyzeSource(slice, sr);
  return {
    key: '',
    sourceFile: entry.filename,
    sourceAlias: entry.alias,
    samples: slice,
    sampleRate: sr,
    detectedF0: analysis.f0,
    sustained: analysis.sustained,
  };
}

function sliceConsonantFromOto(
  pcm: Float32Array,
  entry: ParsedOtoEntry,
  vowelRmsDb = DEFAULT_TANDOKU_SETTINGS.vowelRmsDb,
  nextEntryOffsetMs?: number | null,
): ExtractedAudioSegment | null {
  const sr = UTAU_SAMPLE_RATE;
  const fileMs = (pcm.length / sr) * 1000;
  const startMs = Math.max(0, entry.offsetMs);
  const preMs = Math.max(entry.preutterMs, 0);
  const endMs = preMs >= 15
    ? Math.min(fileMs, startMs + Math.min(240, preMs + 5))
    : Math.min(fileMs, startMs + 95);
  const s0 = Math.max(0, Math.min(pcm.length, Math.round((startMs / 1000) * sr)));
  const s1 = Math.max(s0, Math.min(pcm.length, Math.round((endMs / 1000) * sr)));
  if (s1 - s0 < Math.round(0.015 * sr)) return null;
  const slice = pcm.slice(s0, s1);

  // Preserve the recording's natural consonant-to-vowel loudness ratio when the same WAV holds
  // a steady vowel body after preutterance (scales the vowel reference to `vowelRmsDb`).
  const vStartMs = Math.max(entry.offsetMs + entry.consonantMs, entry.offsetMs + preMs + 15);
  const rawCutEnd = otoCutoffEndMs(entry, fileMs);
  const vEndMs = nextEntryOffsetMs != null ? Math.min(rawCutEnd, nextEntryOffsetMs - 10) : rawCutEnd;
  const vs0 = Math.max(0, Math.min(pcm.length, Math.round((vStartMs / 1000) * sr)));
  const vs1 = Math.max(vs0, Math.min(pcm.length, Math.round((vEndMs / 1000) * sr)));
  if (vs1 - vs0 >= Math.round(0.04 * sr)) {
    const vRms = rmsOf(pcm.subarray(vs0, vs1));
    if (vRms > 1e-5) {
      const g = Math.max(1 / 16, Math.min(16, Math.pow(10, vowelRmsDb / 20) / vRms));
      for (let i = 0; i < slice.length; i++) slice[i] *= g;
    }
  }

  applyEdgeFade(slice, sr, 3);
  return {
    key: '',
    sourceFile: entry.filename,
    sourceAlias: entry.alias,
    samples: slice,
    sampleRate: sr,
    detectedF0: null,
    sustained: false,
  };
}

/** Builds a BakedEntry from an existing CV WAV + oto.ini entry, normalized to `vowelRmsDb`. */
function buildBakedCvEntry(
  raw: Float32Array,
  oto: ParsedOtoEntry,
  targetEntry: TandokuEntry,
  vowelRmsDb: number,
): ExtractedBakedCv | null {
  const sr = UTAU_SAMPLE_RATE;
  if (raw.length < Math.round(0.06 * sr)) return null;

  // Ensure enough leading silence so standaloneCvOto offset stays >= 0.
  const padMs = oto.offsetMs < 20 ? 30 : 0;
  const padSamples = Math.round((padMs / 1000) * sr);
  const samples = new Float32Array(padSamples + raw.length);
  samples.set(raw, padSamples);

  const fileMs = (raw.length / sr) * 1000;
  const offsetMs = Math.max(0, oto.offsetMs) + padMs;
  const preMs = Math.max(10, oto.preutterMs);
  const vowelStartMs = offsetMs + preMs;
  const cutEndMs = Math.max(vowelStartMs + 80, otoCutoffEndMs(oto, fileMs) + padMs);
  const vowelEndMs = Math.min((samples.length / sr) * 1000, cutEndMs + 50);

  const toSmp = (m: number) => Math.max(0, Math.min(samples.length, Math.round((m / 1000) * sr)));
  const soundStart = toSmp(offsetMs + 10);
  const vowelStart = toSmp(vowelStartMs);
  const vowelEnd = toSmp(vowelEndMs);
  if (vowelEnd - vowelStart < Math.round(0.06 * sr)) return null;

  // Normalize steady vowel region to bank reference RMS so baked CVs join synthesized VC/VV smoothly.
  const steadyFrom = Math.min(vowelEnd, vowelStart + Math.round(0.06 * sr));
  const steadyTo = Math.max(steadyFrom + 1, vowelEnd - Math.round(0.05 * sr));
  const steadyRms = rmsOf(samples.subarray(steadyFrom, steadyTo));
  if (steadyRms > 1e-6) {
    const g = Math.min(16, Math.pow(10, vowelRmsDb / 20) / steadyRms);
    for (let i = 0; i < samples.length; i++) samples[i] *= g;
  }

  const phonemes: PhonemeBoundary[] = [];
  if (soundStart > 0) phonemes.push({ kind: 'rest', label: '_', start: 0, end: soundStart });
  if (targetEntry.consonant && vowelStart > soundStart) {
    phonemes.push({ kind: 'consonant', label: targetEntry.consonant, start: soundStart, end: vowelStart });
  }
  const voicedStart = targetEntry.consonant && vowelStart > soundStart ? vowelStart : soundStart;
  phonemes.push({
    kind: targetEntry.vowel ? 'vowel' : 'moraic-nasal',
    label: targetEntry.vowel ?? 'N',
    start: voicedStart,
    end: vowelEnd,
  });
  if (vowelEnd < samples.length) {
    phonemes.push({ kind: 'rest', label: '_', start: vowelEnd, end: samples.length });
  }

  return {
    alias: targetEntry.alias,
    filename: oto.filename,
    samples,
    phonemes,
  };
}

/** Strips `- ` or VCV preceding vowel (`a か` -> `か`) for candidate matching. */
function bareCvAlias(cleanAlias: string): { alias: string; isStartOrBare: boolean; prevVowel: string | null; isLeadingDash: boolean } {
  if (cleanAlias.startsWith('- ')) return { alias: cleanAlias.slice(2).trim(), isStartOrBare: true, prevVowel: null, isLeadingDash: true };
  if (!cleanAlias.includes(' ')) return { alias: cleanAlias, isStartOrBare: true, prevVowel: null, isLeadingDash: false };
  const parts = cleanAlias.split(/\s+/);
  if (parts.length === 2 && /^(a|i|u|e|o|n)$/.test(parts[0])) {
    return { alias: parts[1], isStartOrBare: false, prevVowel: parts[0], isLeadingDash: false };
  }
  return { alias: cleanAlias, isStartOrBare: false, prevVowel: null, isLeadingDash: false };
}

const ENDING_REST_RE = /^(?:r|-|sil|pau|sp|ap|br|exh|_)$/i;
const REST_ALIAS_RE = /^(?:r|_|sil|pau|sp|ap|br|exh|-)$/i;
const KO_REST_OR_VOWEL_KEY: Record<string, string> = {
  a: 'a', eo: 'eo', o: 'o', u: 'u', eu: 'eu', i: 'i', e: 'e',
  ya: 'ya', yeo: 'yeo', yo: 'yo', yu: 'yu', yae: 'ye', ye: 'ye',
  wa: 'wa', we: 'we', wo: 'weo', wi: 'wi', ui: 'eui',
  'ㅏ': 'a', 'ㅓ': 'eo', 'ㅗ': 'o', 'ㅜ': 'u', 'ㅡ': 'eu', 'ㅣ': 'i', 'ㅔ': 'e', 'ㅐ': 'e',
  '아': 'a', '어': 'eo', '오': 'o', '우': 'u', '으': 'eu', '이': 'i', '에': 'e', '애': 'e',
};
const KO_MONOPHTHONG_KEYS = new Set(['a', 'eo', 'o', 'u', 'eu', 'i', 'e']);

/**
 * Vowel candidate priority (higher = cleaner, steadier, less coarticulated):
 * - 60: VCV same-vowel inside a vowel-only file (`a あ`, `a a`, `aa aa`)
 * - 55: VCV cross-vowel inside a vowel-only file (`a い`, `a 어`, `aa iy`)
 * - 50: bare standalone vowel inside a vowel-only file (`あ`, `아`, `a`, `aa`)
 * - 40: bare standalone vowel inside a mixed file
 * - 30: VCV pure vowel inside a mixed file
 * - 28: vowel after nasal `n` (`n あ`)
 * - 25: onset dash vowel (`- a`, `- あ`, `- aa`) inside a vowel-only file
 * - 20: onset dash vowel inside a mixed file
 * - 15: ending / breath vowel (`a -`, `a R`, `aa -`, `aa R`)
 * - 10: fallback vowel tail inside a CV syllable (`か`, `가`, `k aa`)
 */
function vowelPriorityScore(opts: {
  isPureVowel: boolean;
  isVcvVowel: boolean;
  isSameVowel: boolean;
  isVowelOnlyFile: boolean;
  isLeadingDash?: boolean;
  isEndingVowel?: boolean;
  isAfterNasal?: boolean;
}): number {
  if (!opts.isPureVowel) return 10;
  if (opts.isEndingVowel) return 15;
  if (opts.isLeadingDash) return opts.isVowelOnlyFile ? 25 : 20;
  if (opts.isAfterNasal) return 28;
  if (opts.isVcvVowel && opts.isVowelOnlyFile) return opts.isSameVowel ? 60 : 55;
  if (!opts.isVcvVowel && opts.isVowelOnlyFile) return 50;
  if (!opts.isVcvVowel) return 40;
  return 30;
}

/**
 * Slices the vowel portion before `preutterMs` for ending aliases (`a R`, `a -`) so trailing
 * breath/release after the preutterance mark is excluded.
 */
function sliceEndingVowelFromOto(
  pcm: Float32Array,
  entry: ParsedOtoEntry,
  nextEntryOffsetMs?: number | null,
): ExtractedAudioSegment | null {
  const sr = UTAU_SAMPLE_RATE;
  const fileMs = (pcm.length / sr) * 1000;
  const rawCutEnd = otoCutoffEndMs(entry, fileMs);
  const preEndMs = entry.preutterMs >= 30 ? entry.offsetMs + entry.preutterMs : rawCutEnd;
  const endMs = nextEntryOffsetMs != null
    ? Math.min(rawCutEnd, preEndMs, nextEntryOffsetMs - 10)
    : Math.min(rawCutEnd, preEndMs);
  const s0 = Math.max(0, Math.min(pcm.length, Math.round((Math.max(0, entry.offsetMs) / 1000) * sr)));
  const s1 = Math.max(s0, Math.min(pcm.length, Math.round((endMs / 1000) * sr)));
  if (s1 - s0 < Math.round(0.05 * sr)) return null;
  const slice = pcm.slice(s0, s1);
  applyEdgeFade(slice, sr, 5);
  const analysis = analyzeSource(slice, sr);
  return {
    key: '',
    sourceFile: entry.filename,
    sourceAlias: entry.alias,
    samples: slice,
    sampleRate: sr,
    detectedF0: analysis.f0,
    sustained: analysis.sustained,
  };
}

/**
 * Identifies WAV files that contain ONLY vowel/rest oto entries (e.g. VCV vowel-only lines
 * like `あいうえお.wav`, `aa_ii_uu.wav`, or isolated bare-vowel recordings `a.wav`).
 */
function buildVowelOnlyFileSet(
  entries: readonly ParsedOtoEntry[],
  clean: (a: string) => string,
  sourceLanguage: VoicebankLanguageId,
): Set<string> {
  const jaVowelAliases = new Set<string>();
  if (sourceLanguage === 'ja') {
    for (const e of JAPANESE_TANDOKU) {
      if (!e.consonant && e.vowel) {
        jaVowelAliases.add(e.alias);
        jaVowelAliases.add(e.roman);
      }
    }
  }
  const enVowelSet = sourceLanguage === 'en' ? new Set<string>(ENGLISH_VOWEL_LIST.map(v => v.id)) : null;

  const isVowelToken = (tok: string): boolean => {
    const low = tok.toLowerCase();
    if (REST_ALIAS_RE.test(low)) return true;
    if (sourceLanguage === 'ja') return jaVowelAliases.has(tok) || jaVowelAliases.has(low);
    if (sourceLanguage === 'ko') return Boolean(KO_REST_OR_VOWEL_KEY[tok] ?? KO_REST_OR_VOWEL_KEY[low]);
    return Boolean(enVowelSet?.has(low));
  };

  const fileHasVowel = new Map<string, boolean>();
  const fileHasNonVowel = new Map<string, boolean>();
  for (const oto of entries) {
    const key = normPath(oto.folder ? `${oto.folder}/${oto.filename}` : oto.filename);
    const parts = clean(oto.alias).split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    const nonRest = parts.filter(p => !REST_ALIAS_RE.test(p));
    if (nonRest.length === 0) continue;
    const allVowels = nonRest.length <= 2 && nonRest.every(isVowelToken);
    if (allVowels) {
      fileHasVowel.set(key, true);
    } else {
      fileHasNonVowel.set(key, true);
    }
  }
  const out = new Set<string>();
  for (const [key, hasV] of fileHasVowel.entries()) {
    if (hasV && !fileHasNonVowel.get(key)) out.add(key);
  }
  return out;
}

/**
 * Metadata-only pre-filter: given `otoEntries` and the active folder, returns the minimal set of
 * lowercase WAV paths (both `folder/filename` and `filename`) actually needed to extract vowels,
 * consonants, and (optionally) baked CV entries. Avoids decoding hundreds of unused WAVs upfront.
 */
export function selectNeededWavPaths(options: {
  otoEntries: ParsedOtoEntry[];
  availablePaths: Iterable<string>;
  folder?: string;
  stripPrefixes?: string[];
  stripSuffixes?: string[];
  includeBakedCv?: boolean;
}): Set<string> {
  const availExact = new Set<string>();
  const availByBase = new Map<string, string>();
  for (const p of options.availablePaths) {
    const n = normPath(p);
    availExact.add(n);
    const base = n.slice(n.lastIndexOf('/') + 1);
    if (!availByBase.has(base)) availByBase.set(base, n);
  }
  const resolveAvail = (oto: ParsedOtoEntry): string | null => {
    const joined = oto.folder ? normPath(`${oto.folder}/${oto.filename}`) : normPath(oto.filename);
    if (availExact.has(joined)) return joined;
    const base = normPath(oto.filename);
    return availByBase.get(base) ?? null;
  };

  const folderSet = new Set(options.otoEntries.map(e => e.folder));
  const folders = [...folderSet].sort();
  const activeFolder = options.folder !== undefined && folderSet.has(options.folder)
    ? options.folder
    : (folders[0] ?? '');
  const entries = options.otoEntries.filter(e => e.folder === activeFolder);
  const sourceLanguage = detectVoicebankLanguage(entries);
  const clean = (a: string) => stripAliasAffixes(a, options.stripPrefixes, options.stripSuffixes);
  const vowelOnlyFiles = buildVowelOnlyFileSet(entries, clean, sourceLanguage);
  const otoFileKey = (oto: ParsedOtoEntry) => normPath(oto.folder ? `${oto.folder}/${oto.filename}` : oto.filename);
  const needed = new Set<string>();
  const includeBaked = options.includeBakedCv === true;

  if (sourceLanguage === 'ja') {
    const jaByAlias = new Map<string, TandokuEntry>();
    for (const e of JAPANESE_TANDOKU) {
      jaByAlias.set(e.alias, e);
      jaByAlias.set(e.roman, e);
    }
    const bareCandidates: Array<{ oto: ParsedOtoEntry; tandoku: TandokuEntry; path: string; bare: boolean; prevVowel: string | null; vScore: number }> = [];
    const endingVowelCandidates: Array<{ vKey: string; path: string }> = [];
    for (const oto of entries) {
      const path = resolveAvail(oto);
      if (!path) continue;
      const cAlias = clean(oto.alias);
      const parts = cAlias.split(/\s+/).filter(Boolean);
      if (parts.length === 2 && ENDING_REST_RE.test(parts[1])) {
        const endT = jaByAlias.get(parts[0]) ?? jaByAlias.get(parts[0].toLowerCase());
        if (endT && !endT.consonant && endT.vowel) {
          endingVowelCandidates.push({ vKey: endT.vowel, path });
          continue;
        }
      }
      const { alias, isStartOrBare, prevVowel, isLeadingDash } = bareCvAlias(cAlias);
      const tandoku = jaByAlias.get(alias) ?? jaByAlias.get(alias.toLowerCase());
      if (!tandoku) continue;
      const isPureVowel = !tandoku.consonant && Boolean(tandoku.vowel);
      const isVcvVowel = isPureVowel && prevVowel !== null && prevVowel !== 'n';
      const vScore = vowelPriorityScore({
        isPureVowel,
        isVcvVowel,
        isSameVowel: isVcvVowel && prevVowel === tandoku.vowel,
        isVowelOnlyFile: vowelOnlyFiles.has(otoFileKey(oto)),
        isLeadingDash: isPureVowel && isLeadingDash,
        isAfterNasal: isPureVowel && prevVowel === 'n',
      });
      bareCandidates.push({ oto, tandoku, path, bare: isStartOrBare, prevVowel, vScore });
    }
    bareCandidates.sort((a, b) => Number(b.bare) - Number(a.bare));

    // Prioritize VCV vowel-only rows and bare standalone vowels, then `- a`, then `a -`/`a R`, then CV tails.
    const vowelCandidates = [
      ...bareCandidates.filter(c => c.tandoku.vowel).map(c => ({ vKey: c.tandoku.vowel!, path: c.path, vScore: c.vScore })),
      ...endingVowelCandidates.map(c => ({ vKey: c.vKey, path: c.path, vScore: vowelPriorityScore({ isPureVowel: true, isVcvVowel: false, isSameVowel: false, isVowelOnlyFile: false, isEndingVowel: true }) })),
    ].sort((a, b) => b.vScore - a.vScore);
    const vCount = new Map<string, number>();
    for (const c of vowelCandidates) {
      const cnt = vCount.get(c.vKey) ?? 0;
      if (cnt < 2) { needed.add(c.path); vCount.set(c.vKey, cnt + 1); }
    }
    const consSorted = [...bareCandidates].sort((a, b) => {
      const score = (x: typeof a) => (x.bare ? 4 : 0) + (x.tandoku.vowel === 'a' ? 2 : 0) + (x.tandoku.glide ? -1 : 0);
      return score(b) - score(a);
    });
    const cCount = new Map<string, number>();
    for (const c of consSorted) {
      const cKey = c.tandoku.consonant;
      if (!cKey) continue;
      const cnt = cCount.get(cKey) ?? 0;
      if (cnt < 2) { needed.add(c.path); cCount.set(cKey, cnt + 1); }
    }
    if (includeBaked) {
      const seenBaked = new Set<string>();
      for (const c of bareCandidates) {
        if (!c.bare || seenBaked.has(c.tandoku.alias)) continue;
        seenBaked.add(c.tandoku.alias);
        needed.add(c.path);
      }
    }
  } else if (sourceLanguage === 'ko') {
    const koByKey = new Map<string, TandokuEntry>();
    for (const e of KOREAN_TANDOKU) {
      koByKey.set(e.alias.toLowerCase(), e);
      if (e.label) koByKey.set(e.label, e);
    }
    const koCpvInitToJamo: Record<string, string> = {
      g: 'ㄱ', kk: 'ㄲ', n: 'ㄴ', d: 'ㄷ', tt: 'ㄸ', r: 'ㄹ', m: 'ㅁ', b: 'ㅂ', pp: 'ㅃ',
      s: 'ㅅ', ss: 'ㅆ', j: 'ㅈ', jj: 'ㅉ', ch: 'ㅊ', k: 'ㅋ', t: 'ㅌ', p: 'ㅍ', h: 'ㅎ',
    };
    const koCpvVowelToKey: Record<string, string> = {
      a: 'a', eo: 'eo', o: 'o', u: 'u', eu: 'eu', i: 'i', e: 'e',
      ya: 'ya', yeo: 'yeo', yo: 'yo', yu: 'yu', yae: 'ye', ye: 'ye',
      wa: 'wa', we: 'we', wo: 'weo', wi: 'wi', ui: 'eui',
    };
    const candidates: Array<{ oto: ParsedOtoEntry; tandoku: TandokuEntry; path: string; isVcvVowel: boolean; vScore: number }> = [];
    const koEndingVowels: Array<{ vKey: string; path: string; vScore: number }> = [];
    for (const oto of entries) {
      const path = resolveAvail(oto);
      if (!path) continue;
      const cAlias = clean(oto.alias);
      const parts = cAlias.split(/\s+/).filter(Boolean);
      if (parts.length === 2 && ENDING_REST_RE.test(parts[1])) {
        const endV = KO_REST_OR_VOWEL_KEY[parts[0]] ?? KO_REST_OR_VOWEL_KEY[parts[0].toLowerCase()];
        if (endV && KO_MONOPHTHONG_KEYS.has(endV)) {
          koEndingVowels.push({ vKey: endV, path, vScore: vowelPriorityScore({ isPureVowel: true, isVcvVowel: false, isSameVowel: false, isVowelOnlyFile: false, isEndingVowel: true }) });
          continue;
        }
      }
      const vcvPrev = parts.length === 2 ? (KO_REST_OR_VOWEL_KEY[parts[0]] ?? KO_REST_OR_VOWEL_KEY[parts[0].toLowerCase()]) : undefined;
      const vcvCurr = parts.length === 2 ? (KO_REST_OR_VOWEL_KEY[parts[1]] ?? KO_REST_OR_VOWEL_KEY[parts[1].toLowerCase()]) : undefined;
      if (parts.length === 2 && vcvPrev && vcvCurr && KO_MONOPHTHONG_KEYS.has(vcvCurr)) {
        const vEntry = koByKey.get(vcvCurr);
        if (vEntry) {
          candidates.push({
            oto,
            tandoku: vEntry,
            path,
            isVcvVowel: true,
            vScore: vowelPriorityScore({
              isPureVowel: true,
              isVcvVowel: true,
              isSameVowel: vcvPrev === vcvCurr,
              isVowelOnlyFile: vowelOnlyFiles.has(otoFileKey(oto)),
            }),
          });
          continue;
        }
      }
      const isLeadingDash = cAlias.startsWith('- ');
      const stripped = isLeadingDash ? cAlias.slice(2).trim() : cAlias;
      const cpvV = koCpvVowelToKey[stripped.toLowerCase()];
      const tandoku = koByKey.get(stripped)
        ?? koByKey.get(stripped.toLowerCase())
        ?? (cpvV ? koByKey.get(cpvV) : undefined);
      if (tandoku) {
        const isPureVowel = !tandoku.consonantSpec && !tandoku.coda && !tandoku.glide && Boolean(tandoku.korean);
        candidates.push({
          oto,
          tandoku,
          path,
          isVcvVowel: false,
          vScore: vowelPriorityScore({
            isPureVowel,
            isVcvVowel: false,
            isSameVowel: false,
            isVowelOnlyFile: vowelOnlyFiles.has(otoFileKey(oto)),
            isLeadingDash: isPureVowel && isLeadingDash,
          }),
        });
        continue;
      }
      // Korean C+V isolated onset (`- g`, `- kk`, ...)
      if (isLeadingDash && koCpvInitToJamo[stripped.toLowerCase()]) {
        needed.add(path);
      }
    }
    const vCount = new Map<string, number>();
    const koVowelCandidates = [
      ...candidates.filter(c => !c.tandoku.coda && c.tandoku.korean).map(c => ({ vKey: c.tandoku.korean!, path: c.path, vScore: c.vScore })),
      ...koEndingVowels,
    ].sort((a, b) => b.vScore - a.vScore);
    for (const c of koVowelCandidates) {
      const cnt = vCount.get(c.vKey) ?? 0;
      if (cnt < 2) { needed.add(c.path); vCount.set(c.vKey, cnt + 1); }
    }
    const koConsSorted = [...candidates].sort((a, b) => Number(b.tandoku.korean === 'a' && !b.tandoku.glide) - Number(a.tandoku.korean === 'a' && !a.tandoku.glide));
    const cCount = new Map<string, number>();
    for (const c of koConsSorted) {
      const cKey = c.tandoku.consonantSpec?.id;
      if (!cKey || c.tandoku.coda) continue;
      const cnt = cCount.get(cKey) ?? 0;
      if (cnt < 2) { needed.add(c.path); cCount.set(cKey, cnt + 1); }
    }
    if (includeBaked) {
      const seenBaked = new Set<string>();
      for (const c of candidates) {
        if (c.tandoku.coda || seenBaked.has(c.tandoku.alias)) continue;
        seenBaked.add(c.tandoku.alias);
        needed.add(c.path);
      }
    }
  } else {
    const vSet = new Set<string>(ENGLISH_VOWEL_LIST.map(v => v.id));
    const cSet = new Set<string>(ENGLISH_CONSONANT_LIST.map(c => c.id));
    const vCount = new Map<string, number>();
    const cCount = new Map<string, number>();
    const enVowelCandidates: Array<{ vKey: string; path: string; vScore: number }> = [];
    for (const oto of entries) {
      const path = resolveAvail(oto);
      if (!path) continue;
      const parts = clean(oto.alias).toLowerCase().split(/\s+/).filter(Boolean);
      const isVOnly = vowelOnlyFiles.has(otoFileKey(oto));
      if (parts.length === 2 && vSet.has(parts[0]) && vSet.has(parts[1])) {
        enVowelCandidates.push({
          vKey: parts[1],
          path,
          vScore: vowelPriorityScore({
            isPureVowel: true,
            isVcvVowel: true,
            isSameVowel: parts[0] === parts[1],
            isVowelOnlyFile: isVOnly,
          }),
        });
      } else if (parts.length === 2 && vSet.has(parts[0]) && ENDING_REST_RE.test(parts[1])) {
        enVowelCandidates.push({
          vKey: parts[0],
          path,
          vScore: vowelPriorityScore({
            isPureVowel: true,
            isVcvVowel: false,
            isSameVowel: false,
            isVowelOnlyFile: isVOnly,
            isEndingVowel: true,
          }),
        });
      } else {
        const isLeadingDash = parts.length === 2 && parts[0] === '-' && vSet.has(parts[1]);
        const bareV = parts.length === 1 && vSet.has(parts[0]) ? parts[0] : (isLeadingDash ? parts[1] : null);
        if (bareV) {
          enVowelCandidates.push({
            vKey: bareV,
            path,
            vScore: vowelPriorityScore({
              isPureVowel: true,
              isVcvVowel: false,
              isSameVowel: false,
              isVowelOnlyFile: isVOnly,
              isLeadingDash,
            }),
          });
        }
      }
    }
    enVowelCandidates.sort((a, b) => b.vScore - a.vScore);
    for (const c of enVowelCandidates) {
      if ((vCount.get(c.vKey) ?? 0) < 2) {
        needed.add(c.path);
        vCount.set(c.vKey, (vCount.get(c.vKey) ?? 0) + 1);
      }
    }
    for (const oto of entries) {
      const path = resolveAvail(oto);
      if (!path) continue;
      const parts = clean(oto.alias).toLowerCase().split(/\s+/).filter(Boolean);
      // English ARPAsing CV diphone (`k aa`) or C+V isolated consonant (`- p`, `p`, `p -`)
      if (parts.length === 2 && cSet.has(parts[0]) && vSet.has(parts[1])) {
        if ((vCount.get(parts[1]) ?? 0) < 2) {
          needed.add(path);
          vCount.set(parts[1], (vCount.get(parts[1]) ?? 0) + 1);
        }
        if ((cCount.get(parts[0]) ?? 0) < 2) {
          needed.add(path);
          cCount.set(parts[0], (cCount.get(parts[0]) ?? 0) + 1);
        }
      } else {
        const bareC = parts.length === 1 && cSet.has(parts[0])
          ? parts[0]
          : parts.length === 2 && ((parts[0] === '-' && cSet.has(parts[1])) ? parts[1] : (parts[1] === '-' && cSet.has(parts[0])) ? parts[0] : null);
        if (bareC && (cCount.get(bareC) ?? 0) < 2) {
          needed.add(path);
          cCount.set(bareC, (cCount.get(bareC) ?? 0) + 1);
        }
      }
    }
  }

  return needed;
}

/**
 * Extracts vowels, consonants, and (for CV banks) baked CV entries from an existing UTAU voicebank.
 */
export function extractVoicebankSources(options: ExtractVoicebankOptions): ExtractedVoicebank {
  const lookup = buildWavLookup(options.wavs);
  const resampledCache = new Map<MonoAudioSource, Float32Array>();
  const pcm44Of = (wav: MonoAudioSource): Float32Array => {
    let pcm = resampledCache.get(wav);
    if (!pcm) {
      pcm = wav.sampleRate === UTAU_SAMPLE_RATE ? wav.samples : resamplePcm(wav.samples, wav.sampleRate, UTAU_SAMPLE_RATE);
      resampledCache.set(wav, pcm);
    }
    return pcm;
  };
  const includeBakedCv = options.includeBakedCv !== false;
  const folderSet = new Set(options.otoEntries.map(e => e.folder));
  const folders = [...folderSet].sort();
  const activeFolder = options.folder !== undefined && folderSet.has(options.folder)
    ? options.folder
    : (folders[0] ?? '');

  const entries = options.otoEntries.filter(e => e.folder === activeFolder);
  const sourceLanguage = options.sourceLanguage ?? detectVoicebankLanguage(entries);
  const vowelRmsDb = options.vowelRmsDb ?? DEFAULT_TANDOKU_SETTINGS.vowelRmsDb;
  const clean = (a: string) => stripAliasAffixes(a, options.stripPrefixes, options.stripSuffixes);
  const vowelOnlyFiles = buildVowelOnlyFileSet(entries, clean, sourceLanguage);
  const otoFileKey = (oto: ParsedOtoEntry) => normPath(oto.folder ? `${oto.folder}/${oto.filename}` : oto.filename);

  // Per-WAV sorted oto boundaries so vowel slicing never crosses into a following phoneme in multi-mora WAVs.
  const offsetsByFile = new Map<string, number[]>();
  const preuttersByFile = new Map<string, number[]>();
  for (const oto of entries) {
    const key = normPath(oto.folder ? `${oto.folder}/${oto.filename}` : oto.filename);
    let offArr = offsetsByFile.get(key);
    if (!offArr) offsetsByFile.set(key, (offArr = []));
    offArr.push(oto.offsetMs);
    let preArr = preuttersByFile.get(key);
    if (!preArr) preuttersByFile.set(key, (preArr = []));
    preArr.push(oto.offsetMs + Math.max(0, oto.preutterMs));
  }
  for (const arr of offsetsByFile.values()) arr.sort((a, b) => a - b);
  for (const arr of preuttersByFile.values()) arr.sort((a, b) => a - b);
  const isMultiEntryFile = (oto: ParsedOtoEntry): boolean => {
    const key = normPath(oto.folder ? `${oto.folder}/${oto.filename}` : oto.filename);
    return (offsetsByFile.get(key)?.length ?? 0) > 1;
  };
  const nextOffsetFor = (oto: ParsedOtoEntry): number | null => {
    const key = normPath(oto.folder ? `${oto.folder}/${oto.filename}` : oto.filename);
    const arr = offsetsByFile.get(key);
    if (!arr || arr.length <= 1) return null;
    for (const off of arr) {
      if (off > oto.offsetMs + 30) return off;
    }
    return null;
  };
  const nextPreutterFor = (oto: ParsedOtoEntry): number | null => {
    const key = normPath(oto.folder ? `${oto.folder}/${oto.filename}` : oto.filename);
    const arr = preuttersByFile.get(key);
    if (!arr || arr.length <= 1) return null;
    const curPre = oto.offsetMs + Math.max(0, oto.preutterMs);
    for (const pre of arr) {
      if (pre > curPre + 40) return pre;
    }
    return null;
  };

  const vowels: Record<string, ExtractedAudioSegment> = {};
  const consonants: Record<string, ExtractedAudioSegment> = {};
  const bakedCv: Record<string, ExtractedBakedCv> = {};
  let availableBakedCvCount = 0;

  if (sourceLanguage === 'ja') {
    const jaByAlias = new Map<string, TandokuEntry>();
    for (const e of JAPANESE_TANDOKU) {
      jaByAlias.set(e.alias, e);
      jaByAlias.set(e.roman, e);
    }

    // Pass 1: bare / start entries first (highest quality for CV extraction & baking)
    const bareCandidates: Array<{ oto: ParsedOtoEntry; tandoku: TandokuEntry; wav: MonoAudioSource; bare: boolean; prevVowel: string | null; vScore: number }> = [];
    const endingVowelCandidates: Array<{ oto: ParsedOtoEntry; wav: MonoAudioSource; vKey: string; vScore: number }> = [];
    for (const oto of entries) {
      const wav = findWavForOto(oto, lookup);
      if (!wav) continue;
      const cAlias = clean(oto.alias);
      const parts = cAlias.split(/\s+/).filter(Boolean);
      if (parts.length === 2 && ENDING_REST_RE.test(parts[1])) {
        const endT = jaByAlias.get(parts[0]) ?? jaByAlias.get(parts[0].toLowerCase());
        if (endT && !endT.consonant && endT.vowel) {
          endingVowelCandidates.push({
            oto,
            wav,
            vKey: endT.vowel,
            vScore: vowelPriorityScore({ isPureVowel: true, isVcvVowel: false, isSameVowel: false, isVowelOnlyFile: false, isEndingVowel: true }),
          });
          continue;
        }
      }
      const { alias, isStartOrBare, prevVowel, isLeadingDash } = bareCvAlias(cAlias);
      const tandoku = jaByAlias.get(alias) ?? jaByAlias.get(alias.toLowerCase());
      if (!tandoku) continue;
      const isPureVowel = !tandoku.consonant && Boolean(tandoku.vowel);
      const isVcvVowel = isPureVowel && prevVowel !== null && prevVowel !== 'n';
      const vScore = vowelPriorityScore({
        isPureVowel,
        isVcvVowel,
        isSameVowel: isVcvVowel && prevVowel === tandoku.vowel,
        isVowelOnlyFile: vowelOnlyFiles.has(otoFileKey(oto)),
        isLeadingDash: isPureVowel && isLeadingDash,
        isAfterNasal: isPureVowel && prevVowel === 'n',
      });
      bareCandidates.push({ oto, tandoku, wav, bare: isStartOrBare, prevVowel, vScore });
    }
    // Sort bare/start entries before VCV-derived entries
    bareCandidates.sort((a, b) => Number(b.bare) - Number(a.bare));

    // Extract vowels: VCV vowel-only rows > bare standalone > mixed VCV > `- a` > `a -`/`a R` > CV tails.
    const jaVowelPool = [
      ...bareCandidates
        .filter(c => c.tandoku.vowel)
        .map(c => ({
          oto: c.oto,
          wav: c.wav,
          vKey: c.tandoku.vowel!,
          vScore: c.vScore,
          isPureBare: !c.tandoku.consonant && c.bare,
          isVcvVowel: !c.tandoku.consonant && c.prevVowel !== null && c.prevVowel !== 'n',
          isEnding: false,
        })),
      ...endingVowelCandidates.map(c => ({ oto: c.oto, wav: c.wav, vKey: c.vKey, vScore: c.vScore, isPureBare: true, isVcvVowel: false, isEnding: true })),
    ].sort((a, b) => b.vScore - a.vScore);
    for (const c of jaVowelPool) {
      if (vowels[c.vKey]) continue;
      const seg = c.isEnding
        ? sliceEndingVowelFromOto(pcm44Of(c.wav), c.oto, nextPreutterFor(c.oto))
        : sliceVowelFromOto(pcm44Of(c.wav), c.oto, c.isPureBare, nextPreutterFor(c.oto), {
            isVcvVowel: c.isVcvVowel,
            isMultiEntryFile: isMultiEntryFile(c.oto),
          });
      if (seg) vowels[c.vKey] = { ...seg, key: c.vKey };
    }

    // Extract consonants (prefer vowel 'a' syllable like か/さ/た, then any syllable with that consonant)
    const consSorted = [...bareCandidates].sort((a, b) => {
      const score = (x: typeof a) => (x.bare ? 4 : 0) + (x.tandoku.vowel === 'a' ? 2 : 0) + (x.tandoku.glide ? -1 : 0);
      return score(b) - score(a);
    });
    for (const c of consSorted) {
      const cKey = c.tandoku.consonant;
      if (!cKey || consonants[cKey]) continue;
      const seg = sliceConsonantFromOto(pcm44Of(c.wav), c.oto, vowelRmsDb, nextOffsetFor(c.oto));
      if (seg) consonants[cKey] = { ...seg, key: cKey };
    }

    // Count eligible bare CV entries (even before baking) and build baked entries only when requested
    const seenBareJa = new Set<string>();
    for (const c of bareCandidates) {
      if (!c.bare || seenBareJa.has(c.tandoku.alias)) continue;
      seenBareJa.add(c.tandoku.alias);
      availableBakedCvCount++;
      if (includeBakedCv) {
        const baked = buildBakedCvEntry(pcm44Of(c.wav), c.oto, c.tandoku, vowelRmsDb);
        if (baked) bakedCv[c.tandoku.alias] = baked;
      }
    }
  } else if (sourceLanguage === 'ko') {
    const koByKey = new Map<string, TandokuEntry>();
    for (const e of KOREAN_TANDOKU) {
      koByKey.set(e.alias.toLowerCase(), e);
      if (e.label) koByKey.set(e.label, e);
    }
    const candidates: Array<{ oto: ParsedOtoEntry; tandoku: TandokuEntry; wav: MonoAudioSource; bare: boolean; isVcvVowel: boolean; vScore: number }> = [];
    const koCpvInitToJamo: Record<string, string> = {
      g: 'ㄱ', kk: 'ㄲ', n: 'ㄴ', d: 'ㄷ', tt: 'ㄸ', r: 'ㄹ', m: 'ㅁ', b: 'ㅂ', pp: 'ㅃ',
      s: 'ㅅ', ss: 'ㅆ', j: 'ㅈ', jj: 'ㅉ', ch: 'ㅊ', k: 'ㅋ', t: 'ㅌ', p: 'ㅍ', h: 'ㅎ',
    };
    const koCpvVowelToKey: Record<string, string> = {
      a: 'a', eo: 'eo', o: 'o', u: 'u', eu: 'eu', i: 'i', e: 'e',
      ya: 'ya', yeo: 'yeo', yo: 'yo', yu: 'yu', yae: 'ye', ye: 'ye',
      wa: 'wa', we: 'we', wo: 'weo', wi: 'wi', ui: 'eui',
    };
    const koCpvInitCandidates: Array<{ oto: ParsedOtoEntry; jamo: string; wav: MonoAudioSource }> = [];
    const koEndingVowels: Array<{ oto: ParsedOtoEntry; wav: MonoAudioSource; vKey: string; vScore: number }> = [];
    for (const oto of entries) {
      const wav = findWavForOto(oto, lookup);
      if (!wav) continue;
      const cAlias = clean(oto.alias);
      const parts = cAlias.split(/\s+/).filter(Boolean);
      if (parts.length === 2 && ENDING_REST_RE.test(parts[1])) {
        const endV = KO_REST_OR_VOWEL_KEY[parts[0]] ?? KO_REST_OR_VOWEL_KEY[parts[0].toLowerCase()];
        if (endV && KO_MONOPHTHONG_KEYS.has(endV)) {
          koEndingVowels.push({
            oto,
            wav,
            vKey: endV,
            vScore: vowelPriorityScore({ isPureVowel: true, isVcvVowel: false, isSameVowel: false, isVowelOnlyFile: false, isEndingVowel: true }),
          });
          continue;
        }
      }
      const vcvPrev = parts.length === 2 ? (KO_REST_OR_VOWEL_KEY[parts[0]] ?? KO_REST_OR_VOWEL_KEY[parts[0].toLowerCase()]) : undefined;
      const vcvCurr = parts.length === 2 ? (KO_REST_OR_VOWEL_KEY[parts[1]] ?? KO_REST_OR_VOWEL_KEY[parts[1].toLowerCase()]) : undefined;
      if (parts.length === 2 && vcvPrev && vcvCurr && KO_MONOPHTHONG_KEYS.has(vcvCurr)) {
        const vEntry = koByKey.get(vcvCurr);
        if (vEntry) {
          candidates.push({
            oto,
            tandoku: vEntry,
            wav,
            bare: false,
            isVcvVowel: true,
            vScore: vowelPriorityScore({
              isPureVowel: true,
              isVcvVowel: true,
              isSameVowel: vcvPrev === vcvCurr,
              isVowelOnlyFile: vowelOnlyFiles.has(otoFileKey(oto)),
            }),
          });
          continue;
        }
      }
      const isLeadingDash = cAlias.startsWith('- ');
      const stripped = isLeadingDash ? cAlias.slice(2).trim() : cAlias;
      const cpvV = koCpvVowelToKey[stripped.toLowerCase()];
      const tandoku = koByKey.get(stripped)
        ?? koByKey.get(stripped.toLowerCase())
        ?? (cpvV ? koByKey.get(cpvV) : undefined);
      if (tandoku) {
        const isPureVowel = !tandoku.consonantSpec && !tandoku.coda && !tandoku.glide && Boolean(tandoku.korean);
        candidates.push({
          oto,
          tandoku,
          wav,
          bare: !stripped.includes(' ') || Boolean(tandoku.coda),
          isVcvVowel: false,
          vScore: vowelPriorityScore({
            isPureVowel,
            isVcvVowel: false,
            isSameVowel: false,
            isVowelOnlyFile: vowelOnlyFiles.has(otoFileKey(oto)),
            isLeadingDash: isPureVowel && isLeadingDash,
          }),
        });
        continue;
      }
      const jamo = isLeadingDash ? koCpvInitToJamo[stripped.toLowerCase()] : undefined;
      if (jamo) koCpvInitCandidates.push({ oto, jamo, wav });
    }

    // Extract 7 Korean monophthongs: VCV vowel-only > bare standalone > mixed VCV > `- a` > `a -`/`a R` > CV tails.
    const koVowelPool = [
      ...candidates
        .filter(c => !c.tandoku.coda && c.tandoku.korean)
        .map(c => ({
          oto: c.oto,
          wav: c.wav,
          vKey: c.tandoku.korean!,
          vScore: c.vScore,
          isPureBare: !c.tandoku.consonantSpec && !c.tandoku.glide && !c.isVcvVowel,
          isVcvVowel: c.isVcvVowel,
          isEnding: false,
        })),
      ...koEndingVowels.map(c => ({ oto: c.oto, wav: c.wav, vKey: c.vKey, vScore: c.vScore, isPureBare: true, isVcvVowel: false, isEnding: true })),
    ].sort((a, b) => b.vScore - a.vScore);
    for (const c of koVowelPool) {
      if (vowels[c.vKey]) continue;
      const seg = c.isEnding
        ? sliceEndingVowelFromOto(pcm44Of(c.wav), c.oto, nextPreutterFor(c.oto))
        : sliceVowelFromOto(pcm44Of(c.wav), c.oto, c.isPureBare, nextPreutterFor(c.oto), {
            isVcvVowel: c.isVcvVowel,
            isMultiEntryFile: isMultiEntryFile(c.oto),
          });
      if (seg) vowels[c.vKey] = { ...seg, key: c.vKey };
    }

    // Extract Korean onsets (prefer isolated C+V onset `- g`..`- h`, then CV vowel 'a' like 가/사/타)
    for (const ic of koCpvInitCandidates) {
      if (consonants[ic.jamo]) continue;
      const seg = sliceConsonantFromOto(pcm44Of(ic.wav), ic.oto, vowelRmsDb, nextOffsetFor(ic.oto));
      if (seg) consonants[ic.jamo] = { ...seg, key: ic.jamo };
    }
    const koConsSorted = [...candidates].sort((a, b) => Number(b.tandoku.korean === 'a' && !b.tandoku.glide) - Number(a.tandoku.korean === 'a' && !a.tandoku.glide));
    for (const c of koConsSorted) {
      const cKey = c.tandoku.consonantSpec?.id;
      if (!cKey || c.tandoku.coda || consonants[cKey]) continue;
      const seg = sliceConsonantFromOto(pcm44Of(c.wav), c.oto, vowelRmsDb, nextOffsetFor(c.oto));
      if (seg) consonants[cKey] = { ...seg, key: cKey };
    }

    // Count eligible Korean CV entries (excluding batchim codas) and build baked entries only when requested
    const seenBareKo = new Set<string>();
    for (const c of candidates) {
      if (c.tandoku.coda || seenBareKo.has(c.tandoku.alias)) continue;
      seenBareKo.add(c.tandoku.alias);
      availableBakedCvCount++;
      if (includeBakedCv) {
        const baked = buildBakedCvEntry(pcm44Of(c.wav), c.oto, c.tandoku, vowelRmsDb);
        if (baked) bakedCv[c.tandoku.alias] = baked;
      }
    }
  } else {
    // English ARPAsing
    const vSet = new Set<string>(ENGLISH_VOWEL_LIST.map(v => v.id));
    const cSet = new Set<string>(ENGLISH_CONSONANT_LIST.map(c => c.id));

    // Extract English vowels: VCV/VV vowel-only > bare standalone > `- V` > `V -`/`V R` > CV tails.
    const enVowelCandidates: Array<{ oto: ParsedOtoEntry; wav: MonoAudioSource; vKey: string; isVcvVowel: boolean; isEnding: boolean; vScore: number }> = [];
    for (const oto of entries) {
      const wav = findWavForOto(oto, lookup);
      if (!wav) continue;
      const parts = clean(oto.alias).toLowerCase().split(/\s+/).filter(Boolean);
      const isVOnly = vowelOnlyFiles.has(otoFileKey(oto));
      if (parts.length === 2 && vSet.has(parts[0]) && vSet.has(parts[1])) {
        enVowelCandidates.push({
          oto,
          wav,
          vKey: parts[1],
          isVcvVowel: true,
          isEnding: false,
          vScore: vowelPriorityScore({
            isPureVowel: true,
            isVcvVowel: true,
            isSameVowel: parts[0] === parts[1],
            isVowelOnlyFile: isVOnly,
          }),
        });
      } else if (parts.length === 2 && vSet.has(parts[0]) && ENDING_REST_RE.test(parts[1])) {
        enVowelCandidates.push({
          oto,
          wav,
          vKey: parts[0],
          isVcvVowel: false,
          isEnding: true,
          vScore: vowelPriorityScore({
            isPureVowel: true,
            isVcvVowel: false,
            isSameVowel: false,
            isVowelOnlyFile: isVOnly,
            isEndingVowel: true,
          }),
        });
      } else if (parts.length === 1 && vSet.has(parts[0])) {
        enVowelCandidates.push({
          oto,
          wav,
          vKey: parts[0],
          isVcvVowel: false,
          isEnding: false,
          vScore: vowelPriorityScore({
            isPureVowel: true,
            isVcvVowel: false,
            isSameVowel: false,
            isVowelOnlyFile: isVOnly,
          }),
        });
      } else if (parts.length === 2 && parts[0] === '-' && vSet.has(parts[1])) {
        enVowelCandidates.push({
          oto,
          wav,
          vKey: parts[1],
          isVcvVowel: false,
          isEnding: false,
          vScore: vowelPriorityScore({
            isPureVowel: true,
            isVcvVowel: false,
            isSameVowel: false,
            isVowelOnlyFile: isVOnly,
            isLeadingDash: true,
          }),
        });
      }
    }
    enVowelCandidates.sort((a, b) => b.vScore - a.vScore);
    for (const c of enVowelCandidates) {
      if (vowels[c.vKey]) continue;
      const seg = c.isEnding
        ? sliceEndingVowelFromOto(pcm44Of(c.wav), c.oto, nextPreutterFor(c.oto))
        : sliceVowelFromOto(pcm44Of(c.wav), c.oto, !c.isVcvVowel, nextPreutterFor(c.oto), {
            isVcvVowel: c.isVcvVowel,
            isMultiEntryFile: isMultiEntryFile(c.oto),
          });
      if (seg) vowels[c.vKey] = { ...seg, key: c.vKey };
    }
    // Extract English C+V isolated consonants (`- p`, `p`, `p -`) first (cleanest consonant audio)
    for (const oto of entries) {
      const wav = findWavForOto(oto, lookup);
      if (!wav) continue;
      const parts = clean(oto.alias).toLowerCase().split(/\s+/).filter(Boolean);
      const cKey = parts.length === 1 && cSet.has(parts[0])
        ? parts[0]
        : parts.length === 2 && ((parts[0] === '-' && cSet.has(parts[1])) ? parts[1] : null);
      if (cKey && !consonants[cKey]) {
        const seg = sliceConsonantFromOto(pcm44Of(wav), oto, vowelRmsDb, nextOffsetFor(oto));
        if (seg) consonants[cKey] = { ...seg, key: cKey };
      }
    }
    for (const oto of entries) {
      const wav = findWavForOto(oto, lookup);
      if (!wav) continue;
      const parts = clean(oto.alias).toLowerCase().split(/\s+/).filter(Boolean);
      if (parts.length === 2 && cSet.has(parts[0]) && vSet.has(parts[1])) {
        if (!vowels[parts[1]]) {
          const seg = sliceVowelFromOto(pcm44Of(wav), oto, false, nextPreutterFor(oto), {
            isMultiEntryFile: isMultiEntryFile(oto),
          });
          if (seg) vowels[parts[1]] = { ...seg, key: parts[1] };
        }
        if (!consonants[parts[0]]) {
          const seg = sliceConsonantFromOto(pcm44Of(wav), oto, vowelRmsDb, nextOffsetFor(oto));
          if (seg) consonants[parts[0]] = { ...seg, key: parts[0] };
        }
      } else if (parts.length === 2 && parts[1] === '-' && cSet.has(parts[0]) && !consonants[parts[0]]) {
        const seg = sliceConsonantFromOto(pcm44Of(wav), oto, vowelRmsDb, nextOffsetFor(oto));
        if (seg) consonants[parts[0]] = { ...seg, key: parts[0] };
      }
    }
  }

  // Median detected F0 across extracted vowels
  const f0s = Object.values(vowels)
    .map(v => v.detectedF0)
    .filter((f): f is number => f !== null && Number.isFinite(f))
    .sort((a, b) => a - b);
  const medianF0 = f0s.length > 0 ? f0s[Math.floor(f0s.length / 2)] : null;

  return {
    sourceLanguage,
    folders,
    activeFolder,
    vowels,
    consonants,
    bakedCv,
    availableBakedCvCount,
    medianF0,
    totalWavCount: options.totalArchiveWavCount ?? Object.keys(options.wavs).length,
    totalOtoCount: entries.length,
  };
}
