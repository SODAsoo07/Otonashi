import { findConsonantPreset } from '../consonant/presets.js';
import type { ConsonantSpec, FricationSegment, ResonatorGains, VowelFormants } from '../consonant/types.js';
import type { JapaneseVowel } from '../consonant/vowels.js';
import type { TandokuEntry } from './japanese.js';

/**
 * English ARPAbet phoneme inventory (CMUdict / OpenUtau ArpasingPhonemizer standard).
 * Independent of Japanese and Korean vowel/consonant systems: defines all 16 ARPAbet vowels
 * (11 monophthongs + 5 diphthongs with off-glide formants) and 26 consonants (onset and coda
 * realizations with articulation places for CV/VC/CC coarticulation).
 */

export type EnglishVowel =
  | 'aa' | 'ae' | 'ah' | 'ao' | 'aw' | 'ax' | 'ay' | 'eh'
  | 'er' | 'ey' | 'ih' | 'iy' | 'ow' | 'oy' | 'uh' | 'uw';

export type EnglishConsonant =
  | 'p' | 't' | 'k' | 'b' | 'd' | 'g'
  | 'ch' | 'jh'
  | 'f' | 'th' | 's' | 'sh' | 'hh'
  | 'v' | 'dh' | 'z' | 'zh'
  | 'm' | 'n' | 'ng'
  | 'l' | 'r' | 'w' | 'y'
  | 'dx' | 'q';

export interface EnglishVowelDef {
  id: EnglishVowel;
  ipa: string;
  example: string;
  formants: VowelFormants;
  /** Ending formant target for diphthongs (aw, ay, ey, ow, oy). */
  offGlide?: VowelFormants;
  /** Nearest Japanese vowel for locus lookup fallback. */
  nearestJa: JapaneseVowel;
}

const UPPER = { f4: 3500, f5: 4500, b1: 80, b2: 100, b3: 150, b4: 250, b5: 300 };

const vf = (f1: number, f2: number, f3: number): VowelFormants => ({ f1, f2, f3, ...UPPER });

export const ENGLISH_VOWEL_LIST: readonly EnglishVowelDef[] = [
  { id: 'aa', ipa: 'ɑ', example: 'father', formants: vf(760, 1150, 2650), nearestJa: 'a' },
  { id: 'ae', ipa: 'æ', example: 'cat', formants: vf(700, 1780, 2550), nearestJa: 'a' },
  { id: 'ah', ipa: 'ʌ', example: 'cut', formants: vf(640, 1280, 2550), nearestJa: 'a' },
  { id: 'ao', ipa: 'ɔ', example: 'caught', formants: vf(540, 880, 2500), nearestJa: 'o' },
  { id: 'ax', ipa: 'ə', example: 'about', formants: vf(520, 1450, 2550), nearestJa: 'a' },
  { id: 'eh', ipa: 'ɛ', example: 'bed', formants: vf(580, 1920, 2650), nearestJa: 'e' },
  { id: 'er', ipa: 'ɝ', example: 'bird', formants: vf(490, 1350, 1680), nearestJa: 'u' },
  { id: 'ih', ipa: 'ɪ', example: 'bit', formants: vf(400, 2080, 2750), nearestJa: 'i' },
  { id: 'iy', ipa: 'i', example: 'beat', formants: vf(290, 2380, 3050), nearestJa: 'i' },
  { id: 'uh', ipa: 'ʊ', example: 'book', formants: vf(430, 1080, 2450), nearestJa: 'u' },
  { id: 'uw', ipa: 'u', example: 'boot', formants: vf(320, 880, 2350), nearestJa: 'u' },
  // Diphthongs
  { id: 'aw', ipa: 'aʊ', example: 'cow', formants: vf(760, 1150, 2650), offGlide: vf(430, 1080, 2450), nearestJa: 'a' },
  { id: 'ay', ipa: 'aɪ', example: 'my', formants: vf(760, 1220, 2650), offGlide: vf(400, 2080, 2750), nearestJa: 'a' },
  { id: 'ey', ipa: 'eɪ', example: 'say', formants: vf(500, 2050, 2700), offGlide: vf(300, 2350, 3000), nearestJa: 'e' },
  { id: 'ow', ipa: 'oʊ', example: 'go', formants: vf(480, 860, 2480), offGlide: vf(330, 850, 2350), nearestJa: 'o' },
  { id: 'oy', ipa: 'ɔɪ', example: 'boy', formants: vf(520, 880, 2500), offGlide: vf(400, 2080, 2750), nearestJa: 'o' },
];

