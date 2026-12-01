import { findConsonantPreset } from '../consonant/presets.js';
import type { ConsonantSpec } from '../consonant/types.js';
import { encodeFrq } from '../frq.js';
import { detectPitchCurve } from '../pitch.js';
import { UTAU_SAMPLE_RATE, gainForPeak, resamplePcm } from '../utauPcm.js';
import { encodeWav16 } from '../wav.js';
import { analyzeSource, type SourceAnalysis } from './analysis.js';
import type { BakedEntry } from './bake.js';
import { checkVoicebank, type VoicebankCheck } from './check.js';
import { JAPANESE_TANDOKU, type TandokuEntry } from './japanese.js';
import { otoLine, standaloneCvOto, type OtoEntry } from './oto.js';
import { renderPhonemeSequence, type Phoneme, type PhonemeBoundary } from './sequence.js';
import { encodeShiftJis, isShiftJisSafe } from './sjis.js';
import { prepareVowelSource, type PreparedVowelSource, type VowelMode } from './vowel.js';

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
  const base = override.consonant ?? findConsonantPreset(entry.consonant);
  if (!base) return undefined;
  const scale = override.consonantScale ?? 1;
  const gain = override.consonantGainDb ?? 0;
  if (scale === 1 && gain === 0) return base;
  return { ...base, segments: base.segments.map(s => ({ ...s, durationMs: s.durationMs * scale, levelDb: s.levelDb + gain })) };
}

/** The recipe: everything needed to re-render the same bank. JSON-serializable apart from audio. */
export interface TandokuSettings {
  /** Voicebank name; kept to ASCII/kana in character.txt (UTAU reads it as Shift_JIS). */
  name: string;
  /** Naturalness strength (자연스러움 강도), 0..5: how far the source is pushed toward a voice. */
  level: number;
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
  /** Per recording line (CVVC / VCV) seed, set by "re-roll this line"; missing = derived from `seed`. */
  lineSeeds?: Record<string, number>;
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
  analysis: SourceAnalysis;
  vowelSource: PreparedVowelSource;
  consonantNoise?: Float32Array;
}

const toUtauRate = (s: MonoSource) => resamplePcm(s.samples, s.sampleRate, UTAU_SAMPLE_RATE);

