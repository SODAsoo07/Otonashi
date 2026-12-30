import type { VowelFormants } from '../consonant/types.js';
import { JAPANESE_VOWEL_FORMANTS, type JapaneseVowel } from '../consonant/vowels.js';
import { ENGLISH_PREVIEW_ENTRIES, ENGLISH_VOWELS, type EnglishVowel } from './english.js';
import { JAPANESE_TANDOKU } from './japanese.js';
import { KOREAN_TANDOKU, KOREAN_VOWEL_FORMANTS, type KoreanVowel } from './korean.js';
import { getLanguageAdapter, type EasyFormatId, type VoicebankLanguageId } from './languageAdapter.js';
import {
  buildGlideOnsetMorph,
  deriveConsonantPcm,
  estimateVocalTractScale,
  warpVowelFormantsPcm,
  type ConsonantTransformKind,
} from './phonemeTransform.js';
import type { ExtractedAudioSegment, ExtractedBakedCv, ExtractedVoicebank } from './voicebankExtractor.js';

/**
 * Cross-language & partial-bank phoneme mapper: projects vowels and consonants extracted from
 * an existing UTAU voicebank (sourceLanguage) onto any target language (ja / ko / en).
 * Missing vowels are derived from the closest original vowel via formant warping (preserving
 * original inanimate harmonic texture even at low clarity), and missing consonants are derived
 * from the closest original consonant (or vowel onset for w/y) via lightweight spectral shaping.
 */

export interface MappedPhoneme {
  targetKey: string;
  sourceKey: string;
  /** True when source and target share the same phonetic vowel/consonant. */
  direct: boolean;
  /** True when the segment was acoustically transformed from a neighboring source phoneme. */
  derived?: boolean;
  segment: ExtractedAudioSegment;
}

export interface VoicebankExpansionPlan {
  sourceLanguage: VoicebankLanguageId;
  targetLanguage: VoicebankLanguageId;
  targetFormat: EasyFormatId;
  /** Default vowel segment (usually 'a'/'aa', else first available extracted vowel). */
  defaultVowel: ExtractedAudioSegment | null;
  mappedVowels: Record<string, MappedPhoneme>;
  mappedConsonants: Record<string, MappedPhoneme>;
  /** Target consonants with no source match (synthesized cleanly from material + Klatt presets). */
  synthesizedConsonants: string[];
  /** Whether "Preserve Original CV mode" (Bake) is available for this source -> target pair (same-language or cross-language overlap). */
  canPreserveOriginalCv: boolean;
  /** True when overlapping CVs are projected across languages (e.g. ja か -> en k aa / ko 가). */
  isCrossLanguageCvPreserve?: boolean;
  bakedCv: Record<string, ExtractedBakedCv>;
  suggestedTargetHz: number | null;
}

