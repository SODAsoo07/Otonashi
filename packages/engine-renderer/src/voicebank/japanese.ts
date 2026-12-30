import type { ConsonantFamily, ConsonantSpec, VowelFormants } from '../consonant/types.js';
import type { JapaneseVowel } from '../consonant/vowels.js';

/**
 * Japanese standalone (単独音) CV list: one mora per file, with the allophones that change the
 * consonant (し=sh, ち=ch, つ=ts, ひ=ç, ふ=ɸ, じ・ぢ=j, づ=z). Same moras as the sidecar's ja-cv export.
 */
export interface TandokuEntry {
  /** oto.ini alias (hiragana). */
  alias: string;
  /** File stem, romaji. */
  roman: string;
  consonant: string | null;
  vowel: JapaneseVowel | null;
  /** CVVC consonant class when this mora's onset is palatalized (e.g. きゃ → ky). */
  vc?: string;
  /** Korean CVVC semivowel head (y/w) used by VC and CC aliases. */
  vowelHead?: string;
  /** 50-sound grid row, for row playback in the UI ('a', 'ka', ... 'n'). */
  row: string;
  // Other languages (Korean, korean.ts). `consonant` and `vowel` are then the nearest Japanese
  // place and vowel, for transitions; the sound comes from the fields below.
  /** Shown in the grid instead of the alias (e.g. the Hangul syllable). */
  label?: string;
  /** Grid column key (default: the vowel). */
  column?: string;
  /** The consonant to render (instead of the Japanese preset for `consonant`). */
  consonantSpec?: ConsonantSpec;
  /** The vowel's own formants (instead of the Japanese vowel's). */
  formants?: VowelFormants;
  /** A diphthong's starting formants; the vowel glides from them. */
  glide?: VowelFormants;
  /** A diphthong's ending formants (e.g. English ay/aw/oy/ey/ow); the vowel glides toward them. */
  offGlide?: VowelFormants;
  /** Canonical language-specific vowel key (e.g. 'a', 'eo', 'iy') for per-vowel source selection. */
  vowelKey?: string;
  /** The Korean monophthong the vowel settles on (its tract shapes are Korean ones). */
  korean?: 'a' | 'eo' | 'o' | 'u' | 'eu' | 'i' | 'e';
  /** A batchim recording ("a k"): the vowel, then this coda, no onset. */
  coda?: { id: string; spec: ConsonantSpec; sustained: boolean };
}

type Row = [row: string, consonants: Array<string | null>, aliases: string[], romans: string[]];

const VOWELS: JapaneseVowel[] = ['a', 'i', 'u', 'e', 'o'];
const YOON_GLIDE: VowelFormants = { f1: 280, f2: 2250, f3: 3000, f4: 3500, f5: 4500, b1: 80, b2: 100, b3: 150, b4: 250, b5: 300 };

const ROWS: Row[] = [
  ['a', [null, null, null, null, null], ['あ', 'い', 'う', 'え', 'お'], ['a', 'i', 'u', 'e', 'o']],
  ['ka', ['k', 'k', 'k', 'k', 'k'], ['か', 'き', 'く', 'け', 'こ'], ['ka', 'ki', 'ku', 'ke', 'ko']],
  ['sa', ['s', 'sh', 's', 's', 's'], ['さ', 'し', 'す', 'せ', 'そ'], ['sa', 'shi', 'su', 'se', 'so']],
  ['ta', ['t', 'ch', 'ts', 't', 't'], ['た', 'ち', 'つ', 'て', 'と'], ['ta', 'chi', 'tsu', 'te', 'to']],
  ['na', ['n', 'n', 'n', 'n', 'n'], ['な', 'に', 'ぬ', 'ね', 'の'], ['na', 'ni', 'nu', 'ne', 'no']],
  ['ha', ['h', 'ç', 'ɸ', 'h', 'h'], ['は', 'ひ', 'ふ', 'へ', 'ほ'], ['ha', 'hi', 'fu', 'he', 'ho']],
  ['ma', ['m', 'm', 'm', 'm', 'm'], ['ま', 'み', 'む', 'め', 'も'], ['ma', 'mi', 'mu', 'me', 'mo']],
  ['ra', ['r', 'r', 'r', 'r', 'r'], ['ら', 'り', 'る', 'れ', 'ろ'], ['ra', 'ri', 'ru', 're', 'ro']],
  ['ga', ['g', 'g', 'g', 'g', 'g'], ['が', 'ぎ', 'ぐ', 'げ', 'ご'], ['ga', 'gi', 'gu', 'ge', 'go']],
  ['za', ['z', 'j', 'z', 'z', 'z'], ['ざ', 'じ', 'ず', 'ぜ', 'ぞ'], ['za', 'ji', 'zu', 'ze', 'zo']],
  ['da', ['d', 'j', 'z', 'd', 'd'], ['だ', 'ぢ', 'づ', 'で', 'ど'], ['da', 'di', 'du', 'de', 'do']],
  ['ba', ['b', 'b', 'b', 'b', 'b'], ['ば', 'び', 'ぶ', 'べ', 'ぼ'], ['ba', 'bi', 'bu', 'be', 'bo']],
  ['pa', ['p', 'p', 'p', 'p', 'p'], ['ぱ', 'ぴ', 'ぷ', 'ぺ', 'ぽ'], ['pa', 'pi', 'pu', 'pe', 'po']],
];

