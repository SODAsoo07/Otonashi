import type { VowelFormants } from '../consonant/types.js';
import { JAPANESE_VOWEL_FORMANTS } from '../consonant/vowels.js';
import {
  ENGLISH_ONSET_CONSONANTS,
  ENGLISH_PREVIEW_ENTRIES,
  ENGLISH_PREVIEW_VOWELS,
  ENGLISH_VOWEL_LIST,
} from './english.js';
import { JAPANESE_TANDOKU, type TandokuEntry } from './japanese.js';
import { KOREAN_CODA_LIST, KOREAN_ONSET_LIST, KOREAN_TANDOKU, KOREAN_VOWELS, KOREAN_VOWEL_FORMANTS } from './korean.js';

/** Languages supported by Otonashi Easy Mode voicebank generation. */
export type VoicebankLanguageId = 'ja' | 'ko' | 'en';

/** Easy Mode output format ids (independent of language, validated via each LanguageAdapter). */
export type EasyFormatId = 'tandoku' | 'cvvc' | 'vcv' | 'ko-cvvc' | 'arpasing';

export interface LanguageVowelInfo {
  /** Canonical vowel key used for per-vowel WAV source mapping (e.g. 'a', 'eo', 'iy'). */
  key: string;
  /** Short display token (e.g. 'あ', 'ㅏ', 'iy'). */
  shortLabel: string;
  /** Descriptive label (e.g. 'あ (a)', 'ㅏ (a)', 'iy (beat)'). */
  label: string;
  example?: string;
  formants: VowelFormants;
}

export interface LanguageGridRow {
  row: string;
  label: string;
  cells: Array<TandokuEntry | null>;
}

export interface LanguageAdapter {
  id: VoicebankLanguageId;
  vowels: readonly LanguageVowelInfo[];
  defaultFormat: EasyFormatId;
  supportedFormats: readonly EasyFormatId[];
  previewEntries: readonly TandokuEntry[];
  /** Normalizes a requested format to one supported by this language. */
  resolveFormat: (format?: EasyFormatId) => EasyFormatId;
  /** Default voicebank folder/character name for this language + format. */
  defaultBankName: (format: EasyFormatId) => string;
  /** Quick Listen grid layout for Easy Mode. */
  gridRows: () => LanguageGridRow[];
}

const JA_VOWEL_COLUMNS = ['a', 'i', 'u', 'e', 'o'] as const;
const JA_ROW_ORDER = ['a', 'ka', 'sa', 'ta', 'na', 'ha', 'ma', 'ya', 'ra', 'wa', 'ga', 'za', 'da', 'ba', 'pa', 'n'];

const JA_GRID: LanguageGridRow[] = [
  ...JA_ROW_ORDER,
  ...new Set(JAPANESE_TANDOKU.filter(e => e.glide).map(e => e.row)),
].map(row => ({
  row,
  label: row,
  cells: JA_VOWEL_COLUMNS.map(
    v => JAPANESE_TANDOKU.find(e => e.row === row && (e.vowel === v || (e.vowel === null && v === 'a'))) ?? null,
  ),
}));

const KO_GRID: LanguageGridRow[] = [
  ...KOREAN_ONSET_LIST.map(o => ({
    row: `ko-${o.jamo}`,
    label: o.jamo,
    cells: KOREAN_VOWELS.map(v => KOREAN_TANDOKU.find(e => e.row === `ko-${o.jamo}` && e.column === v.roman) ?? null),
  })),
  ...(['a', 'eo', 'o', 'u', 'eu', 'i', 'e'] as const).map(t => ({
    row: `ko-batchim-${t}`,
    label: t,
    cells: KOREAN_CODA_LIST.map(c => KOREAN_TANDOKU.find(e => e.row === `ko-batchim-${t}` && e.column === c.roman) ?? null),
  })),
];

const EN_GRID: LanguageGridRow[] = [
  // Split 16 English vowels into two clean 8-column rows so they align with the 8-column CV rows below.
  {
    row: 'en-V-1',
    label: 'V1',
    cells: ENGLISH_VOWEL_LIST.slice(0, 8).map(v => ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === v.id) ?? null),
  },
  {
    row: 'en-V-2',
    label: 'V2',
    cells: ENGLISH_VOWEL_LIST.slice(8, 16).map(v => ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === v.id) ?? null),
  },
  ...ENGLISH_ONSET_CONSONANTS.filter(c => c.id !== 'dx' && c.id !== 'q').map(c => ({
    row: `en-${c.id}`,
    label: c.id,
    cells: ENGLISH_PREVIEW_VOWELS.map(
      v => ENGLISH_PREVIEW_ENTRIES.find(e => e.row === `en-${c.id}` && e.column === v) ?? null,
    ),
  })),
];