export const ENGLISH_VOWELS: Record<EnglishVowel, EnglishVowelDef> = Object.fromEntries(
  ENGLISH_VOWEL_LIST.map(v => [v.id, v]),
) as Record<EnglishVowel, EnglishVowelDef>;

export const ENGLISH_VOWEL_FORMANTS: Record<EnglishVowel, VowelFormants> = Object.fromEntries(
  ENGLISH_VOWEL_LIST.map(v => [v.id, v.formants]),
) as Record<EnglishVowel, VowelFormants>;

const preset = (id: string): ConsonantSpec => {
  const p = findConsonantPreset(id);
  if (!p) throw new Error(`missing base consonant preset "${id}"`);
  return p;
};

const SH_GAINS: ResonatorGains = { a2: null, a3: -4, a4: 0, a5: -6, a6: -16, ab: null };
const F_GAINS: ResonatorGains = { a2: null, a3: -12, a4: -8, a5: -4, a6: -4, ab: 0 };
const TH_GAINS: ResonatorGains = { a2: null, a3: -10, a4: -6, a5: -4, a6: -6, ab: 0 };

const frication = (overrides: Partial<FricationSegment>): FricationSegment => ({
  kind: 'frication',
  durationMs: 110,
  levelDb: -12,
  riseMs: 18,
  fallMs: 15,
  gains: F_GAINS,
  r5Hz: 4500,
  r6Hz: 6500,
  highpassHz: 1800,
  lowpassHz: 9500,
  voicingDepth: 0,
  voiceBarDb: null,
  ...overrides,
});

const aspiratedStop = (baseId: 'p' | 't' | 'k', aspirationMs: number, aspirationDb: number): ConsonantSpec => {
  const base = preset(baseId);
  return {
    ...base,
    id: baseId,
    segments: base.segments.map(s =>
      s.kind === 'aspiration' ? { ...s, durationMs: aspirationMs, levelDb: aspirationDb } : s,
    ),
  };
};

const codaStop = (baseId: 'p' | 't' | 'k' | 'b' | 'd' | 'g'): ConsonantSpec => {
  const base = preset(baseId);
  const voiced = baseId === 'b' || baseId === 'd' || baseId === 'g';
  const burst = base.segments.find(s => s.kind === 'burst');
  return {
    id: baseId,
    family: voiced ? 'voiced-stop' : 'voiceless-stop',
    segments: [
      { kind: 'closure', durationMs: voiced ? 35 : 45, levelDb: voiced ? -20 : 0, voiceBar: voiced },
      ...(burst ? [{ ...burst, levelDb: burst.levelDb - 4 }] : []),
      ...(voiced
        ? [{ kind: 'voicing' as const, durationMs: 16, levelDb: -12, formants: 'vowel' as const, toVowel: false, nasal: false, dip: false }]
        : [{ kind: 'aspiration' as const, durationMs: 24, levelDb: -17, riseMs: 2, fallMs: 8 }]),
    ],
  };
};

export interface EnglishConsonantDef {
  id: EnglishConsonant;
  /** Transition table ID used by `consonantLocus`. */
  locusId: string;
  /** Can appear as syllable onset (C V). */
  onset: boolean;
  /** Can appear as syllable coda (V C, C -). */
  coda: boolean;
  /** Acoustic spec for onset / prevocalic position. */
  onsetSpec: ConsonantSpec;
  /** Acoustic spec for coda / final / preconsonantal position. */
  codaSpec: ConsonantSpec;
  /** Whether the consonant is sustained (fricatives, nasals, liquids) vs transient (stops, flap). */
  sustained: boolean;
}

const makeConsonant = (
  id: EnglishConsonant,
  locusId: string,
  onset: boolean,
  coda: boolean,
  sustained: boolean,
  onsetSpec: ConsonantSpec,
  codaSpec?: ConsonantSpec,
): EnglishConsonantDef => ({
  id,
  locusId,
  onset,
  coda,
  sustained,
  onsetSpec: { ...onsetSpec, id },
  codaSpec: { ...(codaSpec ?? onsetSpec), id },
});