/** Ordered source-key preference list for each target vowel, by (sourceLang -> targetLang). */
const VOWEL_MAP: Record<VoicebankLanguageId, Record<VoicebankLanguageId, Record<string, readonly string[]>>> = {
  ja: {
    ja: { a: ['a', 'o', 'e'], i: ['i', 'e'], u: ['u', 'o'], e: ['e', 'i', 'a'], o: ['o', 'u', 'a'] },
    ko: { a: ['a', 'o'], eo: ['o', 'a'], o: ['o', 'u'], u: ['u', 'o'], eu: ['u', 'i'], i: ['i', 'e'], e: ['e', 'i', 'a'] },
    en: {
      aa: ['a', 'o'], ae: ['e', 'a'], ah: ['a', 'o'], ao: ['o', 'a'], aw: ['a', 'o'],
      ax: ['a', 'u', 'o'], ay: ['a', 'i'], eh: ['e', 'a'], er: ['u', 'o', 'a'], ey: ['e', 'i'],
      ih: ['i', 'e'], iy: ['i', 'e'], ow: ['o', 'u'], oy: ['o', 'i'], uh: ['u', 'o'], uw: ['u', 'o'],
    },
  },
  ko: {
    ja: { a: ['a', 'eo'], i: ['i', 'e'], u: ['u', 'eu'], e: ['e', 'i'], o: ['o', 'eo'] },
    ko: { a: ['a', 'eo'], eo: ['eo', 'o', 'a'], o: ['o', 'u', 'eo'], u: ['u', 'o', 'eu'], eu: ['eu', 'u', 'i'], i: ['i', 'e'], e: ['e', 'i', 'a'] },
    en: {
      aa: ['a', 'eo'], ae: ['e', 'a'], ah: ['eo', 'a'], ao: ['o', 'eo'], aw: ['a', 'o'],
      ax: ['eo', 'eu', 'a'], ay: ['a', 'i'], eh: ['e', 'a'], er: ['eu', 'eo', 'u'], ey: ['e', 'i'],
      ih: ['i', 'e'], iy: ['i', 'e'], ow: ['o', 'u'], oy: ['o', 'i'], uh: ['u', 'eu', 'o'], uw: ['u', 'eu'],
    },
  },
  en: {
    ja: {
      a: ['aa', 'ah', 'ae'], i: ['iy', 'ih'], u: ['uw', 'uh', 'er'], e: ['eh', 'ey', 'ae'], o: ['ao', 'ow', 'aa'],
    },
    ko: {
      a: ['aa', 'ah', 'ae'], eo: ['ah', 'ao', 'ax'], o: ['ao', 'ow'], u: ['uw', 'uh'],
      eu: ['uh', 'er', 'ax', 'uw'], i: ['iy', 'ih'], e: ['eh', 'ey', 'ae'],
    },
    en: {
      aa: ['aa', 'ah', 'ao'], ae: ['ae', 'eh', 'aa'], ah: ['ah', 'aa', 'ax'], ao: ['ao', 'ow', 'aa'],
      aw: ['aw', 'aa', 'ao'], ax: ['ax', 'ah', 'uh'], ay: ['ay', 'aa', 'ih'], eh: ['eh', 'ae', 'ih'],
      er: ['er', 'uh', 'ax'], ey: ['ey', 'eh', 'iy'], ih: ['ih', 'iy', 'eh'], iy: ['iy', 'ih', 'eh'],
      ow: ['ow', 'ao', 'uw'], oy: ['oy', 'ao', 'iy'], uh: ['uh', 'uw', 'ao'], uw: ['uw', 'uh', 'ao'],
    },
  },
};

const DIRECT_VOWELS: Record<VoicebankLanguageId, Record<VoicebankLanguageId, ReadonlySet<string>>> = {
  ja: { ja: new Set(['a', 'i', 'u', 'e', 'o']), ko: new Set(['a', 'o', 'u', 'i', 'e']), en: new Set(['aa', 'iy', 'uw', 'eh', 'ao']) },
  ko: { ja: new Set(['a', 'i', 'u', 'e', 'o']), ko: new Set(['a', 'eo', 'o', 'u', 'eu', 'i', 'e']), en: new Set(['aa', 'ah', 'ao', 'uw', 'iy', 'eh']) },
  en: { ja: new Set(['a', 'i', 'u', 'e', 'o']), ko: new Set(['a', 'eo', 'o', 'u', 'i', 'e']), en: new Set(['aa', 'ae', 'ah', 'ao', 'aw', 'ax', 'ay', 'eh', 'er', 'ey', 'ih', 'iy', 'ow', 'oy', 'uh', 'uw']) },
};

/** English diphthongs keep their clean starting vowel because `renderVowel` morphs directly into the off-glide WAV. */
const ENGLISH_DIPHTHONG_KEYS = new Set(['ay', 'aw', 'oy', 'ey', 'ow']);

function formantsForVowel(lang: VoicebankLanguageId, key: string): VowelFormants | null {
  if (lang === 'ja') return JAPANESE_VOWEL_FORMANTS[key as JapaneseVowel] ?? null;
  if (lang === 'ko') return KOREAN_VOWEL_FORMANTS[key as KoreanVowel] ?? null;
  return ENGLISH_VOWELS[key as EnglishVowel]?.formants ?? null;
}

