import { getLanguageAdapter, type EasyFormatId, type VoicebankLanguageId } from './languageAdapter.js';
import type { ExtractedAudioSegment, ExtractedBakedCv, ExtractedVoicebank } from './voicebankExtractor.js';

/**
 * Cross-language phoneme mapper: projects vowels and consonants extracted from an existing UTAU
 * voicebank (sourceLanguage) onto any target language (ja / ko / en) for Easy Mode expansion.
 */

export interface MappedPhoneme {
  targetKey: string;
  sourceKey: string;
  /** True when source and target share the same phonetic vowel/consonant; false when nearest formant-reshaped fallback. */
  direct: boolean;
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
  /** Whether "Preserve Original CV mode" (Bake) is available for this source -> target pair. */
  canPreserveOriginalCv: boolean;
  bakedCv: Record<string, ExtractedBakedCv>;
  suggestedTargetHz: number | null;
}

/** Ordered source-key preference list for each target vowel, by (sourceLang -> targetLang). */
const VOWEL_MAP: Record<VoicebankLanguageId, Record<VoicebankLanguageId, Record<string, readonly string[]>>> = {
  ja: {
    ja: { a: ['a'], i: ['i'], u: ['u'], e: ['e'], o: ['o'] },
    ko: { a: ['a'], eo: ['o', 'a'], o: ['o'], u: ['u'], eu: ['u', 'i'], i: ['i'], e: ['e'] },
    en: {
      aa: ['a'], ae: ['e', 'a'], ah: ['a', 'o'], ao: ['o', 'a'], aw: ['a', 'o'],
      ax: ['a', 'u'], ay: ['a', 'i'], eh: ['e', 'a'], er: ['u', 'o'], ey: ['e', 'i'],
      ih: ['i', 'e'], iy: ['i'], ow: ['o', 'u'], oy: ['o', 'i'], uh: ['u', 'o'], uw: ['u'],
    },
  },
  ko: {
    ja: { a: ['a', 'eo'], i: ['i'], u: ['u', 'eu'], e: ['e'], o: ['o', 'eo'] },
    ko: { a: ['a'], eo: ['eo'], o: ['o'], u: ['u'], eu: ['eu'], i: ['i'], e: ['e'] },
    en: {
      aa: ['a', 'eo'], ae: ['e', 'a'], ah: ['eo', 'a'], ao: ['o', 'eo'], aw: ['a', 'o'],
      ax: ['eo', 'eu', 'a'], ay: ['a', 'i'], eh: ['e'], er: ['eu', 'eo', 'u'], ey: ['e', 'i'],
      ih: ['i', 'e'], iy: ['i'], ow: ['o', 'u'], oy: ['o', 'i'], uh: ['u', 'eu'], uw: ['u'],
    },
  },
  en: {
    ja: {
      a: ['aa', 'ah', 'ae'], i: ['iy', 'ih'], u: ['uw', 'uh', 'er'], e: ['eh', 'ey', 'ae'], o: ['ao', 'ow', 'aa'],
    },
    ko: {
      a: ['aa', 'ah', 'ae'], eo: ['ah', 'ao', 'ax'], o: ['ao', 'ow'], u: ['uw', 'uh'],
      eu: ['uh', 'er', 'ax'], i: ['iy', 'ih'], e: ['eh', 'ey', 'ae'],
    },
    en: {
      aa: ['aa'], ae: ['ae'], ah: ['ah'], ao: ['ao'], aw: ['aw', 'aa'], ax: ['ax', 'ah'],
      ay: ['ay', 'aa'], eh: ['eh'], er: ['er'], ey: ['ey', 'eh'], ih: ['ih', 'iy'],
      iy: ['iy'], ow: ['ow', 'ao'], oy: ['oy', 'ao'], uh: ['uh', 'uw'], uw: ['uw'],
    },
  },
};

const DIRECT_VOWELS: Record<VoicebankLanguageId, Record<VoicebankLanguageId, ReadonlySet<string>>> = {
  ja: { ja: new Set(['a', 'i', 'u', 'e', 'o']), ko: new Set(['a', 'o', 'u', 'i', 'e']), en: new Set(['aa', 'iy', 'uw', 'eh', 'ao']) },
  ko: { ja: new Set(['a', 'i', 'u', 'e', 'o']), ko: new Set(['a', 'eo', 'o', 'u', 'eu', 'i', 'e']), en: new Set(['aa', 'ah', 'ao', 'uw', 'iy', 'eh']) },
  en: { ja: new Set(['a', 'i', 'u', 'e', 'o']), ko: new Set(['a', 'eo', 'o', 'u', 'i', 'e']), en: new Set(['aa', 'ae', 'ah', 'ao', 'aw', 'ax', 'ay', 'eh', 'er', 'ey', 'ih', 'iy', 'ow', 'oy', 'uh', 'uw']) },
};