const fSpec: ConsonantSpec = {
  id: 'f',
  family: 'voiceless-fricative',
  segments: [frication({ durationMs: 110, levelDb: -14, gains: F_GAINS, highpassHz: 1600, lowpassHz: 9500 })],
};
const vSpec: ConsonantSpec = {
  id: 'v',
  family: 'voiced-fricative',
  segments: [frication({ durationMs: 85, levelDb: -15, gains: F_GAINS, highpassHz: 1400, lowpassHz: 8500, voicingDepth: 0.75, voiceBarDb: -13 })],
};
const thSpec: ConsonantSpec = {
  id: 'th',
  family: 'voiceless-fricative',
  segments: [frication({ durationMs: 105, levelDb: -16, gains: TH_GAINS, highpassHz: 2200, lowpassHz: 10000 })],
};
const dhSpec: ConsonantSpec = {
  id: 'dh',
  family: 'voiced-fricative',
  segments: [frication({ durationMs: 80, levelDb: -16, gains: TH_GAINS, highpassHz: 1800, lowpassHz: 9000, voicingDepth: 0.75, voiceBarDb: -13 })],
};
const zhSpec: ConsonantSpec = {
  id: 'zh',
  family: 'voiced-fricative',
  segments: [frication({ durationMs: 90, levelDb: -11, gains: SH_GAINS, highpassHz: 2000, lowpassHz: 9000, voicingDepth: 0.75, voiceBarDb: -15 })],
};
const jhSpec: ConsonantSpec = {
  id: 'jh',
  family: 'affricate',
  segments: [
    { kind: 'closure', durationMs: 30, levelDb: -20, voiceBar: true },
    { kind: 'burst', durationMs: 6, levelDb: -11, shape: 'compact', peakHz: 2800, lowpassHz: 0 },
    frication({ durationMs: 65, levelDb: -11, riseMs: 5, gains: SH_GAINS, highpassHz: 2200, voicingDepth: 0.7, voiceBarDb: -16 }),
  ],
};
const ngSpec: ConsonantSpec = {
  id: 'ng',
  family: 'sonorant',
  segments: [{ kind: 'voicing', durationMs: 80, levelDb: -6, formants: [250, 1200, 2400], toVowel: false, nasal: true, dip: false }],
};
const lOnsetSpec: ConsonantSpec = {
  id: 'l',
  family: 'sonorant',
  segments: [{ kind: 'voicing', durationMs: 65, levelDb: -5, formants: [350, 1150, 2750], toVowel: true, nasal: false, dip: false }],
};
const lCodaSpec: ConsonantSpec = {
  id: 'l',
  family: 'sonorant',
  segments: [{ kind: 'voicing', durationMs: 95, levelDb: -6, formants: [410, 920, 2650], toVowel: false, nasal: false, dip: false }],
};
const rOnsetSpec: ConsonantSpec = {
  id: 'r',
  family: 'sonorant',
  segments: [{ kind: 'voicing', durationMs: 70, levelDb: -5, formants: [380, 1300, 1650], toVowel: true, nasal: false, dip: false }],
};
const rCodaSpec: ConsonantSpec = {
  id: 'r',
  family: 'sonorant',
  segments: [{ kind: 'voicing', durationMs: 95, levelDb: -6, formants: [440, 1320, 1680], toVowel: false, nasal: false, dip: false }],
};
const dxSpec: ConsonantSpec = {
  id: 'dx',
  family: 'sonorant',
  segments: [{ kind: 'voicing', durationMs: 35, levelDb: -8, formants: [350, 1500, 2000], toVowel: true, nasal: false, dip: true }],
};
const qSpec: ConsonantSpec = {
  id: 'q',
  family: 'voiceless-stop',
  segments: [
    { kind: 'closure', durationMs: 45, levelDb: 0, voiceBar: false },
    { kind: 'aspiration', durationMs: 12, levelDb: -24, riseMs: 2, fallMs: 5 },
  ],
};