interface ConsonantCandidate {
  /** Source consonant key, or `vowel:<key>` to borrow a glide onset from an extracted vowel (e.g. w <- u, y <- i). */
  src: string;
  /** Optional acoustic transform when deriving a non-identical target consonant. */
  transform?: ConsonantTransformKind;
  /** True when the candidate is phonetically the same consonant (no derivation needed). */
  direct?: boolean;
}

const direct = (src: string): ConsonantCandidate => ({ src, direct: true });
const derived = (src: string, transform: ConsonantTransformKind): ConsonantCandidate => ({ src, transform, direct: false });

/** Ordered candidate list (direct match first, then acoustically derived nearest consonant) for every language pair. */
const CONSONANT_MAP: Record<VoicebankLanguageId, Record<VoicebankLanguageId, Record<string, readonly ConsonantCandidate[]>>> = {
  ja: {
    ja: {
      k: [direct('k'), derived('g', 'tense')],
      s: [direct('s'), derived('sh', 'affricate-ts')],
      sh: [direct('sh'), derived('s', 'palatal-fricative')],
      t: [direct('t'), derived('d', 'tense')],
      ch: [direct('ch'), derived('sh', 'tense')],
      ts: [direct('ts'), derived('s', 'affricate-ts'), derived('t', 'affricate-ts')],
      n: [direct('n'), derived('m', 'velar-nasal')],
      h: [direct('h'), derived('ɸ', 'aspirated'), derived('ç', 'aspirated')],
      ç: [direct('ç'), derived('h', 'palatal-fricative'), derived('sh', 'palatal-fricative')],
      ɸ: [direct('ɸ'), derived('h', 'labiodental-unvoiced'), derived('p', 'labiodental-unvoiced')],
      m: [direct('m'), derived('n', 'velar-nasal')],
      y: [direct('y'), derived('vowel:i', 'glide-onset')],
      r: [direct('r'), derived('d', 'lenis')],
      w: [direct('w'), derived('vowel:u', 'glide-onset')],
      g: [direct('g'), derived('k', 'lenis')],
      z: [direct('z'), derived('j', 'sibilant-voiced'), derived('s', 'sibilant-voiced')],
      j: [direct('j'), derived('z', 'postalveolar-voiced'), derived('ch', 'lenis')],
      d: [direct('d'), derived('t', 'lenis')],
      b: [direct('b'), derived('p', 'lenis')],
      p: [direct('p'), derived('b', 'tense')],
      v: [direct('v'), derived('b', 'labiodental-voiced'), derived('ɸ', 'labiodental-voiced')],
    },
    ko: {
      'ㄱ': [direct('k'), direct('g')],
      'ㄲ': [derived('k', 'tense'), derived('g', 'tense')],
      'ㄴ': [direct('n'), derived('m', 'velar-nasal')],
      'ㄷ': [direct('t'), direct('d')],
      'ㄸ': [derived('t', 'tense'), derived('d', 'tense')],
      'ㄹ': [direct('r')],
      'ㅁ': [direct('m'), derived('n', 'velar-nasal')],
      'ㅂ': [direct('p'), direct('b')],
      'ㅃ': [derived('p', 'tense'), derived('b', 'tense')],
      'ㅅ': [direct('s'), direct('sh')],
      'ㅆ': [derived('s', 'tense'), derived('sh', 'tense')],
      'ㅈ': [direct('j'), derived('ch', 'lenis')],
      'ㅉ': [derived('ch', 'tense'), derived('j', 'tense')],
      'ㅊ': [derived('ch', 'aspirated'), derived('sh', 'aspirated')],
      'ㅋ': [derived('k', 'aspirated')],
      'ㅌ': [derived('t', 'aspirated')],
      'ㅍ': [derived('p', 'aspirated'), derived('ɸ', 'aspirated')],
      'ㅎ': [direct('h'), derived('ɸ', 'aspirated')],
    },
    en: {
      p: [direct('p')], t: [direct('t')], k: [direct('k')],
      b: [direct('b')], d: [direct('d')], g: [direct('g')],
      ch: [direct('ch')], jh: [direct('j')],
      f: [direct('ɸ'), derived('h', 'labiodental-unvoiced'), derived('p', 'labiodental-unvoiced')],
      v: [direct('v'), derived('b', 'labiodental-voiced'), derived('ɸ', 'labiodental-voiced'), derived('w', 'labiodental-voiced')],
      th: [derived('s', 'dental-fricative'), derived('ɸ', 'dental-fricative'), derived('h', 'dental-fricative')],
      dh: [derived('z', 'voiced-dental'), derived('d', 'voiced-dental'), derived('j', 'voiced-dental')],
      s: [direct('s')], z: [direct('z'), derived('s', 'sibilant-voiced')],
      sh: [direct('sh')],
      zh: [derived('j', 'postalveolar-voiced'), derived('z', 'postalveolar-voiced'), derived('sh', 'postalveolar-voiced')],
      hh: [direct('h')],
      m: [direct('m')], n: [direct('n')],
      ng: [derived('n', 'velar-nasal'), derived('m', 'velar-nasal')],
      l: [derived('r', 'lateral'), derived('n', 'lateral')],
      r: [derived('r', 'rhotic')],
      w: [direct('w'), derived('vowel:u', 'glide-onset')],
      y: [direct('y'), derived('vowel:i', 'glide-onset')],
      dx: [direct('r'), derived('d', 'lenis')],
    },
  },
  ko: {
    ja: {
      k: [direct('ㅋ'), direct('ㄱ')],
      s: [direct('ㅅ'), direct('ㅆ')],
      sh: [direct('ㅅ'), direct('ㅆ')],
      t: [direct('ㅌ'), direct('ㄷ')],
      ch: [direct('ㅊ'), direct('ㅈ')],
      ts: [derived('ㅅ', 'affricate-ts'), derived('ㅊ', 'affricate-ts'), derived('ㅌ', 'affricate-ts')],
      n: [direct('ㄴ')],
      h: [direct('ㅎ')],
      ç: [derived('ㅎ', 'palatal-fricative'), derived('ㅅ', 'palatal-fricative')],
      ɸ: [derived('ㅎ', 'labiodental-unvoiced'), derived('ㅍ', 'labiodental-unvoiced')],
      m: [direct('ㅁ')],
      y: [derived('vowel:i', 'glide-onset')],
      r: [direct('ㄹ')],
      w: [derived('vowel:u', 'glide-onset')],
      g: [direct('ㄱ')],
      z: [derived('ㅈ', 'sibilant-voiced'), derived('ㅅ', 'sibilant-voiced')],
      j: [direct('ㅈ'), derived('ㅊ', 'lenis')],
      d: [direct('ㄷ')],
      b: [direct('ㅂ')],
      p: [direct('ㅍ'), direct('ㅂ')],
      v: [derived('ㅂ', 'labiodental-voiced'), derived('ㅍ', 'labiodental-voiced')],
    },
    ko: {
      'ㄱ': [direct('ㄱ'), derived('ㅋ', 'lenis')],
      'ㄲ': [direct('ㄲ'), derived('ㄱ', 'tense')],
      'ㄴ': [direct('ㄴ')],
      'ㄷ': [direct('ㄷ'), derived('ㅌ', 'lenis')],
      'ㄸ': [direct('ㄸ'), derived('ㄷ', 'tense')],
      'ㄹ': [direct('ㄹ')],
      'ㅁ': [direct('ㅁ')],
      'ㅂ': [direct('ㅂ'), derived('ㅍ', 'lenis')],
      'ㅃ': [direct('ㅃ'), derived('ㅂ', 'tense')],
      'ㅅ': [direct('ㅅ'), derived('ㅆ', 'lenis')],
      'ㅆ': [direct('ㅆ'), derived('ㅅ', 'tense')],
      'ㅈ': [direct('ㅈ'), derived('ㅊ', 'lenis')],
      'ㅉ': [direct('ㅉ'), derived('ㅈ', 'tense')],
      'ㅊ': [direct('ㅊ'), derived('ㅈ', 'aspirated')],
      'ㅋ': [direct('ㅋ'), derived('ㄱ', 'aspirated')],
      'ㅌ': [direct('ㅌ'), derived('ㄷ', 'aspirated')],
      'ㅍ': [direct('ㅍ'), derived('ㅂ', 'aspirated')],
      'ㅎ': [direct('ㅎ')],
    },
    en: {
      p: [direct('ㅍ'), direct('ㅂ')], t: [direct('ㅌ'), direct('ㄷ')], k: [direct('ㅋ'), direct('ㄱ')],
      b: [direct('ㅂ')], d: [direct('ㄷ')], g: [direct('ㄱ')],
      ch: [direct('ㅊ'), direct('ㅈ')], jh: [direct('ㅈ')],
      f: [derived('ㅎ', 'labiodental-unvoiced'), derived('ㅍ', 'labiodental-unvoiced')],
      v: [derived('ㅂ', 'labiodental-voiced'), derived('ㅍ', 'labiodental-voiced')],
      th: [derived('ㅅ', 'dental-fricative'), derived('ㅆ', 'dental-fricative'), derived('ㅎ', 'dental-fricative')],
      dh: [derived('ㄷ', 'voiced-dental'), derived('ㅈ', 'voiced-dental')],
      s: [direct('ㅅ'), direct('ㅆ')],
      z: [derived('ㅈ', 'sibilant-voiced'), derived('ㅅ', 'sibilant-voiced')],
      sh: [direct('ㅅ'), derived('ㅆ', 'palatal-fricative')],
      zh: [derived('ㅈ', 'postalveolar-voiced'), derived('ㅅ', 'postalveolar-voiced')],
      hh: [direct('ㅎ')],
      m: [direct('ㅁ')], n: [direct('ㄴ')],
      ng: [derived('ㄴ', 'velar-nasal'), derived('ㅁ', 'velar-nasal')],
      l: [derived('ㄹ', 'lateral'), derived('ㄴ', 'lateral')],
      r: [derived('ㄹ', 'rhotic')],
      w: [derived('vowel:u', 'glide-onset')],
      y: [derived('vowel:i', 'glide-onset')],
      dx: [direct('ㄹ'), derived('ㄷ', 'lenis')],
    },
  },
  en: {
    ja: {
      k: [direct('k')], s: [direct('s')], sh: [direct('sh')], t: [direct('t')], ch: [direct('ch')],
      ts: [derived('s', 'affricate-ts'), derived('t', 'affricate-ts'), derived('ch', 'affricate-ts')],
      n: [direct('n')], h: [direct('hh')],
      ç: [derived('hh', 'palatal-fricative'), derived('sh', 'palatal-fricative')],
      ɸ: [direct('f'), derived('hh', 'labiodental-unvoiced')],
      m: [direct('m')], y: [direct('y'), derived('vowel:iy', 'glide-onset')],
      r: [direct('dx'), direct('r'), derived('l', 'rhotic')],
      w: [direct('w'), derived('vowel:uw', 'glide-onset')],
      g: [direct('g')], z: [direct('z')], j: [direct('jh'), direct('zh')],
      d: [direct('d')], b: [direct('b')], p: [direct('p')], v: [direct('v'), derived('b', 'labiodental-voiced')],
    },
    ko: {
      'ㄱ': [direct('g'), direct('k')],
      'ㄲ': [derived('k', 'tense'), derived('g', 'tense')],
      'ㄴ': [direct('n')],
      'ㄷ': [direct('d'), direct('t')],
      'ㄸ': [derived('t', 'tense'), derived('d', 'tense')],
      'ㄹ': [direct('dx'), direct('l'), direct('r')],
      'ㅁ': [direct('m')],
      'ㅂ': [direct('b'), direct('p')],
      'ㅃ': [derived('p', 'tense'), derived('b', 'tense')],
      'ㅅ': [direct('s'), direct('sh')],
      'ㅆ': [derived('s', 'tense')],
      'ㅈ': [direct('jh'), derived('ch', 'lenis')],
      'ㅉ': [derived('ch', 'tense'), derived('jh', 'tense')],
      'ㅊ': [derived('ch', 'aspirated')],
      'ㅋ': [derived('k', 'aspirated')],
      'ㅌ': [derived('t', 'aspirated')],
      'ㅍ': [derived('p', 'aspirated')],
      'ㅎ': [direct('hh'), derived('f', 'aspirated')],
    },
    en: Object.fromEntries(
      ['p', 't', 'k', 'b', 'd', 'g', 'ch', 'jh', 'f', 'v', 'th', 'dh', 's', 'z', 'sh', 'zh', 'hh', 'm', 'n', 'ng', 'l', 'r', 'w', 'y', 'dx', 'q'].map(c => [c, [direct(c)]]),
    ),
  },
};

