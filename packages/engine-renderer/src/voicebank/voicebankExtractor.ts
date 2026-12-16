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
import type { PhonemeBoundary } from './sequence.js';
import type { MonoAudioSource } from './sourceManager.js';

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

function sliceVowelFromOto(wav: MonoAudioSource, entry: ParsedOtoEntry, isBareVowel: boolean): ExtractedAudioSegment | null {
  const sr = UTAU_SAMPLE_RATE;
  const pcm = resamplePcm(wav.samples, wav.sampleRate, sr);
  const fileMs = (pcm.length / sr) * 1000;
  const cutEndMs = otoCutoffEndMs(entry, fileMs);
  const startMs = isBareVowel
    ? Math.max(0, entry.offsetMs)
    : Math.max(entry.offsetMs + entry.consonantMs, entry.offsetMs + entry.preutterMs + 20);
  const s0 = Math.max(0, Math.min(pcm.length, Math.round((startMs / 1000) * sr)));
  const s1 = Math.max(s0, Math.min(pcm.length, Math.round((cutEndMs / 1000) * sr)));

  let slice: Float32Array;
  if (s1 - s0 >= Math.round(0.08 * sr)) {
    slice = pcm.slice(s0, s1);
  } else {
    const a = analyzeSource(pcm, sr);
    slice = a.stableEnd - a.stableStart >= Math.round(0.05 * sr)
      ? pcm.slice(a.stableStart, a.stableEnd)
      : pcm.slice(a.start, a.end);
  }
  if (slice.length < Math.round(0.02 * sr)) return null;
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

function sliceConsonantFromOto(wav: MonoAudioSource, entry: ParsedOtoEntry): ExtractedAudioSegment | null {
  const sr = UTAU_SAMPLE_RATE;
  const pcm = resamplePcm(wav.samples, wav.sampleRate, sr);
  const startMs = Math.max(0, entry.offsetMs);
  const preMs = Math.max(entry.preutterMs, 0);
  const endMs = preMs >= 15
    ? Math.min((pcm.length / sr) * 1000, startMs + Math.min(240, preMs + 5))
    : Math.min((pcm.length / sr) * 1000, startMs + 95);
  const s0 = Math.max(0, Math.min(pcm.length, Math.round((startMs / 1000) * sr)));
  const s1 = Math.max(s0, Math.min(pcm.length, Math.round((endMs / 1000) * sr)));
  if (s1 - s0 < Math.round(0.015 * sr)) return null;
  const slice = pcm.slice(s0, s1);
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
  wav: MonoAudioSource,
  oto: ParsedOtoEntry,
  targetEntry: TandokuEntry,
  vowelRmsDb: number,
): ExtractedBakedCv | null {
  const sr = UTAU_SAMPLE_RATE;
  const raw = resamplePcm(wav.samples, wav.sampleRate, sr);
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
function bareCvAlias(cleanAlias: string): { alias: string; isStartOrBare: boolean } {
  if (cleanAlias.startsWith('- ')) return { alias: cleanAlias.slice(2).trim(), isStartOrBare: true };
  if (!cleanAlias.includes(' ')) return { alias: cleanAlias, isStartOrBare: true };
  const parts = cleanAlias.split(/\s+/);
  if (parts.length === 2 && /^(a|i|u|e|o|n)$/.test(parts[0])) {
    return { alias: parts[1], isStartOrBare: false };
  }
  return { alias: cleanAlias, isStartOrBare: false };
}

/**
 * Extracts vowels, consonants, and (for CV banks) baked CV entries from an existing UTAU voicebank.
 */
export function extractVoicebankSources(options: ExtractVoicebankOptions): ExtractedVoicebank {
  const lookup = buildWavLookup(options.wavs);
  const folderSet = new Set(options.otoEntries.map(e => e.folder));
  const folders = [...folderSet].sort();
  const activeFolder = options.folder !== undefined && folderSet.has(options.folder)
    ? options.folder
    : (folders[0] ?? '');

  const entries = options.otoEntries.filter(e => e.folder === activeFolder);
  const sourceLanguage = options.sourceLanguage ?? detectVoicebankLanguage(entries);
  const vowelRmsDb = options.vowelRmsDb ?? DEFAULT_TANDOKU_SETTINGS.vowelRmsDb;
  const clean = (a: string) => stripAliasAffixes(a, options.stripPrefixes, options.stripSuffixes);

  const vowels: Record<string, ExtractedAudioSegment> = {};
  const consonants: Record<string, ExtractedAudioSegment> = {};
  const bakedCv: Record<string, ExtractedBakedCv> = {};

  if (sourceLanguage === 'ja') {
    const jaByAlias = new Map<string, TandokuEntry>();
    for (const e of JAPANESE_TANDOKU) {
      jaByAlias.set(e.alias, e);
      jaByAlias.set(e.roman, e);
    }

    // Pass 1: bare / start entries first (highest quality for CV extraction & baking)
    const bareCandidates: Array<{ oto: ParsedOtoEntry; tandoku: TandokuEntry; wav: MonoAudioSource; bare: boolean }> = [];
    for (const oto of entries) {
      const wav = findWavForOto(oto, lookup);
      if (!wav) continue;
      const { alias, isStartOrBare } = bareCvAlias(clean(oto.alias));
      const tandoku = jaByAlias.get(alias) ?? jaByAlias.get(alias.toLowerCase());
      if (!tandoku) continue;
      bareCandidates.push({ oto, tandoku, wav, bare: isStartOrBare });
    }
    // Sort bare/start entries before VCV-derived entries
    bareCandidates.sort((a, b) => Number(b.bare) - Number(a.bare));

    // Extract pure vowels first (あ い う え お), fallback to CV vowel bodies
    for (const c of bareCandidates) {
      if (!c.tandoku.consonant && c.tandoku.vowel && !vowels[c.tandoku.vowel]) {
        const seg = sliceVowelFromOto(c.wav, c.oto, true);
        if (seg) vowels[c.tandoku.vowel] = { ...seg, key: c.tandoku.vowel };
      }
    }
    for (const c of bareCandidates) {
      if (c.tandoku.vowel && !vowels[c.tandoku.vowel]) {
        const seg = sliceVowelFromOto(c.wav, c.oto, false);
        if (seg) vowels[c.tandoku.vowel] = { ...seg, key: c.tandoku.vowel };
      }
    }

    // Extract consonants (prefer vowel 'a' syllable like か/さ/た, then any syllable with that consonant)
    const consSorted = [...bareCandidates].sort((a, b) => {
      const score = (x: typeof a) => (x.bare ? 4 : 0) + (x.tandoku.vowel === 'a' ? 2 : 0) + (x.tandoku.glide ? -1 : 0);
      return score(b) - score(a);
    });
    for (const c of consSorted) {
      const cKey = c.tandoku.consonant;
      if (!cKey || consonants[cKey]) continue;
      const seg = sliceConsonantFromOto(c.wav, c.oto);
      if (seg) consonants[cKey] = { ...seg, key: cKey };
    }

    // Extract baked original CV entries
    for (const c of bareCandidates) {
      if (!c.bare || bakedCv[c.tandoku.alias]) continue;
      const baked = buildBakedCvEntry(c.wav, c.oto, c.tandoku, vowelRmsDb);
      if (baked) bakedCv[c.tandoku.alias] = baked;
    }
  } else if (sourceLanguage === 'ko') {
    const koByKey = new Map<string, TandokuEntry>();
    for (const e of KOREAN_TANDOKU) {
      koByKey.set(e.alias.toLowerCase(), e);
      if (e.label) koByKey.set(e.label, e);
    }
    const candidates: Array<{ oto: ParsedOtoEntry; tandoku: TandokuEntry; wav: MonoAudioSource; bare: boolean }> = [];
    for (const oto of entries) {
      const wav = findWavForOto(oto, lookup);
      if (!wav) continue;
      const cAlias = clean(oto.alias);
      const isStart = cAlias.startsWith('- ');
      const stripped = isStart ? cAlias.slice(2).trim() : cAlias;
      const tandoku = koByKey.get(stripped) ?? koByKey.get(stripped.toLowerCase());
      if (!tandoku) continue;
      candidates.push({ oto, tandoku, wav, bare: !stripped.includes(' ') || Boolean(tandoku.coda) });
    }

    // Extract 7 Korean monophthongs
    for (const c of candidates) {
      if (!c.tandoku.consonantSpec && !c.tandoku.coda && !c.tandoku.glide && c.tandoku.korean && !vowels[c.tandoku.korean]) {
        const seg = sliceVowelFromOto(c.wav, c.oto, true);
        if (seg) vowels[c.tandoku.korean] = { ...seg, key: c.tandoku.korean };
      }
    }
    for (const c of candidates) {
      if (!c.tandoku.coda && c.tandoku.korean && !vowels[c.tandoku.korean]) {
        const seg = sliceVowelFromOto(c.wav, c.oto, false);
        if (seg) vowels[c.tandoku.korean] = { ...seg, key: c.tandoku.korean };
      }
    }

    // Extract Korean onsets (prefer vowel 'a' like 가/사/타)
    const koConsSorted = [...candidates].sort((a, b) => Number(b.tandoku.korean === 'a' && !b.tandoku.glide) - Number(a.tandoku.korean === 'a' && !a.tandoku.glide));
    for (const c of koConsSorted) {
      const cKey = c.tandoku.consonantSpec?.id;
      if (!cKey || c.tandoku.coda || consonants[cKey]) continue;
      const seg = sliceConsonantFromOto(c.wav, c.oto);
      if (seg) consonants[cKey] = { ...seg, key: cKey };
    }

    // Extract baked original Korean CV entries (excluding batchim codas for CV preservation)
    for (const c of candidates) {
      if (c.tandoku.coda || bakedCv[c.tandoku.alias]) continue;
      const baked = buildBakedCvEntry(c.wav, c.oto, c.tandoku, vowelRmsDb);
      if (baked) bakedCv[c.tandoku.alias] = baked;
    }
  } else {
    // English ARPAsing
    const vSet = new Set<string>(ENGLISH_VOWEL_LIST.map(v => v.id));
    const cSet = new Set<string>(ENGLISH_CONSONANT_LIST.map(c => c.id));

    for (const oto of entries) {
      const wav = findWavForOto(oto, lookup);
      if (!wav) continue;
      const a = clean(oto.alias).toLowerCase();
      const parts = a.split(/\s+/).filter(Boolean);
      if (parts.length === 1 && vSet.has(parts[0]) && !vowels[parts[0]]) {
        const seg = sliceVowelFromOto(wav, oto, true);
        if (seg) vowels[parts[0]] = { ...seg, key: parts[0] };
      } else if (parts.length === 2 && parts[0] === '-' && vSet.has(parts[1]) && !vowels[parts[1]]) {
        const seg = sliceVowelFromOto(wav, oto, true);
        if (seg) vowels[parts[1]] = { ...seg, key: parts[1] };
      }
    }
    for (const oto of entries) {
      const wav = findWavForOto(oto, lookup);
      if (!wav) continue;
      const parts = clean(oto.alias).toLowerCase().split(/\s+/).filter(Boolean);
      if (parts.length === 2 && cSet.has(parts[0]) && vSet.has(parts[1])) {
        if (!vowels[parts[1]]) {
          const seg = sliceVowelFromOto(wav, oto, false);
          if (seg) vowels[parts[1]] = { ...seg, key: parts[1] };
        }
        if (!consonants[parts[0]]) {
          const seg = sliceConsonantFromOto(wav, oto);
          if (seg) consonants[parts[0]] = { ...seg, key: parts[0] };
        }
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
    medianF0,
    totalWavCount: Object.keys(options.wavs).length,
    totalOtoCount: entries.length,
  };
}