export const ENGLISH_CONSONANT_LIST: readonly EnglishConsonantDef[] = [
  makeConsonant('p', 'p', true, true, false, aspiratedStop('p', 45, -14), codaStop('p')),
  makeConsonant('t', 't', true, true, false, aspiratedStop('t', 50, -13), codaStop('t')),
  makeConsonant('k', 'k', true, true, false, aspiratedStop('k', 55, -12), codaStop('k')),
  makeConsonant('b', 'b', true, true, false, preset('b'), codaStop('b')),
  makeConsonant('d', 'd', true, true, false, preset('d'), codaStop('d')),
  makeConsonant('g', 'g', true, true, false, preset('g'), codaStop('g')),
  makeConsonant('ch', 'ch', true, true, false, preset('ch')),
  makeConsonant('jh', 'jh', true, true, false, jhSpec),
  makeConsonant('f', 'f', true, true, true, fSpec),
  makeConsonant('v', 'v', true, true, true, vSpec),
  makeConsonant('th', 'th', true, true, true, thSpec),
  makeConsonant('dh', 'dh', true, true, true, dhSpec),
  makeConsonant('s', 's', true, true, true, preset('s')),
  makeConsonant('z', 'z', true, true, true, preset('z')),
  makeConsonant('sh', 'sh', true, true, true, preset('sh')),
  makeConsonant('zh', 'zh', true, true, true, zhSpec),
  makeConsonant('hh', 'hh', true, false, true, { ...preset('h'), id: 'hh' }),
  makeConsonant('m', 'm', true, true, true, preset('m')),
  makeConsonant('n', 'n', true, true, true, preset('n')),
  makeConsonant('ng', 'ng', false, true, true, ngSpec),
  makeConsonant('l', 'l', true, true, true, lOnsetSpec, lCodaSpec),
  makeConsonant('r', 'r_en', true, true, true, rOnsetSpec, rCodaSpec),
  makeConsonant('w', 'w', true, false, true, preset('w')),
  makeConsonant('y', 'y', true, false, true, preset('y')),
  makeConsonant('dx', 'dx', true, true, false, dxSpec),
  makeConsonant('q', 'q', true, true, false, qSpec),
];

export const ENGLISH_CONSONANTS: Record<EnglishConsonant, EnglishConsonantDef> = Object.fromEntries(
  ENGLISH_CONSONANT_LIST.map(c => [c.id, c]),
) as Record<EnglishConsonant, EnglishConsonantDef>;

export const ENGLISH_ONSET_CONSONANTS: readonly EnglishConsonantDef[] = ENGLISH_CONSONANT_LIST.filter(c => c.onset);
export const ENGLISH_CODA_CONSONANTS: readonly EnglishConsonantDef[] = ENGLISH_CONSONANT_LIST.filter(c => c.coda);

/**
 * Mandatory English CC consonant clusters for ARPAsing:
 * onset clusters, coda clusters, and high-frequency cross-syllable consonant transitions.
 */