/** Ordered source-key preference list for shared consonants across languages (unmapped target consonants stay synthesized). */
const CONSONANT_MAP: Record<VoicebankLanguageId, Record<VoicebankLanguageId, Record<string, readonly string[]>>> = {
  ja: {
    ja: {
      k: ['k'], s: ['s'], sh: ['sh'], t: ['t'], ch: ['ch'], ts: ['ts'], n: ['n'], h: ['h'],
      ç: ['ç', 'h'], ɸ: ['ɸ', 'h'], m: ['m'], y: ['y'], r: ['r'], w: ['w'],
      g: ['g'], z: ['z'], j: ['j'], d: ['d'], b: ['b'], p: ['p'],
    },
    ko: {
      'ㄱ': ['k', 'g'], 'ㄲ': ['k'], 'ㄴ': ['n'], 'ㄷ': ['t', 'd'], 'ㄸ': ['t'], 'ㄹ': ['r'],
      'ㅁ': ['m'], 'ㅂ': ['p', 'b'], 'ㅃ': ['p'], 'ㅅ': ['s'], 'ㅆ': ['s'],
      'ㅈ': ['j', 'ch'], 'ㅉ': ['ch'], 'ㅊ': ['ch'], 'ㅋ': ['k'], 'ㅌ': ['t'], 'ㅍ': ['p'], 'ㅎ': ['h'],
    },
    en: {
      p: ['p'], t: ['t'], k: ['k'], b: ['b'], d: ['d'], g: ['g'],
      ch: ['ch'], jh: ['j'], f: ['ɸ'], s: ['s'], z: ['z'], sh: ['sh'], hh: ['h'],
      m: ['m'], n: ['n'], w: ['w'], y: ['y'], dx: ['r'],
    },
  },
  ko: {
    ja: {
      k: ['ㅋ', 'ㄱ'], s: ['ㅅ', 'ㅆ'], sh: ['ㅅ'], t: ['ㅌ', 'ㄷ'], ch: ['ㅊ', 'ㅈ'], ts: ['ㅅ'],
      n: ['ㄴ'], h: ['ㅎ'], ç: ['ㅎ'], ɸ: ['ㅎ'], m: ['ㅁ'], r: ['ㄹ'],
      g: ['ㄱ'], z: ['ㅈ'], j: ['ㅈ'], d: ['ㄷ'], b: ['ㅂ'], p: ['ㅍ', 'ㅂ'],
    },
    ko: {
      'ㄱ': ['ㄱ'], 'ㄲ': ['ㄲ', 'ㄱ'], 'ㄴ': ['ㄴ'], 'ㄷ': ['ㄷ'], 'ㄸ': ['ㄸ', 'ㄷ'], 'ㄹ': ['ㄹ'],
      'ㅁ': ['ㅁ'], 'ㅂ': ['ㅂ'], 'ㅃ': ['ㅃ', 'ㅂ'], 'ㅅ': ['ㅅ'], 'ㅆ': ['ㅆ', 'ㅅ'],
      'ㅈ': ['ㅈ'], 'ㅉ': ['ㅉ', 'ㅈ'], 'ㅊ': ['ㅊ', 'ㅈ'], 'ㅋ': ['ㅋ', 'ㄱ'], 'ㅌ': ['ㅌ', 'ㄷ'], 'ㅍ': ['ㅍ', 'ㅂ'], 'ㅎ': ['ㅎ'],
    },
    en: {
      p: ['ㅍ', 'ㅂ'], t: ['ㅌ', 'ㄷ'], k: ['ㅋ', 'ㄱ'], b: ['ㅂ'], d: ['ㄷ'], g: ['ㄱ'],
      ch: ['ㅊ'], jh: ['ㅈ'], s: ['ㅅ', 'ㅆ'], sh: ['ㅅ'], hh: ['ㅎ'], m: ['ㅁ'], n: ['ㄴ'], dx: ['ㄹ'],
    },
  },
  en: {
    ja: {
      k: ['k'], s: ['s'], sh: ['sh'], t: ['t'], ch: ['ch'], n: ['n'], h: ['hh'],
      ç: ['hh'], ɸ: ['f'], m: ['m'], y: ['y'], r: ['dx', 'r'], w: ['w'],
      g: ['g'], z: ['z'], j: ['jh', 'zh'], d: ['d'], b: ['b'], p: ['p'],
    },
    ko: {
      'ㄱ': ['g', 'k'], 'ㄲ': ['k'], 'ㄴ': ['n'], 'ㄷ': ['d', 't'], 'ㄸ': ['t'], 'ㄹ': ['dx', 'l', 'r'],
      'ㅁ': ['m'], 'ㅂ': ['b', 'p'], 'ㅃ': ['p'], 'ㅅ': ['s'], 'ㅆ': ['s'],
      'ㅈ': ['jh'], 'ㅉ': ['ch'], 'ㅊ': ['ch'], 'ㅋ': ['k'], 'ㅌ': ['t'], 'ㅍ': ['p'], 'ㅎ': ['hh'],
    },
    en: Object.fromEntries(
      ['p', 't', 'k', 'b', 'd', 'g', 'ch', 'jh', 'f', 'v', 'th', 'dh', 's', 'z', 'sh', 'zh', 'hh', 'm', 'n', 'ng', 'l', 'r', 'w', 'y', 'dx', 'q'].map(c => [c, [c]]),
    ),
  },
};