/**
 * Optional second direct vowel from the source bank for 2-vowel cepstral envelope interpolation
 * when both source vowels are harmonically rich (`richness >= SINGLE_PATH_RICHNESS`).
 * Keyed by `targetLanguage -> targetVowelKey -> { secondCandidates, weight }`.
 */
const VOWEL_INTERP_TARGET: Partial<Record<VoicebankLanguageId, Record<string, { second: readonly string[]; weight: number }>>> = {
  ko: {
    eo: { second: ['a', 'o', 'ah', 'ao'], weight: 0.48 },
    eu: { second: ['i', 'iy', 'uh', 'u'], weight: 0.32 },
  },
  en: {
    ae: { second: ['e', 'eh', 'a', 'aa'], weight: 0.48 },
    ah: { second: ['o', 'eo', 'u', 'ao'], weight: 0.38 },
    ao: { second: ['a', 'aa', 'eo'], weight: 0.35 },
    ax: { second: ['u', 'eu', 'o', 'eo'], weight: 0.38 },
    ih: { second: ['e', 'eh', 'i', 'iy'], weight: 0.40 },
    uh: { second: ['o', 'ao', 'eu', 'u'], weight: 0.38 },
  },
};

/**
 * Produces a complete expansion plan mapping an extracted voicebank onto `targetLanguage` and `targetFormat`,
 * acoustically deriving missing target vowels (auto richness-gated VTL/delta/2-vowel envelope warp)
 * and missing target consonants (auto richness-gated glide morph or spectral shaping) from the
 * source voicebank's own phonemes so both human and inanimate character are preserved across languages.
 */