export const JAPANESE_LANGUAGE_ADAPTER: LanguageAdapter = {
  id: 'ja',
  vowels: [
    { key: 'a', shortLabel: 'あ', label: 'あ (a)', formants: JAPANESE_VOWEL_FORMANTS.a },
    { key: 'i', shortLabel: 'い', label: 'い (i)', formants: JAPANESE_VOWEL_FORMANTS.i },
    { key: 'u', shortLabel: 'う', label: 'う (u)', formants: JAPANESE_VOWEL_FORMANTS.u },
    { key: 'e', shortLabel: 'え', label: 'え (e)', formants: JAPANESE_VOWEL_FORMANTS.e },
    { key: 'o', shortLabel: 'お', label: 'お (o)', formants: JAPANESE_VOWEL_FORMANTS.o },
  ],
  defaultFormat: 'tandoku',
  supportedFormats: ['tandoku', 'cvvc', 'vcv'],
  previewEntries: JAPANESE_TANDOKU,
  resolveFormat: f => (f === 'cvvc' || f === 'vcv' ? f : 'tandoku'),
  defaultBankName: f => `otonashi-${f === 'cvvc' || f === 'vcv' ? f : 'tandoku'}`,
  gridRows: () => JA_GRID,
};

export const KOREAN_LANGUAGE_ADAPTER: LanguageAdapter = {
  id: 'ko',
  vowels: [
    { key: 'a', shortLabel: 'ㅏ', label: 'ㅏ (a)', formants: KOREAN_VOWEL_FORMANTS.a },
    { key: 'eo', shortLabel: 'ㅓ', label: 'ㅓ (eo)', formants: KOREAN_VOWEL_FORMANTS.eo },
    { key: 'o', shortLabel: 'ㅗ', label: 'ㅗ (o)', formants: KOREAN_VOWEL_FORMANTS.o },
    { key: 'u', shortLabel: 'ㅜ', label: 'ㅜ (u)', formants: KOREAN_VOWEL_FORMANTS.u },
    { key: 'eu', shortLabel: 'ㅡ', label: 'ㅡ (eu)', formants: KOREAN_VOWEL_FORMANTS.eu },
    { key: 'i', shortLabel: 'ㅣ', label: 'ㅣ (i)', formants: KOREAN_VOWEL_FORMANTS.i },
    { key: 'e', shortLabel: 'ㅔ', label: 'ㅔ/ㅐ (e)', formants: KOREAN_VOWEL_FORMANTS.e },
  ],
  defaultFormat: 'tandoku',
  supportedFormats: ['tandoku', 'ko-cvvc'],
  previewEntries: KOREAN_TANDOKU,
  resolveFormat: f => (f === 'ko-cvvc' ? 'ko-cvvc' : 'tandoku'),
  defaultBankName: f => (f === 'ko-cvvc' ? 'otonashi-ko-cvvc' : 'otonashi-ko-cv'),
  gridRows: () => KO_GRID,
};

export const ENGLISH_LANGUAGE_ADAPTER: LanguageAdapter = {
  id: 'en',
  vowels: ENGLISH_VOWEL_LIST.map(v => ({
    key: v.id,
    shortLabel: v.id,
    label: `${v.id} (${v.example})`,
    example: v.example,
    formants: v.formants,
  })),
  defaultFormat: 'arpasing',
  supportedFormats: ['arpasing'],
  previewEntries: ENGLISH_PREVIEW_ENTRIES,
  resolveFormat: () => 'arpasing',
  defaultBankName: () => 'otonashi-en-arpasing',
  gridRows: () => EN_GRID,
};

export const LANGUAGE_ADAPTERS: Record<VoicebankLanguageId, LanguageAdapter> = {
  ja: JAPANESE_LANGUAGE_ADAPTER,
  ko: KOREAN_LANGUAGE_ADAPTER,
  en: ENGLISH_LANGUAGE_ADAPTER,
};

export const VOICEBANK_LANGUAGE_IDS: readonly VoicebankLanguageId[] = ['ja', 'ko', 'en'];

export function getLanguageAdapter(id: VoicebankLanguageId): LanguageAdapter {
  return LANGUAGE_ADAPTERS[id] ?? JAPANESE_LANGUAGE_ADAPTER;
}
