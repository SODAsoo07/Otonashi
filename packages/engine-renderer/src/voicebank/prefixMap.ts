import type { VoicebankFile } from './build.js';
import { otoLine } from './oto.js';
import { decodeOtoText, parseOtoIni } from './otoParser.js';
import { encodeShiftJis, isShiftJisSafe } from './sjis.js';
import { formatSubbanksYaml, type SubbankEntry } from './timbrePresets.js';

/** One pitch layer of a multi-pitch UTAU / OpenUtau voicebank. */
export interface MultiPitchEntry {
  /** Note label shown in folders and prefix.map (e.g. 'G3', 'C4', 'F4'). */
  label: string;
  /** Target pitch in Hz (40..2000). */
  hz: number;
  /** Optional explicit alias suffix (defaults to `_${label}`, e.g. '_C4'). */
  suffix?: string;
}

/** Multi-pitch export configuration stored inside `EasyRecipe`. */
export interface MultiPitchConfig {
  enabled: boolean;
  pitches: MultiPitchEntry[];
}

/**
 * Root-only metadata files that must NEVER be copied into pitch subfolders.
 * In particular, placing `character.txt` inside a subfolder causes OpenUtau to fail to recognize
 * the root voicebank folder as a single multi-pitch singer.
 */
export const ROOT_ONLY_META_FILES = new Set([
  'character.txt',
  'character.yaml',
  'prefix.map',
  'readme.txt',
  'presamp.ini',
]);

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const UTAU_PREFIX_MIN_MIDI = 24; // C1
const UTAU_PREFIX_MAX_MIDI = 107; // B7
const SUGGEST_MIN_MIDI = 48; // C3
const SUGGEST_MAX_MIDI = 84; // C6

const utf8 = (text: string) => new TextEncoder().encode(text);

export function hzToMidi(hz: number): number {
  return Math.round(69 + 12 * Math.log2(Math.max(20, hz) / 440));
}

export function midiToPitchHz(midi: number): number {
  return Math.round(440 * Math.pow(2, (midi - 69) / 12) * 100) / 100;
}

