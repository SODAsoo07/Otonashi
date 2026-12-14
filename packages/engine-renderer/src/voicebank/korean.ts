import { findConsonantPreset } from '../consonant/presets.js';
import { KOREAN_CODAS } from '../consonant/presets-ko.js';
import type { ConsonantSegment, ConsonantSpec, VowelFormants } from '../consonant/types.js';
import type { JapaneseVowel } from '../consonant/vowels.js';
import type { TandokuEntry } from './japanese.js';

/**
 * Korean standalone (단독음) list for OpenUtau's KO CV phonemizer: romanized CV aliases ("ga",
 * "gga", "ka", "a", "wa", "eui"; ㅐ/ㅔ are both "e", ㅒ/ㅖ "ye", ㅙ/ㅚ/ㅞ "we") and batchim aliases
 * "{vowel} {coda}" ("a k", "a n", "a ng", "a l", "a m", "a p", "a t"), as that phonemizer looks
 * them up.
 */

export type KoreanVowel = 'a' | 'eo' | 'o' | 'u' | 'eu' | 'i' | 'e';

const UPPER = { f4: 3500, f5: 4500, b1: 80, b2: 100, b3: 150, b4: 250, b5: 300 };

/** Korean monophthongs (Seoul; ㅐ and ㅔ merged), between typical adult male and female values. */
export const KOREAN_VOWEL_FORMANTS: Record<KoreanVowel, VowelFormants> = {
  a: { f1: 800, f2: 1300, f3: 2700, ...UPPER },
  eo: { f1: 620, f2: 1050, f3: 2600, ...UPPER },
  o: { f1: 420, f2: 820, f3: 2500, ...UPPER },
  u: { f1: 350, f2: 900, f3: 2400, ...UPPER },
  eu: { f1: 380, f2: 1450, f3: 2600, ...UPPER },
  i: { f1: 300, f2: 2300, f3: 3000, ...UPPER },
  e: { f1: 500, f2: 1950, f3: 2650, ...UPPER },
};

/** Where y- and w- diphthongs start (the vowel glides from here). */
const GLIDE_FORMANTS = {
  y: { ...KOREAN_VOWEL_FORMANTS.i, f1: 280, f2: 2250 },
  w: { ...KOREAN_VOWEL_FORMANTS.u, f1: 320, f2: 750 },
  eu: KOREAN_VOWEL_FORMANTS.eu,
};

/** The Japanese vowel nearest each one, for consonant transitions (loci) and the level match. */
const NEAREST_JA: Record<KoreanVowel, JapaneseVowel> = { a: 'a', eo: 'o', o: 'o', u: 'u', eu: 'u', i: 'i', e: 'e' };

interface VowelSpelling {
  /** Representative jamo (for the Hangul label). */
  jamo: string;
  roman: string;
  /** The vowel it settles on (the batchim alias uses it: 와 + ㄱ = "a k"). */
  tail: KoreanVowel;
  glide?: keyof typeof GLIDE_FORMANTS;
}

/** KO CV's 17 distinct vowel spellings. */
export const KOREAN_VOWELS: VowelSpelling[] = [
  { jamo: 'ㅏ', roman: 'a', tail: 'a' },
  { jamo: 'ㅑ', roman: 'ya', tail: 'a', glide: 'y' },
  { jamo: 'ㅓ', roman: 'eo', tail: 'eo' },
  { jamo: 'ㅕ', roman: 'yeo', tail: 'eo', glide: 'y' },
  { jamo: 'ㅗ', roman: 'o', tail: 'o' },
  { jamo: 'ㅛ', roman: 'yo', tail: 'o', glide: 'y' },
  { jamo: 'ㅜ', roman: 'u', tail: 'u' },
  { jamo: 'ㅠ', roman: 'yu', tail: 'u', glide: 'y' },
  { jamo: 'ㅡ', roman: 'eu', tail: 'eu' },
  { jamo: 'ㅣ', roman: 'i', tail: 'i' },
  { jamo: 'ㅔ', roman: 'e', tail: 'e' },
  { jamo: 'ㅖ', roman: 'ye', tail: 'e', glide: 'y' },
  { jamo: 'ㅘ', roman: 'wa', tail: 'a', glide: 'w' },
  { jamo: 'ㅞ', roman: 'we', tail: 'e', glide: 'w' },
  { jamo: 'ㅝ', roman: 'weo', tail: 'eo', glide: 'w' },
  { jamo: 'ㅟ', roman: 'wi', tail: 'i', glide: 'w' },
  { jamo: 'ㅢ', roman: 'eui', tail: 'i', glide: 'eu' },
];