export function prepareTandoku(vowel: MonoSource, consonant: MonoSource | undefined, settings: TandokuSettings): PreparedTandoku {
  const samples = toUtauRate(vowel);
  const analysis = analyzeSource(samples, UTAU_SAMPLE_RATE);
  return {
    analysis,
    vowelSource: prepareVowelSource(samples, analysis, settings.targetHz),
    consonantNoise: consonant ? toUtauRate(consonant) : undefined,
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
  const line: Phoneme[] = [{ kind: 'rest', ms: settings.leadMs }];
  if (entry.consonant) line.push({ kind: 'consonant', id: entry.consonant, spec: cellConsonantSpec(entry, o) });
  line.push(entry.vowel ? { kind: 'vowel', vowel: entry.vowel, ms: vowelMs } : { kind: 'moraic-nasal', ms: vowelMs });
  line.push({ kind: 'rest', ms: settings.tailMs });
  return line;
}

/**
 * One entry, for instant preview in the grid. Deterministic per (settings.seed or override, alias).
 * A baked cell returns its baked audio unchanged.
 */
export function renderTandokuEntry(prepared: PreparedTandoku, entry: TandokuEntry, settings: TandokuSettings, baked?: BakedEntry): RenderedEntry {
  if (baked) return { entry, samples: baked.samples.slice(), phonemes: baked.phonemes.map(p => ({ ...p })) };
  const index = JAPANESE_TANDOKU.findIndex(e => e.alias === entry.alias);
  const o = settings.overrides[entry.alias] ?? {};
  const seed = o.seed ?? ((settings.seed * 1000003 + Math.max(0, index) * 131) >>> 0);
  const r = renderPhonemeSequence(tandokuLine(entry, settings), {
    vowelSource: prepared.vowelSource,
    consonantNoise: prepared.consonantNoise,
    level: o.level ?? settings.level,
    vowelRmsDb: settings.vowelRmsDb,
    vowelMode: settings.vowelMode,
    seed,
    transitionScale: o.transitionScale,
  });
  return { entry, samples: r.samples, phonemes: r.phonemes };
}

export interface VoicebankFile {
  path: string;
  bytes: Uint8Array;
}

export interface TandokuBuildResult {
  files: VoicebankFile[];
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
): TandokuBuildResult {
  const rendered: RenderedEntry[] = entries.map(entry => renderTandokuEntry(prepared, entry, settings, baked[entry.alias]));

  // One gain for the whole bank, so consonant/vowel and entry-to-entry levels are kept.
  let peak = 0;
  for (const r of rendered) for (const v of r.samples) peak = Math.max(peak, Math.abs(v));
  const gain = gainForPeak(peak, -1);
  for (const r of rendered) for (let i = 0; i < r.samples.length; i++) r.samples[i] *= gain;

  const withOto = rendered.map(r => ({ ...r, oto: standaloneCvOto(`${r.entry.roman}.wav`, r.entry.alias, r.phonemes, UTAU_SAMPLE_RATE) }));

  const check = checkVoicebank(withOto.map(r => ({
    alias: r.entry.alias,
    samples: r.samples,
    sampleRate: UTAU_SAMPLE_RATE,
    phonemes: r.phonemes,
    family: cellConsonantSpec(r.entry, settings.overrides[r.entry.alias])?.family ?? null,
    oto: r.oto,
  })), prepared.analysis);

  const files = voicebankFiles(settings, withOto.map(r => ({ stem: r.entry.roman, samples: r.samples })), withOto.map(r => r.oto), 'tandoku');
  return { files, entries: withOto, gain, check, analysis: prepared.analysis };
}

const BANK_FORMATS = {
  tandoku: {
    label: 'Japanese standalone CV (tandoku-on)',
    phonemizer: 'OpenUtau.Plugin.Builtin.JapanesePresampPhonemizer',
  },
  cvvc: {
    label: 'Japanese CVVC (CV + VC / VV / ending aliases)',
    phonemizer: 'OpenUtau.Plugin.Builtin.JapaneseCVVCPhonemizer',
  },
  vcv: {
    label: 'Japanese VCV (renzokuon: "- か" / "a か" / "a R" aliases)',
    phonemizer: 'OpenUtau.Plugin.Builtin.JapaneseVCVPhonemizer',
  },
};

/**
 * Everything but the audio decisions: wav + frq per file, Shift_JIS oto.ini and character.txt,
 * character.yaml (OpenUtau's encoding and phonemizer), readme.
 */
export function voicebankFiles(
  settings: TandokuSettings,
  wavs: Array<{ stem: string; samples: Float32Array }>,
  oto: OtoEntry[],
  format: keyof typeof BANK_FORMATS,
): VoicebankFile[] {
  const files: VoicebankFile[] = [];
  for (const w of wavs) {
    files.push({ path: `${w.stem}.wav`, bytes: encodeWav16({ sampleRate: UTAU_SAMPLE_RATE, channels: [w.samples] }) });
    // The bank is pitched to one target, so the frq states it frame by frame (amplitude from the audio).
    const curve = detectPitchCurve(w.samples, UTAU_SAMPLE_RATE, 30, 256, false, settings.targetHz);
    files.push({ path: `${w.stem}_wav.frq`, bytes: new Uint8Array(encodeFrq(curve, 256)) });
  }
  const meta = BANK_FORMATS[format];
  const safeName = isShiftJisSafe(settings.name) ? settings.name : settings.name.replace(/[^\x20-\x7eぁ-んァ-ヶー]/g, '_');
  files.push({ path: 'oto.ini', bytes: encodeShiftJis(`${oto.map(otoLine).join('\r\n')}\r\n`) });
  files.push({ path: 'character.txt', bytes: encodeShiftJis(`name=${safeName}\r\nimage=\r\nauthor=\r\nweb=\r\n`) });
  files.push({ path: 'character.yaml', bytes: utf8([
    `name: ${JSON.stringify(settings.name)}`,
    'text_file_encoding: shift_jis',
    'singer_type: classic',
    `default_phonemizer: ${meta.phonemizer}`,
    '',
  ].join('\n')) });
  files.push({ path: 'readme.txt', bytes: utf8([
    `${settings.name} - ${meta.label} voicebank made with OTONASHI easy mode.`,
    `Pitch: ${settings.targetHz.toFixed(1)} Hz. Level: ${settings.level}/5. Seed: ${settings.seed}.`,
    'Files: 44.1 kHz mono 16-bit wav, .frq per wav, oto.ini (Shift_JIS).',
    '',
  ].join('\r\n')) });
  return files;
}