export function planVoicebankExpansion(
  extracted: ExtractedVoicebank,
  targetLanguage: VoicebankLanguageId,
  targetFormat?: EasyFormatId,
): VoicebankExpansionPlan {
  const targetAdapter = getLanguageAdapter(targetLanguage);
  const resolvedFormat = targetAdapter.resolveFormat(targetFormat);
  const srcLang = extracted.sourceLanguage;

  // Estimate conservative vocal-tract scale from direct rich vowels (returns 1.0 for sparse/inharmonic sources).
  const vtlInputs: Array<{ samples: Float32Array; sampleRate: number; f0: number | null; nominal: VowelFormants }> = [];
  for (const [k, seg] of Object.entries(extracted.vowels)) {
    const nominal = formantsForVowel(srcLang, k);
    if (nominal) vtlInputs.push({ samples: seg.samples, sampleRate: seg.sampleRate, f0: seg.detectedF0, nominal });
  }
  const vtlScale = estimateVocalTractScale(vtlInputs);

  // Pick a sensible default vowel (prefer open central 'a'/'aa', else first available extracted vowel).
  const defaultVowel =
    extracted.vowels['a']
    ?? extracted.vowels['aa']
    ?? Object.values(extracted.vowels)[0]
    ?? null;
  const fallbackVowelEntry = Object.entries(extracted.vowels)[0] ?? null;

  const vTable = VOWEL_MAP[srcLang][targetLanguage];
  const directSet = DIRECT_VOWELS[srcLang][targetLanguage];
  const interpTable = VOWEL_INTERP_TARGET[targetLanguage];
  const mappedVowels: Record<string, MappedPhoneme> = {};
  for (const v of targetAdapter.vowels) {
    const candidates = vTable[v.key] ?? [];
    let pickedKey: string | null = null;
    let pickedSeg: ExtractedAudioSegment | null = null;
    for (const srcKey of candidates) {
      const seg = extracted.vowels[srcKey];
      if (seg) {
        pickedKey = srcKey;
        pickedSeg = seg;
        break;
      }
    }
    // Partial-bank universal fallback: borrow any available extracted vowel and warp it to the target vowel.
    if (!pickedSeg && fallbackVowelEntry) {
      pickedKey = fallbackVowelEntry[0];
      pickedSeg = fallbackVowelEntry[1];
    }
    if (!pickedSeg || !pickedKey) continue;

    const isDirect = directSet.has(v.key) && pickedKey === candidates[0];
    const isEnDiphthong = targetLanguage === 'en' && ENGLISH_DIPHTHONG_KEYS.has(v.key);
    let finalSeg = pickedSeg;
    let isDerived = false;

    // Formant-warp missing monophthongs from source vowel toward target vowel (automatically selects
    // speaker-scaled delta / 2-vowel cepstral interpolation on rich sources, Gaussian on sparse sources).
    if (!isDirect && !isEnDiphthong) {
      const fromF = formantsForVowel(srcLang, pickedKey);
      const toF = formantsForVowel(targetLanguage, v.key);
      if (fromF && toF) {
        let secondSeg: ExtractedAudioSegment | null = null;
        let blendWeight: number | undefined;
        const interpSpec = interpTable?.[v.key];
        if (interpSpec) {
          for (const sk of interpSpec.second) {
            if (sk !== pickedKey && extracted.vowels[sk]) {
              secondSeg = extracted.vowels[sk];
              blendWeight = interpSpec.weight;
              break;
            }
          }
        }
        const warped = warpVowelFormantsPcm(pickedSeg.samples, pickedSeg.sampleRate, fromF, toF, 0.72, {
          f0: pickedSeg.detectedF0,
          vtlScale,
          targetSamples: secondSeg?.samples,
          targetF0: secondSeg?.detectedF0,
          blendWeight,
        });
        finalSeg = { ...pickedSeg, key: v.key, samples: warped };
        isDerived = true;
      }
    }

    mappedVowels[v.key] = {
      targetKey: v.key,
      sourceKey: pickedKey,
      direct: isDirect,
      derived: isDerived,
      segment: finalSeg,
    };
  }

  const cTable = CONSONANT_MAP[srcLang][targetLanguage];
  const mappedConsonants: Record<string, MappedPhoneme> = {};
  const synthesizedConsonants: string[] = [];
  for (const c of targetAdapter.consonants) {
    const candidates = cTable[c.key] ?? [];
    let found: MappedPhoneme | null = null;
    for (const cand of candidates) {
      const isVowelBorrow = cand.src.startsWith('vowel:');
      const srcKey = isVowelBorrow ? cand.src.slice('vowel:'.length) : cand.src;
      const seg = isVowelBorrow ? extracted.vowels[srcKey] : extracted.consonants[srcKey];
      if (!seg) continue;

      let finalSeg = seg;
      let isDerived = false;
      if (cand.transform) {
        const morphedGlide = cand.transform === 'glide-onset' && isVowelBorrow && defaultVowel && defaultVowel !== seg
          ? buildGlideOnsetMorph(seg.samples, seg.sampleRate, {
              f0: seg.detectedF0,
              targetSamples: defaultVowel.samples,
              targetF0: defaultVowel.detectedF0,
            })
          : null;
        const shaped = morphedGlide ?? deriveConsonantPcm(seg.samples, seg.sampleRate, cand.transform);
        finalSeg = { ...seg, key: c.key, samples: shaped };
        isDerived = true;
      }
      found = {
        targetKey: c.key,
        sourceKey: srcKey,
        direct: Boolean(cand.direct && !isDerived),
        derived: isDerived,
        segment: finalSeg,
      };
      break;
    }
    if (found) mappedConsonants[c.key] = found;
    else synthesizedConsonants.push(c.key);
  }

  // Build overlapping CV preservation map (same-language verbatim, or cross-language overlapping CV syllables).
  let mappedBakedCv: Record<string, ExtractedBakedCv> = {};
  if (srcLang === targetLanguage) {
    mappedBakedCv = extracted.bakedCv;
  } else if (Object.keys(extracted.bakedCv).length > 0) {
    const srcIndex = new Map<string, ExtractedBakedCv>();
    if (srcLang === 'ja') {
      for (const e of JAPANESE_TANDOKU) {
        if (!e.vowel || !extracted.bakedCv[e.alias]) continue;
        const key = `${e.consonant ?? ''}::${e.vowel}`;
        if (!srcIndex.has(key)) srcIndex.set(key, extracted.bakedCv[e.alias]);
      }
    } else if (srcLang === 'ko') {
      for (const e of KOREAN_TANDOKU) {
        if (e.coda || e.glide || !e.korean || !extracted.bakedCv[e.alias]) continue;
        const cKey = e.consonantSpec?.id ?? '';
        const key = `${cKey}::${e.korean}`;
        if (!srcIndex.has(key)) srcIndex.set(key, extracted.bakedCv[e.alias]);
      }
    } else {
      for (const e of ENGLISH_PREVIEW_ENTRIES) {
        if (e.offGlide || !e.vowelKey || !extracted.bakedCv[e.alias]) continue;
        const key = `${e.consonant ?? ''}::${e.vowelKey}`;
        if (!srcIndex.has(key)) srcIndex.set(key, extracted.bakedCv[e.alias]);
      }
    }

    const matchTargetEntry = (alias: string, targetC: string | null, targetV: string | null) => {
      if (!targetV) return;
      const vMap = mappedVowels[targetV];
      if (!vMap || !vMap.direct) return;
      let srcC = '';
      if (targetC) {
        const cMap = mappedConsonants[targetC];
        if (!cMap || !cMap.direct) return;
        srcC = cMap.sourceKey;
      }
      const hit = srcIndex.get(`${srcC}::${vMap.sourceKey}`);
      if (hit) {
        mappedBakedCv[alias] = { ...hit, alias };
      }
    };

    if (targetLanguage === 'ja') {
      for (const e of JAPANESE_TANDOKU) {
        if (!e.vowel) continue;
        matchTargetEntry(e.alias, e.consonant ?? null, e.vowel);
      }
    } else if (targetLanguage === 'ko') {
      for (const e of KOREAN_TANDOKU) {
        if (e.coda || e.glide || !e.korean) continue;
        matchTargetEntry(e.alias, e.consonantSpec?.id ?? null, e.korean);
      }
    } else {
      for (const e of ENGLISH_PREVIEW_ENTRIES) {
        if (e.offGlide || !e.vowelKey) continue;
        matchTargetEntry(e.alias, e.consonant ?? null, e.vowelKey);
      }
    }
  }

  const hasAvailableCv =
    Object.keys(mappedBakedCv).length > 0
    || (Object.keys(extracted.bakedCv).length === 0 && (extracted.availableBakedCvCount ?? 0) > 0);
  const canPreserveOriginalCv = hasAvailableCv;

  return {
    sourceLanguage: srcLang,
    targetLanguage,
    targetFormat: resolvedFormat,
    defaultVowel,
    mappedVowels,
    mappedConsonants,
    synthesizedConsonants,
    canPreserveOriginalCv,
    isCrossLanguageCvPreserve: srcLang !== targetLanguage && canPreserveOriginalCv,
    bakedCv: canPreserveOriginalCv ? mappedBakedCv : {},
    suggestedTargetHz: extracted.medianF0 ? Math.round(extracted.medianF0 * 100) / 100 : null,
  };
}