/** A Korean vowel spelling (KOREAN_VOWELS roman) as the engine sings it, or null if unknown. */
export function koreanVowelFields(roman: string): { vowel: JapaneseVowel; formants: VowelFormants; glide?: VowelFormants; korean: KoreanVowel } | null {
  const v = KOREAN_VOWELS.find(x => x.roman === roman);
  if (!v) return null;
  return { vowel: NEAREST_JA[v.tail], formants: KOREAN_VOWEL_FORMANTS[v.tail], glide: v.glide ? GLIDE_FORMANTS[v.glide] : undefined, korean: v.tail };
}

// Korean consonants built from the bank's (tuned) Japanese presets: lenis stops with a moderate
// breathy release, aspirated ones with a long strong one, tense ones with a longer closure, a
// sharp burst and almost none.
const preset = (id: string): ConsonantSpec => {
  const p = findConsonantPreset(id);
  if (!p) throw new Error(`no consonant preset "${id}"`);
  return p;
};
const map = (spec: ConsonantSpec, id: string, f: (s: ConsonantSegment) => ConsonantSegment | null, extra: ConsonantSegment[] = []): ConsonantSpec => ({
  ...spec,
  id,
  segments: [...spec.segments.map(f).filter((s): s is ConsonantSegment => s !== null), ...extra],
});
const aspiration = (durationMs: number, levelDb: number): ConsonantSegment => ({ kind: 'aspiration', durationMs, levelDb, riseMs: 2, fallMs: Math.min(15, durationMs / 3) });
const stop = (base: string, id: string, kind: 'lenis' | 'aspirated' | 'tense'): ConsonantSpec => map(preset(base), id, s => {
  if (s.kind === 'closure') return { ...s, durationMs: kind === 'tense' ? s.durationMs * 1.6 : s.durationMs };
  if (s.kind === 'burst') return { ...s, levelDb: s.levelDb + (kind === 'lenis' ? -2 : 2) };
  if (s.kind === 'aspiration') return kind === 'lenis' ? aspiration(45, -16) : kind === 'aspirated' ? aspiration(80, -10) : aspiration(8, -24);
  return s;
});
const fricative = (base: string, id: string, tense: boolean): ConsonantSpec => map(preset(base), id, s =>
  s.kind === 'frication' ? { ...s, durationMs: s.durationMs * (tense ? 1.3 : 1), levelDb: s.levelDb + (tense ? 3 : 0) } : s,
tense ? [] : [aspiration(20, -16)]);
const affricate = (id: string, kind: 'lenis' | 'aspirated' | 'tense'): ConsonantSpec => map(preset('ch'), id, s => {
  if (s.kind === 'closure' && kind === 'tense') return { ...s, durationMs: s.durationMs * 1.6 };
  if (s.kind === 'frication' && kind === 'tense') return { ...s, durationMs: s.durationMs * 0.6 };
  return s;
}, kind === 'aspirated' ? [aspiration(50, -12)] : []);

interface Onset {
  jamo: string;
  roman: string;
  /** Place for the consonant-vowel transition, as a Japanese consonant id; null for ㅇ. */
  locus: string | null;
  spec: (beforeI: boolean) => ConsonantSpec | null;
}

/** KO CV's onsets, in Hangul order. ㅅ / ㅆ before ㅣ and y- are palatal (시 = [ɕi]). */
export const KOREAN_ONSET_LIST: Onset[] = [
  { jamo: 'ㄱ', roman: 'g', locus: 'k', spec: () => stop('k', 'ㄱ', 'lenis') },
  { jamo: 'ㄲ', roman: 'gg', locus: 'k', spec: () => stop('k', 'ㄲ', 'tense') },
  { jamo: 'ㄴ', roman: 'n', locus: 'n', spec: () => ({ ...preset('n'), id: 'ㄴ' }) },
  { jamo: 'ㄷ', roman: 'd', locus: 't', spec: () => stop('t', 'ㄷ', 'lenis') },
  { jamo: 'ㄸ', roman: 'dd', locus: 't', spec: () => stop('t', 'ㄸ', 'tense') },
  { jamo: 'ㄹ', roman: 'r', locus: 'r', spec: () => ({ ...preset('r'), id: 'ㄹ' }) },
  { jamo: 'ㅁ', roman: 'm', locus: 'm', spec: () => ({ ...preset('m'), id: 'ㅁ' }) },
  { jamo: 'ㅂ', roman: 'b', locus: 'p', spec: () => stop('p', 'ㅂ', 'lenis') },
  { jamo: 'ㅃ', roman: 'bb', locus: 'p', spec: () => stop('p', 'ㅃ', 'tense') },
  { jamo: 'ㅅ', roman: 's', locus: 's', spec: i => fricative(i ? 'sh' : 's', 'ㅅ', false) },
  { jamo: 'ㅆ', roman: 'ss', locus: 's', spec: i => fricative(i ? 'sh' : 's', 'ㅆ', true) },
  { jamo: 'ㅇ', roman: '', locus: null, spec: () => null },
  { jamo: 'ㅈ', roman: 'j', locus: 'ch', spec: () => affricate('ㅈ', 'lenis') },
  { jamo: 'ㅉ', roman: 'jj', locus: 'ch', spec: () => affricate('ㅉ', 'tense') },
  { jamo: 'ㅊ', roman: 'ch', locus: 'ch', spec: () => affricate('ㅊ', 'aspirated') },
  { jamo: 'ㅋ', roman: 'k', locus: 'k', spec: () => stop('k', 'ㅋ', 'aspirated') },
  { jamo: 'ㅌ', roman: 't', locus: 't', spec: () => stop('t', 'ㅌ', 'aspirated') },
  { jamo: 'ㅍ', roman: 'p', locus: 'p', spec: () => stop('p', 'ㅍ', 'aspirated') },
  { jamo: 'ㅎ', roman: 'h', locus: 'h', spec: () => ({ ...preset('h'), id: 'ㅎ' }) },
];

