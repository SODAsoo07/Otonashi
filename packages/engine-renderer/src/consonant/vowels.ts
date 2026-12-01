import type { VowelFormants } from './types.js';

export type JapaneseVowel = 'a' | 'i' | 'u' | 'e' | 'o';

const UPPER = { f4: 3500, f5: 4500, b1: 80, b2: 100, b3: 150, b4: 250, b5: 300 };

/**
 * Starting formants for Japanese vowels (between typical adult male and female values; u is the
 * unrounded Japanese u). Placeholders until M3 measures real recordings.
 */
export const JAPANESE_VOWEL_FORMANTS: Record<JapaneseVowel, VowelFormants> = {
  a: { f1: 750, f2: 1200, f3: 2700, ...UPPER },
  i: { f1: 300, f2: 2300, f3: 3000, ...UPPER },
  u: { f1: 350, f2: 1350, f3: 2500, ...UPPER },
  e: { f1: 480, f2: 1900, f3: 2600, ...UPPER },
  o: { f1: 480, f2: 900, f3: 2500, ...UPPER },
};
