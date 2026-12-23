import { ENGLISH_CONSONANT_LIST, ENGLISH_VOWEL_LIST } from './english.js';
import { JAPANESE_TANDOKU } from './japanese.js';
import { KOREAN_ONSET_LIST, KOREAN_TANDOKU } from './korean.js';
import type { VoicebankLanguageId } from './languageAdapter.js';

/**
 * Pure parser for UTAU voicebank metadata (`oto.ini`, `prefix.map`, `character.yaml`) and
 * filename-to-phoneme matchers for bulk vowel/consonant WAV imports.
 */

export interface ParsedOtoEntry {
  /** WAV filename as written in oto.ini (relative to `folder`). */
  filename: string;
  /** Alias string (falls back to filename stem when blank, per UTAU convention). */
  alias: string;
  offsetMs: number;
  /** Fixed (consonant) region length from offset, ms. */
  consonantMs: number;
  /** Negative = length from offset; non-negative = distance from end of file. */
  cutoffMs: number;
  preutterMs: number;
  overlapMs: number;
  /** Subfolder path inside the voicebank archive ('' for root). */
  folder: string;
}

export interface PrefixMapEntry {
  pitch: string;
  prefix: string;
  suffix: string;
}

/** Decodes raw oto.ini / character.txt bytes, auto-detecting UTF-8 vs Shift_JIS. */
export function decodeOtoText(bytes: Uint8Array, preferredEncoding?: 'utf-8' | 'shift_jis'): string {
  // Strip UTF-8 BOM if present
  const clean = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
    ? bytes.subarray(3)
    : bytes;
  const tryDecode = (enc: string, fatal: boolean): string | null => {
    try {
      return new TextDecoder(enc, { fatal }).decode(clean);
    } catch {
      return null;
    }
  };
  if (preferredEncoding === 'shift_jis') {
    return tryDecode('shift_jis', false) ?? tryDecode('utf-8', false) ?? '';
  }
  const utf8 = tryDecode('utf-8', true);
  if (utf8 !== null) return utf8;
  return tryDecode('shift_jis', false) ?? tryDecode('utf-8', false) ?? '';
}