/** Batchim as KO CV spells them; stops are unreleased closures, sonorants sustained murmurs. */
export const KOREAN_CODA_LIST: Array<{ jamo: string; roman: string; locus: string; sustained: boolean }> = [
  { jamo: 'ㄱ', roman: 'k', locus: 'k', sustained: false },
  { jamo: 'ㄴ', roman: 'n', locus: 'n', sustained: true },
  { jamo: 'ㄷ', roman: 't', locus: 't', sustained: false },
  { jamo: 'ㄹ', roman: 'l', locus: 'r', sustained: true },
  { jamo: 'ㅁ', roman: 'm', locus: 'm', sustained: true },
  { jamo: 'ㅂ', roman: 'p', locus: 'p', sustained: false },
  { jamo: 'ㅇ', roman: 'ng', locus: 'k', sustained: true },
];

const BATCHIM_TAILS: KoreanVowel[] = ['a', 'eo', 'o', 'u', 'eu', 'i', 'e'];
/** Batchim recordings: the vowel for this long, then the coda. */
export const BATCHIM_VOWEL_MS = 300;
/** Sustained codas (ㄴ ㅁ ㅇ ㄹ) are held this long, so a long note can stretch them. */
export const BATCHIM_SUSTAIN_MS = 350;

const hangul = (onset: number, vowel: number, coda = 0) => String.fromCharCode(0xac00 + (onset * 21 + vowel) * 28 + coda);
const ONSET_INDEX = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const VOWEL_INDEX = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
const CODA_INDEX = ' ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ';

function cvEntry(o: Onset, v: VowelSpelling): TandokuEntry {
  const beforeI = v.tail === 'i' && v.glide !== 'w' && v.glide !== 'eu' || v.glide === 'y';
  const roman = `${o.roman}${v.roman}`;
  const spec = o.spec(beforeI);
  return {
    alias: roman,
    roman,
    consonant: spec ? (o.jamo === 'ㅅ' || o.jamo === 'ㅆ') && beforeI ? 'sh' : o.locus : null,
    vowel: NEAREST_JA[v.tail],
    row: `ko-${o.jamo}`,
    label: hangul(ONSET_INDEX.indexOf(o.jamo), VOWEL_INDEX.indexOf(v.jamo)),
    column: v.roman,
    consonantSpec: spec ?? undefined,
    vc: o.roman || undefined,
    vowelHead: v.glide === 'y' || v.glide === 'w' ? v.glide : undefined,
    formants: KOREAN_VOWEL_FORMANTS[v.tail],
    glide: v.glide ? GLIDE_FORMANTS[v.glide] : undefined,
    korean: v.tail,
  };
}

function batchimEntry(tail: KoreanVowel, c: (typeof KOREAN_CODA_LIST)[number]): TandokuEntry {
  const base = KOREAN_CODAS[c.jamo];
  const spec: ConsonantSpec = c.sustained
    ? { ...base, segments: base.segments.map(s => ({ ...s, durationMs: BATCHIM_SUSTAIN_MS })) }
    : base;
  return {
    alias: `${tail} ${c.roman}`,
    roman: `${tail}_${c.roman}`,
    consonant: null,
    vowel: NEAREST_JA[tail],
    row: `ko-batchim-${tail}`,
    label: hangul(ONSET_INDEX.indexOf('ㅇ'), VOWEL_INDEX.indexOf(KOREAN_VOWELS.find(v => v.roman === tail)!.jamo), CODA_INDEX.indexOf(c.jamo)),
    column: c.roman,
    formants: KOREAN_VOWEL_FORMANTS[tail],
    korean: tail,
    coda: { id: c.locus, spec, sustained: c.sustained },
  };
}

/** 19 onsets x 17 vowels (323 CV) + 7 vowels x 7 batchim (49). */
export const KOREAN_TANDOKU: TandokuEntry[] = [
  ...KOREAN_ONSET_LIST.flatMap(o => KOREAN_VOWELS.map(v => cvEntry(o, v))),
  ...BATCHIM_TAILS.flatMap(t => KOREAN_CODA_LIST.map(c => batchimEntry(t, c))),
];