/**
 * Produces a complete expansion plan mapping an extracted voicebank onto `targetLanguage` and `targetFormat`.
 */
export function planVoicebankExpansion(
  extracted: ExtractedVoicebank,
  targetLanguage: VoicebankLanguageId,
  targetFormat?: EasyFormatId,
): VoicebankExpansionPlan {
  const targetAdapter = getLanguageAdapter(targetLanguage);
  const resolvedFormat = targetAdapter.resolveFormat(targetFormat);
  const srcLang = extracted.sourceLanguage;

  // Pick a sensible default vowel (prefer open central 'a'/'aa', else first available extracted vowel).
  const defaultVowel =
    extracted.vowels['a']
    ?? extracted.vowels['aa']
    ?? Object.values(extracted.vowels)[0]
    ?? null;

  const vTable = VOWEL_MAP[srcLang][targetLanguage];
  const directSet = DIRECT_VOWELS[srcLang][targetLanguage];
  const mappedVowels: Record<string, MappedPhoneme> = {};
  for (const v of targetAdapter.vowels) {
    const candidates = vTable[v.key] ?? [];
    for (const srcKey of candidates) {
      const seg = extracted.vowels[srcKey];
      if (seg) {
        mappedVowels[v.key] = {
          targetKey: v.key,
          sourceKey: srcKey,
          direct: directSet.has(v.key) && srcKey === candidates[0],
          segment: seg,
        };
        break;
      }
    }
  }

  const cTable = CONSONANT_MAP[srcLang][targetLanguage];
  const mappedConsonants: Record<string, MappedPhoneme> = {};
  const synthesizedConsonants: string[] = [];
  for (const c of targetAdapter.consonants) {
    const candidates = cTable[c.key] ?? [];
    let found: MappedPhoneme | null = null;
    for (const srcKey of candidates) {
      const seg = extracted.consonants[srcKey];
      if (seg) {
        found = {
          targetKey: c.key,
          sourceKey: srcKey,
          direct: srcKey === candidates[0],
          segment: seg,
        };
        break;
      }
    }
    if (found) mappedConsonants[c.key] = found;
    else synthesizedConsonants.push(c.key);
  }

  const canPreserveOriginalCv =
    srcLang === targetLanguage
    && (resolvedFormat === 'cvvc' || resolvedFormat === 'ko-cvvc')
    && (Object.keys(extracted.bakedCv).length > 0 || (extracted.availableBakedCvCount ?? 0) > 0);

  return {
    sourceLanguage: srcLang,
    targetLanguage,
    targetFormat: resolvedFormat,
    defaultVowel,
    mappedVowels,
    mappedConsonants,
    synthesizedConsonants,
    canPreserveOriginalCv,
    bakedCv: canPreserveOriginalCv ? extracted.bakedCv : {},
    suggestedTargetHz: extracted.medianF0 ? Math.round(extracted.medianF0 * 100) / 100 : null,
  };
}