/** Reads `text_file_encoding` from a `character.yaml` string, if specified. */
export function parseCharacterYamlEncoding(yamlText: string): 'utf-8' | 'shift_jis' | undefined {
  const m = yamlText.match(/text_file_encoding\s*:\s*['"]?([a-zA-Z0-9_-]+)/i);
  if (!m) return undefined;
  const enc = m[1].toLowerCase().replace(/-/g, '_');
  if (enc === 'utf_8' || enc === 'utf8') return 'utf-8';
  if (enc === 'shift_jis' || enc === 'sjis' || enc === 'cp932') return 'shift_jis';
  return undefined;
}

/** Parses an `oto.ini` text block into structured entries. */
export function parseOtoIni(text: string, folder = ''): ParsedOtoEntry[] {
  const normFolder = folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const out: ParsedOtoEntry[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const filename = line.slice(0, eq).trim();
    const rest = line.slice(eq + 1);
    const parts = rest.split(',');
    if (parts.length < 6) continue;
    const rawAlias = parts[0].trim();
    const stem = filename.replace(/\.wav$/i, '');
    const alias = rawAlias || stem;
    const num = (s: string) => {
      const v = Number(s.trim());
      return Number.isFinite(v) ? v : 0;
    };
    out.push({
      filename,
      alias,
      offsetMs: num(parts[1]),
      consonantMs: num(parts[2]),
      cutoffMs: num(parts[3]),
      preutterMs: num(parts[4]),
      overlapMs: num(parts[5]),
      folder: normFolder,
    });
  }
  return out;
}

/** Parses UTAU `prefix.map` (`pitch\tprefix\tsuffix`). */
export function parsePrefixMap(text: string): PrefixMapEntry[] {
  const out: PrefixMapEntry[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const parts = rawLine.split('\t');
    if (parts.length < 2) continue;
    out.push({
      pitch: parts[0].trim(),
      prefix: (parts[1] ?? '').trim(),
      suffix: (parts[2] ?? '').trim(),
    });
  }
  return out;
}

/** Resolves UTAU cutoff (negative = length from offset; non-negative = distance from file end) to ms from file start. */
export function otoCutoffEndMs(entry: Pick<ParsedOtoEntry, 'offsetMs' | 'cutoffMs'>, fileMs: number): number {
  const raw = entry.cutoffMs < 0 ? entry.offsetMs - entry.cutoffMs : fileMs - entry.cutoffMs;
  return Math.max(entry.offsetMs + 10, Math.min(fileMs, raw));
}

/** Strips optional phrase-start `- `, pitch prefixes/suffixes, and whitespace from an oto alias. */
export function stripAliasAffixes(alias: string, prefixes: string[] = [], suffixes: string[] = []): string {
  let s = alias.trim();
  for (const p of prefixes) {
    if (p && s.startsWith(p)) { s = s.slice(p.length).trim(); break; }
  }
  for (const suf of suffixes) {
    if (suf && s.endsWith(suf)) { s = s.slice(0, -suf.length).trim(); break; }
  }
  // Common pitch suffix pattern at end of alias (e.g. かC4, か_A3, kaG#4)
  s = s.replace(/[_\s-]?[A-G]#?[1-7]$/, '').trim();
  return s;
}

const ARPA_VOWEL_SET = new Set<string>(ENGLISH_VOWEL_LIST.map(v => v.id));
const ARPA_CONS_SET = new Set<string>(ENGLISH_CONSONANT_LIST.map(c => c.id));
const KO_ROMAN_SET = new Set<string>(KOREAN_TANDOKU.map(e => e.alias));
const JA_KANA_RE = /[\u3040-\u309f\u30a0-\u30ff]/;
const HANGUL_RE = /[\uac00-\ud7a3\u3131-\u3163]/;

/** Auto-detects the primary language of an imported UTAU voicebank from its oto.ini aliases. */
export function detectVoicebankLanguage(entries: ParsedOtoEntry[]): VoicebankLanguageId {
  let ja = 0;
  let ko = 0;
  let en = 0;
  for (const e of entries) {
    const a = stripAliasAffixes(e.alias);
    if (JA_KANA_RE.test(a)) { ja += 3; continue; }
    if (HANGUL_RE.test(a)) { ko += 3; continue; }
    const tokens = a.split(/\s+/).filter(Boolean);
    if (tokens.length === 2) {
      const [t0, t1] = tokens;
      if ((t0 === '-' && (ARPA_VOWEL_SET.has(t1) || ARPA_CONS_SET.has(t1)))
        || (t1 === '-' && (ARPA_VOWEL_SET.has(t0) || ARPA_CONS_SET.has(t0)))
        || (ARPA_VOWEL_SET.has(t0) && (ARPA_VOWEL_SET.has(t1) || ARPA_CONS_SET.has(t1)))
        || (ARPA_CONS_SET.has(t0) && ARPA_VOWEL_SET.has(t1))) {
        en += 2;
      }
      if (/^(a|eo|o|u|eu|i|e)$/.test(t0) && /^(k|K|n|N|t|T|l|L|m|M|p|P|ng|NG|R)$/.test(t1)) {
        ko += 2;
      }
      if (t0 === '-' && /^(kk|tt|pp|jj|ss|eo|eu|yeo|wo|ui|yae)$/.test(t1)) {
        ko += 3;
      }
    } else if (tokens.length === 1) {
      const t = tokens[0].toLowerCase();
      if (ARPA_VOWEL_SET.has(t) && t.length === 2) en += 2;
      if (t === 'eo' || t === 'eu' || t === 'yeo' || t === 'weo' || t === 'eui' || t === 'ui' || t === 'yae' || t.startsWith('gg') || t.startsWith('dd') || t.startsWith('bb') || t.startsWith('jj')) {
        ko += 3;
      } else if (JAPANESE_TANDOKU.some(x => x.roman === t)) {
        ja += 1;
      } else if (KO_ROMAN_SET.has(t)) {
        ko += 1;
      }
    }
  }
  if (en > ja && en > ko) return 'en';
  if (ko > ja && ko >= en) return 'ko';
  return 'ja';
}

const cleanFileStem = (filename: string): string => {
  const base = filename.replace(/^.*[/\\]/, '').replace(/\.[^.]+$/, '').trim();
  return base
    .replace(/^(vowel|v|cons|c|en|ko|ja)[_\-\s]+/i, '')
    .replace(/[_\-\s]+(vowel|cons|v|c|[A-G]#?[1-7])$/i, '')
    .trim();
};

const JA_VOWEL_ALIASES: Record<string, string> = {
  a: 'a', あ: 'a', ア: 'a',
  i: 'i', い: 'i', イ: 'i',
  u: 'u', う: 'u', ウ: 'u',
  e: 'e', え: 'e', エ: 'e',
  o: 'o', お: 'o', オ: 'o',
};

const KO_VOWEL_ALIASES: Record<string, string> = {
  a: 'a', ㅏ: 'a', 아: 'a',
  eo: 'eo', ㅓ: 'eo', 어: 'eo',
  o: 'o', ㅗ: 'o', 오: 'o',
  u: 'u', ㅜ: 'u', 우: 'u',
  eu: 'eu', ㅡ: 'eu', 으: 'eu',
  i: 'i', ㅣ: 'i', 이: 'i',
  e: 'e', ㅔ: 'e', ㅐ: 'e', 에: 'e', 애: 'e', ae: 'e',
};

/**
 * Matches a WAV filename (e.g. `a.wav`, `あ.wav`, `eo.wav`, `어.wav`, `iy.wav`, `vowel_ae.wav`)
 * to the target language's canonical vowel key, or null if unmatched.
 */
export function matchFilenameToVowelKey(filename: string, language: VoicebankLanguageId): string | null {
  const stem = cleanFileStem(filename);
  const low = stem.toLowerCase();
  if (language === 'ja') return JA_VOWEL_ALIASES[stem] ?? JA_VOWEL_ALIASES[low] ?? null;
  if (language === 'ko') return KO_VOWEL_ALIASES[stem] ?? KO_VOWEL_ALIASES[low] ?? null;
  if (ARPA_VOWEL_SET.has(low)) return low;
  return null;
}

const JA_CONSONANT_KEYS = new Set(['k', 's', 'sh', 't', 'ch', 'ts', 'n', 'h', 'ç', 'ɸ', 'm', 'y', 'r', 'w', 'g', 'z', 'j', 'd', 'b', 'p']);
const JA_CONS_ALIASES: Record<string, string> = {
  hy: 'ç', hi: 'ç', ひ: 'ç',
  f: 'ɸ', fu: 'ɸ', ふ: 'ɸ',
  shi: 'sh', し: 'sh',
  chi: 'ch', ち: 'ch',
  tsu: 'ts', つ: 'ts',
  ji: 'j', じ: 'j',
};

/**
 * Matches a WAV filename (e.g. `k.wav`, `ka.wav`, `か.wav`, `sh.wav`, `ㄱ.wav`, `ga.wav`, `th.wav`)
 * to the target language's canonical consonant key, or null if unmatched.
 */
export function matchFilenameToConsonantKey(filename: string, language: VoicebankLanguageId): string | null {
  const stem = cleanFileStem(filename);
  const low = stem.toLowerCase();
  if (language === 'ja') {
    if (JA_CONSONANT_KEYS.has(low)) return low;
    if (JA_CONS_ALIASES[stem]) return JA_CONS_ALIASES[stem];
    if (JA_CONS_ALIASES[low]) return JA_CONS_ALIASES[low];
    const entry = JAPANESE_TANDOKU.find(e => e.consonant && (e.alias === stem || e.roman === low));
    return entry?.consonant ?? null;
  }
  if (language === 'ko') {
    const direct = KOREAN_ONSET_LIST.find(o => o.jamo !== 'ㅇ' && (o.jamo === stem || o.roman === low));
    if (direct) return direct.jamo;
    const alt: Record<string, string> = { kk: 'ㄲ', tt: 'ㄸ', pp: 'ㅃ', l: 'ㄹ' };
    if (alt[low]) return alt[low];
    const entry = KOREAN_TANDOKU.find(e => !e.coda && e.consonantSpec && (e.alias === low || e.label === stem));
    return entry?.consonantSpec?.id ?? null;
  }
  // English ARPAbet
  if (ARPA_CONS_SET.has(low)) return low;
  const enPrefix = low.match(/^([a-z]{1,2})[_\s]?(aa|ae|ah|ao|aw|ax|ay|eh|er|ey|ih|iy|ow|oy|uh|uw)$/);
  if (enPrefix && ARPA_CONS_SET.has(enPrefix[1])) return enPrefix[1];
  return null;
}