export const ENGLISH_CC_CLUSTERS: ReadonlyArray<readonly [EnglishConsonant, EnglishConsonant]> = (() => {
  const raw: Array<[EnglishConsonant, EnglishConsonant]> = [
    // Onset stop/fricative + liquid/glide clusters
    ['p', 'l'], ['p', 'r'], ['p', 'y'],
    ['b', 'l'], ['b', 'r'], ['b', 'y'],
    ['t', 'r'], ['t', 'w'], ['t', 'y'],
    ['d', 'r'], ['d', 'w'], ['d', 'y'],
    ['k', 'l'], ['k', 'r'], ['k', 'w'], ['k', 'y'],
    ['g', 'l'], ['g', 'r'], ['g', 'w'], ['g', 'y'],
    ['f', 'l'], ['f', 'r'], ['f', 'y'],
    ['v', 'y'], ['th', 'r'], ['th', 'w'],
    ['sh', 'r'], ['hh', 'y'], ['hh', 'w'],
    ['m', 'y'], ['n', 'y'], ['s', 'y'],
    // s- onset clusters (including components of 3-consonant clusters str/spl/spr/skr/skw)
    ['s', 'p'], ['s', 't'], ['s', 'k'], ['s', 'm'], ['s', 'n'], ['s', 'l'], ['s', 'w'], ['s', 'f'],
    // Nasal + obstruent / liquid / nasal clusters
    ['n', 't'], ['n', 'd'], ['n', 's'], ['n', 'z'], ['n', 'ch'], ['n', 'jh'], ['n', 'th'], ['n', 'dh'], ['n', 'k'], ['n', 'g'], ['n', 'f'], ['n', 'v'], ['n', 'sh'], ['n', 'm'], ['n', 'l'], ['n', 'r'], ['n', 'w'], ['n', 'y'], ['n', 'hh'],
    ['m', 'p'], ['m', 'b'], ['m', 'f'], ['m', 'v'], ['m', 's'], ['m', 'z'], ['m', 't'], ['m', 'd'], ['m', 'n'], ['m', 'l'], ['m', 'r'], ['m', 'th'], ['m', 'hh'],
    ['ng', 'k'], ['ng', 'g'], ['ng', 'z'], ['ng', 's'], ['ng', 't'], ['ng', 'd'], ['ng', 'th'], ['ng', 'l'], ['ng', 'r'], ['ng', 'w'], ['ng', 'hh'],
    // Liquid l + consonant clusters
    ['l', 'p'], ['l', 'b'], ['l', 't'], ['l', 'd'], ['l', 'k'], ['l', 'g'], ['l', 'f'], ['l', 'v'], ['l', 'th'], ['l', 'dh'], ['l', 's'], ['l', 'z'], ['l', 'sh'], ['l', 'ch'], ['l', 'jh'], ['l', 'm'], ['l', 'n'], ['l', 'w'], ['l', 'y'], ['l', 'hh'],
    // Liquid r + consonant clusters
    ['r', 'p'], ['r', 'b'], ['r', 't'], ['r', 'd'], ['r', 'k'], ['r', 'g'], ['r', 'f'], ['r', 'v'], ['r', 'th'], ['r', 'dh'], ['r', 's'], ['r', 'z'], ['r', 'sh'], ['r', 'ch'], ['r', 'jh'], ['r', 'm'], ['r', 'n'], ['r', 'l'], ['r', 'w'], ['r', 'y'], ['r', 'hh'],
    // Obstruent + obstruent coda & word-boundary clusters
    ['p', 't'], ['p', 's'], ['p', 'th'],
    ['t', 's'], ['t', 'th'], ['t', 'k'], ['t', 'n'], ['t', 'l'],
    ['k', 't'], ['k', 's'], ['k', 'th'], ['k', 'n'],
    ['b', 'd'], ['b', 'z'],
    ['d', 'z'], ['d', 'th'], ['d', 'n'], ['d', 'l'],
    ['g', 'd'], ['g', 'z'],
    ['f', 't'], ['f', 's'], ['f', 'th'],
    ['v', 'd'], ['v', 'z'],
    ['th', 's'], ['th', 't'],
    ['dh', 'z'], ['dh', 'd'],
    ['z', 'd'], ['z', 'm'], ['z', 'n'],
    ['sh', 't'], ['zh', 'd'],
    ['ch', 't'], ['jh', 'd'],
  ];
  const seen = new Set<string>();
  const out: Array<readonly [EnglishConsonant, EnglishConsonant]> = [];
  for (const pair of raw) {
    const key = `${pair[0]} ${pair[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pair);
  }
  return out;
})();

/** Representative vowels shown in the English Quick Listen CV rows (all 16 appear in the V row). */
export const ENGLISH_PREVIEW_VOWELS: readonly EnglishVowel[] = ['aa', 'ae', 'eh', 'iy', 'uw', 'er', 'ay', 'ow'];

/**
 * Preview entries for Easy Mode's Quick Listen grid when English is selected:
 * - All 16 bare English vowels (row 'en-V') so every vowel and its individual WAV source can be auditioned.
 * - Representative CV syllables for every English onset consonant so consonants can be auditioned/tweaked.
 */
export const ENGLISH_PREVIEW_ENTRIES: TandokuEntry[] = [
  ...ENGLISH_VOWEL_LIST.map(v => ({
    alias: v.id,
    roman: `en_${v.id}`,
    consonant: null,
    vowel: v.nearestJa,
    vowelKey: v.id,
    row: 'en-V',
    label: v.id,
    column: v.id,
    formants: v.formants,
    offGlide: v.offGlide,
  })),
  ...ENGLISH_ONSET_CONSONANTS.filter(c => c.id !== 'dx' && c.id !== 'q').flatMap(c =>
    ENGLISH_PREVIEW_VOWELS.map(vId => {
      const v = ENGLISH_VOWELS[vId];
      return {
        alias: `${c.id} ${v.id}`,
        roman: `en_${c.id}_${v.id}`,
        consonant: c.locusId,
        vowel: v.nearestJa,
        vowelKey: v.id,
        row: `en-${c.id}`,
        label: `${c.id} ${v.id}`,
        column: v.id,
        consonantSpec: c.onsetSpec,
        formants: v.formants,
        offGlide: v.offGlide,
      };
    }),
  ),
];

/** Looks up English vowel synthesis fields by ARPAbet id. */
export function englishVowelFields(id: string): {
  vowel: JapaneseVowel;
  vowelKey: EnglishVowel;
  formants: VowelFormants;
  offGlide?: VowelFormants;
} | null {
  const def = ENGLISH_VOWELS[id as EnglishVowel];
  if (!def) return null;
  return {
    vowel: def.nearestJa,
    vowelKey: def.id,
    formants: def.formants,
    offGlide: def.offGlide,
  };
}