export function midiToPitchLabel(midi: number): string {
  const note = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${note}${octave}`;
}

/** Sanitizes a pitch entry label into a safe subfolder name across Windows/macOS/Linux/ZIP. */
export function sanitizePitchFolderName(entry: MultiPitchEntry): string {
  const cleaned = entry.label.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  return cleaned.length > 0 ? cleaned : midiToPitchLabel(hzToMidi(entry.hz));
}

/** Normalizes the alias suffix for a pitch entry (e.g. `C4` -> `_C4`). */
export function normalizePitchSuffix(entry: MultiPitchEntry): string {
  const raw = entry.suffix?.trim();
  if (raw && raw.length > 0) return raw;
  return `_${sanitizePitchFolderName(entry)}`;
}

/**
 * Sorts pitch entries ascending by frequency, clamps Hz to safe bounds, and drops duplicates
 * sharing the same MIDI note or sanitized folder name.
 */
export function normalizeMultiPitchEntries(entries: MultiPitchEntry[]): MultiPitchEntry[] {
  const valid = entries
    .filter(e => e && typeof e.hz === 'number' && Number.isFinite(e.hz) && e.hz >= 40 && e.hz <= 2000)
    .map(e => {
      const label = (e.label || midiToPitchLabel(hzToMidi(e.hz))).trim();
      const hz = Math.round(e.hz * 100) / 100;
      const suffix = e.suffix?.trim();
      return {
        label,
        hz,
        ...(suffix ? { suffix } : {}),
      };
    })
    .sort((a, b) => a.hz - b.hz);

  const seenFolders = new Set<string>();
  const seenSuffixes = new Set<string>();
  const out: MultiPitchEntry[] = [];
  for (const e of valid) {
    const folder = sanitizePitchFolderName(e);
    const suffix = normalizePitchSuffix(e);
    if (seenFolders.has(folder) || seenSuffixes.has(suffix)) continue;
    seenFolders.add(folder);
    seenSuffixes.add(suffix);
    out.push(e);
  }
  return out;
}

/**
 * Suggests a natural 2-pitch or 3-pitch scale centered around `baseHz`:
 * - 2 pitches: `[base, base + 5st]` (or `[base - 5st, base]` when `base` is high)
 * - 3 pitches: `[base - 5st, base, base + 5st]` clamped to C3..C5
 */
export function generateMultiPitchSuggestions(baseHz: number, count: 2 | 3): MultiPitchEntry[] {
  const baseMidi = Math.max(SUGGEST_MIN_MIDI, Math.min(SUGGEST_MAX_MIDI, hzToMidi(baseHz)));
  let midis: number[];
  if (count === 2) {
    if (baseMidi + 5 <= SUGGEST_MAX_MIDI) midis = [baseMidi, baseMidi + 5];
    else midis = [Math.max(SUGGEST_MIN_MIDI, baseMidi - 5), baseMidi];
  } else {
    const lo = Math.max(SUGGEST_MIN_MIDI, baseMidi - 5);
    const hi = Math.min(SUGGEST_MAX_MIDI, baseMidi + 5);
    const mid = lo === SUGGEST_MIN_MIDI && hi - lo < 10 ? lo + 5 : hi === SUGGEST_MAX_MIDI && hi - lo < 10 ? hi - 5 : baseMidi;
    midis = Array.from(new Set([lo, mid, hi])).sort((a, b) => a - b);
  }
  return midis.map(m => ({
    label: midiToPitchLabel(m),
    hz: midiToPitchHz(m),
    suffix: `_${midiToPitchLabel(m)}`,
  }));
}

/**
 * Generates UTAU/OpenUtau `prefix.map` lines (`pitch\tprefix\tsuffix`) ordered from highest
 * MIDI note (`B7`) down to lowest (`C1`), splitting adjacent pitches at their semitone midpoint.
 */
export function generatePrefixMapLines(
  pitches: MultiPitchEntry[],
  options: { minMidi?: number; maxMidi?: number } = {},
): string[] {
  const sorted = normalizeMultiPitchEntries(pitches);
  if (sorted.length === 0) return [];
  const minMidi = options.minMidi ?? UTAU_PREFIX_MIN_MIDI;
  const maxMidi = options.maxMidi ?? UTAU_PREFIX_MAX_MIDI;
  const anchored = sorted.map(p => ({
    midi: hzToMidi(p.hz),
    suffix: normalizePitchSuffix(p),
  }));

  const lines: string[] = [];
  for (let midi = maxMidi; midi >= minMidi; midi--) {
    let best = anchored[0];
    let bestDist = Math.abs(midi - best.midi);
    for (let i = 1; i < anchored.length; i++) {
      const d = Math.abs(midi - anchored[i].midi);
      if (d < bestDist) {
        bestDist = d;
        best = anchored[i];
      }
    }
    lines.push(`${midiToPitchLabel(midi)}\t\t${best.suffix}`);
  }
  return lines;
}

export function formatPrefixMap(
  pitches: MultiPitchEntry[],
  options: { minMidi?: number; maxMidi?: number } = {},
): string {
  const lines = generatePrefixMapLines(pitches, options);
  return lines.length > 0 ? `${lines.join('\r\n')}\r\n` : '';
}

/** Appends a pitch suffix to every alias inside an encoded `oto.ini`, preserving line encoding. */
export function applySuffixToOtoBytes(
  otoBytes: Uint8Array,
  encoding: 'shift_jis' | 'utf-8',
  suffix: string,
): Uint8Array {
  const decoded = decodeOtoText(otoBytes, encoding);
  const entries = parseOtoIni(decoded);
  const outLines = entries.map(e => otoLine({
    filename: e.filename,
    alias: `${e.alias}${suffix}`,
    offsetMs: e.offsetMs,
    consonantMs: e.consonantMs,
    cutoffMs: e.cutoffMs,
    preutterMs: e.preutterMs,
    overlapMs: e.overlapMs,
  }));
  const text = outLines.length > 0 ? `${outLines.join('\r\n')}\r\n` : '';
  return encoding === 'shift_jis' ? encodeShiftJis(text) : utf8(text);
}

/**
 * Splits a single-pitch build's file list into subfolder audio/oto files (with alias suffix applied)
 * and root-only metadata files (never written into subfolders so OpenUtau recognizes the root bank).
 */
export function packagePitchSubfolderFiles(
  pitch: MultiPitchEntry,
  baseFiles: VoicebankFile[],
  encoding: 'shift_jis' | 'utf-8',
): { subfolderFiles: VoicebankFile[]; rootMetaFiles: VoicebankFile[] } {
  const folder = sanitizePitchFolderName(pitch);
  const suffix = normalizePitchSuffix(pitch);
  const subfolderFiles: VoicebankFile[] = [];
  const rootMetaFiles: VoicebankFile[] = [];

  for (const file of baseFiles) {
    const lowName = file.path.toLowerCase();
    if (ROOT_ONLY_META_FILES.has(lowName)) {
      rootMetaFiles.push(file);
      continue;
    }
    if (lowName === 'oto.ini') {
      subfolderFiles.push({
        path: `${folder}/oto.ini`,
        bytes: applySuffixToOtoBytes(file.bytes, encoding, suffix),
      });
      continue;
    }
    subfolderFiles.push({
      path: `${folder}/${file.path}`,
      bytes: file.bytes,
    });
  }

  return { subfolderFiles, rootMetaFiles };
}

export interface MultiPitchRootMetaParams {
  name: string;
  formatLabel: string;
  encoding: 'shift_jis' | 'utf-8';
  phonemizer: string;
  pitches: MultiPitchEntry[];
  formantSummary: string;
  note?: string;
  presampBytes?: Uint8Array;
  /** Optional OpenUtau `subbanks:` entries for multi-pitch + Voice Color export. */
  subbanks?: ReadonlyArray<SubbankEntry>;
}

/** Computes contiguous `tone_ranges` (e.g. `['C1-A3', 'A#3-D4', 'D#4-B7']`) for sorted pitch entries. */
export function computeToneRangesForPitches(
  pitches: MultiPitchEntry[],
  options: { minMidi?: number; maxMidi?: number } = {},
): Array<{ pitch: MultiPitchEntry; range: string }> {
  const sorted = normalizeMultiPitchEntries(pitches);
  if (sorted.length === 0) return [];
  const minMidi = options.minMidi ?? UTAU_PREFIX_MIN_MIDI;
  const maxMidi = options.maxMidi ?? UTAU_PREFIX_MAX_MIDI;
  if (sorted.length === 1) {
    return [{ pitch: sorted[0], range: `${midiToPitchLabel(minMidi)}-${midiToPitchLabel(maxMidi)}` }];
  }
  const midis = sorted.map(p => hzToMidi(p.hz));
  const out: Array<{ pitch: MultiPitchEntry; range: string }> = [];
  for (let i = 0; i < sorted.length; i++) {
    const lo = i === 0 ? minMidi : Math.floor((midis[i - 1] + midis[i]) / 2) + 1;
    const hi = i === sorted.length - 1 ? maxMidi : Math.floor((midis[i] + midis[i + 1]) / 2);
    out.push({ pitch: sorted[i], range: `${midiToPitchLabel(lo)}-${midiToPitchLabel(hi)}` });
  }
  return out;
}

/**
 * Generates the single root-level metadata bundle for a multi-pitch voicebank:
 * `character.txt`, `character.yaml`, `prefix.map`, `readme.txt`, and optional `presamp.ini`.
 */
export function buildMultiPitchRootMetaFiles(params: MultiPitchRootMetaParams): VoicebankFile[] {
  const sorted = normalizeMultiPitchEntries(params.pitches);
  const sjis = params.encoding === 'shift_jis';
  const encodeMeta = (t: string) => (sjis ? encodeShiftJis(t) : utf8(t));
  const safeName = !sjis || isShiftJisSafe(params.name)
    ? params.name
    : params.name.replace(/[^\x20-\x7eぁ-んァ-ヶー]/g, '_');

  const yamlLines = [
    `name: ${JSON.stringify(params.name)}`,
    `text_file_encoding: ${sjis ? 'shift_jis' : 'utf-8'}`,
    'singer_type: classic',
    `default_phonemizer: ${params.phonemizer}`,
  ];
  if (params.subbanks && params.subbanks.length > 0) {
    yamlLines.push(formatSubbanksYaml(params.subbanks));
  }
  yamlLines.push('');

  const files: VoicebankFile[] = [
    {
      path: 'character.txt',
      bytes: encodeMeta(`name=${safeName}\r\nimage=\r\nauthor=\r\nweb=\r\n`),
    },
    {
      path: 'character.yaml',
      bytes: utf8(yamlLines.join('\n')),
    },
    {
      path: 'prefix.map',
      bytes: encodeMeta(formatPrefixMap(sorted)),
    },
    {
      path: 'readme.txt',
      bytes: utf8([
        `${params.name} - ${params.formatLabel} multi-pitch voicebank made with OTONASHI easy mode.`,
        `Pitches (${sorted.length}): ${sorted.map(p => `${p.label} (${p.hz.toFixed(1)} Hz -> ${normalizePitchSuffix(p)})`).join(', ')}.`,
        params.formantSummary,
        `Layout: pitch subfolders with oto.ini (root holds character.txt, character.yaml, prefix.map, readme.txt).`,
        `Files: 44.1 kHz mono 16-bit wav, .frq per wav, oto.ini (${sjis ? 'Shift_JIS' : 'UTF-8'}).`,
        ...(params.note ? [params.note] : []),
        '',
      ].join('\r\n')),
    },
  ];

  if (params.presampBytes) {
    files.push({ path: 'presamp.ini', bytes: params.presampBytes });
  }
  return files;
}