const YOON_ROWS = [
  ['き', 'k', 'ky'], ['ぎ', 'g', 'gy'], ['し', 'sh', 'sh'], ['じ', 'j', 'j'], ['ち', 'ch', 'ch'],
  ['に', 'n', 'ny'], ['ひ', 'ç', 'hy'], ['び', 'b', 'by'], ['ぴ', 'p', 'py'], ['み', 'm', 'my'], ['り', 'r', 'ry'],
] as const;

export const JAPANESE_TANDOKU: TandokuEntry[] = [
  ...ROWS.flatMap(([row, consonants, aliases, romans]) =>
    VOWELS.map((vowel, k) => ({ alias: aliases[k], roman: romans[k], consonant: consonants[k], vowel, row }))),
  ...YOON_ROWS.flatMap(([base, consonant, vc]) => (['ゃ', 'ゅ', 'ょ'] as const).map((tail, i) => {
    const vowel = (['a', 'u', 'o'] as const)[i];
    const alias = `${base}${tail}`;
    return { alias, roman: `${vc}${vowel}`, consonant, vowel, row: `${base}ゃ`, vc, glide: YOON_GLIDE };
  })),
  { alias: 'や', roman: 'ya', consonant: 'y', vowel: 'a', row: 'ya' },
  { alias: 'ゆ', roman: 'yu', consonant: 'y', vowel: 'u', row: 'ya' },
  { alias: 'よ', roman: 'yo', consonant: 'y', vowel: 'o', row: 'ya' },
  { alias: 'わ', roman: 'wa', consonant: 'w', vowel: 'a', row: 'wa' },
  // Modern を is pronounced o.
  { alias: 'を', roman: 'wo', consonant: null, vowel: 'o', row: 'wa' },
  { alias: 'ん', roman: 'nn', consonant: null, vowel: null, row: 'n' },
  // Extended yōon (-e) & common Japanese foreign/special morae (appended after the original 104
  // entries so existing recipes keep identical deterministic seeds).
  { alias: 'いぇ', roman: 'ye', consonant: 'y', vowel: 'e', row: 'ya', vc: 'y' },
  ...YOON_ROWS.map(([base, consonant, vc]) => ({
    alias: `${base}ぇ`,
    roman: `${vc}e`,
    consonant,
    vowel: 'e' as JapaneseVowel,
    row: `${base}ゃ`,
    vc,
    glide: YOON_GLIDE,
  })),
  // ふぁ row (fa, fi, fyu, fe, fo)
  { alias: 'ふぁ', roman: 'fa', consonant: 'ɸ', vowel: 'a', row: 'ふぁ', vc: 'f' },
  { alias: 'ふぃ', roman: 'fi', consonant: 'ɸ', vowel: 'i', row: 'ふぁ', vc: 'f' },
  { alias: 'ふゅ', roman: 'fyu', consonant: 'ɸ', vowel: 'u', row: 'ふぁ', vc: 'f', glide: YOON_GLIDE },
  { alias: 'ふぇ', roman: 'fe', consonant: 'ɸ', vowel: 'e', row: 'ふぁ', vc: 'f' },
  { alias: 'ふぉ', roman: 'fo', consonant: 'ɸ', vowel: 'o', row: 'ふぁ', vc: 'f' },
  // てぃ / でぃ / とぅ / どぅ (true alveolar stops before i/u; dhi/dwu avoid colliding with ぢ=di, づ=du)
  { alias: 'てぃ', roman: 'ti', consonant: 't', vowel: 'i', row: 'てぃ', vc: 't' },
  { alias: 'とぅ', roman: 'tu', consonant: 't', vowel: 'u', row: 'てぃ', vc: 't' },
  { alias: 'でぃ', roman: 'dhi', consonant: 'd', vowel: 'i', row: 'でぃ', vc: 'd' },
  { alias: 'どぅ', roman: 'dwu', consonant: 'd', vowel: 'u', row: 'でぃ', vc: 'd' },
  // てゃ / てゅ / てょ & でゃ / でゅ / でょ
  { alias: 'てゃ', roman: 'tya', consonant: 't', vowel: 'a', row: 'てゃ', vc: 't', glide: YOON_GLIDE },
  { alias: 'てゅ', roman: 'tyu', consonant: 't', vowel: 'u', row: 'てゃ', vc: 't', glide: YOON_GLIDE },
  { alias: 'てょ', roman: 'tyo', consonant: 't', vowel: 'o', row: 'てゃ', vc: 't', glide: YOON_GLIDE },
  { alias: 'でゃ', roman: 'dya', consonant: 'd', vowel: 'a', row: 'でゃ', vc: 'd', glide: YOON_GLIDE },
  { alias: 'でゅ', roman: 'dyu', consonant: 'd', vowel: 'u', row: 'でゃ', vc: 'd', glide: YOON_GLIDE },
  { alias: 'でょ', roman: 'dyo', consonant: 'd', vowel: 'o', row: 'でゃ', vc: 'd', glide: YOON_GLIDE },
  // うぃ / うぇ / うぉ (uwo avoids colliding with を=wo)
  { alias: 'うぃ', roman: 'wi', consonant: 'w', vowel: 'i', row: 'うぃ', vc: 'w' },
  { alias: 'うぇ', roman: 'we', consonant: 'w', vowel: 'e', row: 'うぃ', vc: 'w' },
  { alias: 'うぉ', roman: 'uwo', consonant: 'w', vowel: 'o', row: 'うぃ', vc: 'w' },
  // つぁ / つぃ / つぇ / つぉ
  { alias: 'つぁ', roman: 'tsa', consonant: 'ts', vowel: 'a', row: 'つぁ', vc: 'ts' },
  { alias: 'つぃ', roman: 'tsi', consonant: 'ts', vowel: 'i', row: 'つぁ', vc: 'ts' },
  { alias: 'つぇ', roman: 'tse', consonant: 'ts', vowel: 'e', row: 'つぁ', vc: 'ts' },
  { alias: 'つぉ', roman: 'tso', consonant: 'ts', vowel: 'o', row: 'つぁ', vc: 'ts' },
  // すぃ / ずぃ (alveolar fricatives before i)
  { alias: 'すぃ', roman: 'si', consonant: 's', vowel: 'i', row: 'すぃ', vc: 's' },
  { alias: 'ずぃ', roman: 'zi', consonant: 'z', vowel: 'i', row: 'ずぃ', vc: 'z' },
  // ヴぁ / ヴぃ / ヴ / ヴぇ / ヴぉ (voiced labiodental fricative)
  { alias: 'ヴぁ', roman: 'va', consonant: 'v', vowel: 'a', row: 'ヴぁ', vc: 'v' },
  { alias: 'ヴぃ', roman: 'vi', consonant: 'v', vowel: 'i', row: 'ヴぁ', vc: 'v' },
  { alias: 'ヴ', roman: 'vu', consonant: 'v', vowel: 'u', row: 'ヴぁ', vc: 'v' },
  { alias: 'ヴぇ', roman: 've', consonant: 'v', vowel: 'e', row: 'ヴぁ', vc: 'v' },
  { alias: 'ヴぉ', roman: 'vo', consonant: 'v', vowel: 'o', row: 'ヴぁ', vc: 'v' },
];

/** Consonant-to-vowel RMS ratio (dB) a healthy entry stays within, by family (excluding closures). */
export const LEVEL_RATIO_RANGE: Record<ConsonantFamily, [number, number]> = {
  'voiceless-stop': [-30, 3],
  'voiced-stop': [-30, 3],
  'voiceless-fricative': [-28, 0],
  'voiced-fricative': [-24, 0],
  affricate: [-26, 2],
  sonorant: [-16, 2],
};
