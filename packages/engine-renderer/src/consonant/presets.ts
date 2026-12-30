import { FITTED_CONSONANTS } from './presets-fitted.js';
import type { ConsonantSpec, FricationSegment, ResonatorGains } from './types.js';

/**
 * Japanese consonant presets for the segment model. The numbers are structural starting points
 * (durations from typical Japanese CV timing, levels relative to the vowel); M3 replaces them
 * with values fitted to recordings. What M1 fixes is which segments each family is made of.
 */

const S_GAINS: ResonatorGains = { a2: null, a3: null, a4: -18, a5: -2, a6: -4, ab: -9 };
const SH_GAINS: ResonatorGains = { a2: null, a3: -4, a4: 0, a5: -6, a6: -16, ab: null };
const V_GAINS: ResonatorGains = { a2: -10, a3: -6, a4: -4, a5: -6, a6: -10, ab: -8 };

const frication = (overrides: Partial<FricationSegment>): FricationSegment => ({
  kind: 'frication',
  durationMs: 110,
  levelDb: -8,
  riseMs: 20,
  fallMs: 15,
  gains: S_GAINS,
  r5Hz: 4500,
  r6Hz: 6500,
  highpassHz: 4000,
  lowpassHz: 10000,
  voicingDepth: 0,
  voiceBarDb: null,
  ...overrides,
});

/** The structural starting values (M1), before any fitted presets replace them. */
export const BASE_JAPANESE_CONSONANTS: ConsonantSpec[] = [
  // Voiceless stops: closure -> burst -> aspiration (VOT).
  { id: 'k', family: 'voiceless-stop', segments: [
    { kind: 'closure', durationMs: 40, levelDb: 0, voiceBar: false },
    { kind: 'burst', durationMs: 10, levelDb: -6, shape: 'compact', peakHz: 'f2f3', lowpassHz: 0 },
    { kind: 'aspiration', durationMs: 35, levelDb: -14, riseMs: 2, fallMs: 10 },
  ] },
  { id: 't', family: 'voiceless-stop', segments: [
    { kind: 'closure', durationMs: 40, levelDb: 0, voiceBar: false },
    { kind: 'burst', durationMs: 8, levelDb: -6, shape: 'diffuse-rising', peakHz: 3500, lowpassHz: 8000 },
    { kind: 'aspiration', durationMs: 25, levelDb: -16, riseMs: 2, fallMs: 8 },
  ] },
  { id: 'p', family: 'voiceless-stop', segments: [
    { kind: 'closure', durationMs: 50, levelDb: 0, voiceBar: false },
    { kind: 'burst', durationMs: 8, levelDb: -10, shape: 'diffuse-falling', peakHz: 1200, lowpassHz: 0 },
    { kind: 'aspiration', durationMs: 20, levelDb: -18, riseMs: 2, fallMs: 8 },
  ] },
  // Voiced stops: closure with voice bar -> burst -> voicing into the vowel.
  { id: 'g', family: 'voiced-stop', segments: [
    { kind: 'closure', durationMs: 35, levelDb: -20, voiceBar: true },
    { kind: 'burst', durationMs: 8, levelDb: -10, shape: 'compact', peakHz: 'f2f3', lowpassHz: 0 },
    { kind: 'voicing', durationMs: 20, levelDb: -6, formants: 'vowel', toVowel: false, nasal: false, dip: false },
  ] },
  { id: 'd', family: 'voiced-stop', segments: [
    { kind: 'closure', durationMs: 30, levelDb: -20, voiceBar: true },
    { kind: 'burst', durationMs: 6, levelDb: -12, shape: 'diffuse-rising', peakHz: 3500, lowpassHz: 8000 },
    { kind: 'voicing', durationMs: 15, levelDb: -6, formants: 'vowel', toVowel: false, nasal: false, dip: false },
  ] },
  { id: 'b', family: 'voiced-stop', segments: [
    { kind: 'closure', durationMs: 40, levelDb: -18, voiceBar: true },
    { kind: 'burst', durationMs: 6, levelDb: -14, shape: 'diffuse-falling', peakHz: 1000, lowpassHz: 0 },
    { kind: 'voicing', durationMs: 15, levelDb: -6, formants: 'vowel', toVowel: false, nasal: false, dip: false },
  ] },
  // Voiceless fricatives.
  { id: 's', family: 'voiceless-fricative', segments: [frication({ durationMs: 120, highpassHz: 3000 })] },
  { id: 'sh', family: 'voiceless-fricative', segments: [frication({ durationMs: 130, gains: SH_GAINS, highpassHz: 2200 })] },
  { id: 'h', family: 'voiceless-fricative', segments: [
    { kind: 'aspiration', durationMs: 70, levelDb: -15, riseMs: 15, fallMs: 10 },
  ] },
  { id: 'ç', family: 'voiceless-fricative', segments: [
    frication({ durationMs: 80, levelDb: -14, gains: { a2: null, a3: 0, a4: -4, a5: -10, a6: null, ab: null }, highpassHz: 1500 }),
  ] },
  { id: 'ɸ', family: 'voiceless-fricative', segments: [
    frication({ durationMs: 80, levelDb: -18, gains: { a2: -3, a3: -12, a4: null, a5: null, a6: null, ab: 0 }, highpassHz: 200, lowpassHz: 1800 }),
  ] },
  // Voiced fricatives: noise modulated at F0 over a voice bar.
  { id: 'z', family: 'voiced-fricative', segments: [frication({ durationMs: 70, levelDb: -12, voicingDepth: 0.8, voiceBarDb: -14, highpassHz: 3000 })] },
  { id: 'j', family: 'voiced-fricative', segments: [frication({ durationMs: 70, levelDb: -12, gains: SH_GAINS, voicingDepth: 0.7, voiceBarDb: -18, highpassHz: 2500 })] },
  { id: 'v', family: 'voiced-fricative', segments: [frication({ durationMs: 80, levelDb: -15, gains: V_GAINS, highpassHz: 1400, lowpassHz: 8500, voicingDepth: 0.75, voiceBarDb: -13 })] },
  // Affricates: closure -> burst -> short frication.
  { id: 'ts', family: 'affricate', segments: [
    { kind: 'closure', durationMs: 35, levelDb: 0, voiceBar: false },
    { kind: 'burst', durationMs: 6, levelDb: -10, shape: 'diffuse-rising', peakHz: 4000, lowpassHz: 8000 },
    frication({ durationMs: 60, levelDb: -10, riseMs: 5 }),
  ] },
  { id: 'ch', family: 'affricate', segments: [
    { kind: 'closure', durationMs: 35, levelDb: 0, voiceBar: false },
    { kind: 'burst', durationMs: 6, levelDb: -10, shape: 'compact', peakHz: 3000, lowpassHz: 0 },
    frication({ durationMs: 70, levelDb: -10, riseMs: 5, gains: SH_GAINS, highpassHz: 2200 }),
  ] },
  // Sonorants: voiced murmur, flap or glide.
  { id: 'n', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 50, levelDb: -6, formants: [250, 1500, 2600], toVowel: false, nasal: true, dip: false },
  ] },
  { id: 'm', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 55, levelDb: -6, formants: [250, 1100, 2400], toVowel: false, nasal: true, dip: false },
  ] },
  { id: 'N', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 120, levelDb: -6, formants: [250, 1300, 2500], toVowel: false, nasal: true, dip: false },
  ] },
  { id: 'r', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 25, levelDb: -8, formants: [350, 1500, 2000], toVowel: true, nasal: false, dip: true },
  ] },
  { id: 'y', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 60, levelDb: -4, formants: [280, 2250, 3000], toVowel: true, nasal: false, dip: false },
  ] },
  { id: 'w', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 60, levelDb: -4, formants: [350, 750, 2300], toVowel: true, nasal: false, dip: false },
  ] },
];

/** Ids whose preset came from fitted recordings (presets-fitted.ts) rather than the starting values. */
export const FITTED_CONSONANT_IDS: ReadonlySet<string> = new Set(
  FITTED_CONSONANTS.filter(f => BASE_JAPANESE_CONSONANTS.some(b => b.id === f.id)).map(f => f.id),
);

/** The presets in use: fitted ones where baked in, the starting values elsewhere. */
export const JAPANESE_CONSONANTS: ConsonantSpec[] = BASE_JAPANESE_CONSONANTS.map(base => FITTED_CONSONANTS.find(f => f.id === base.id) ?? base);

export function findConsonantPreset(id: string): ConsonantSpec | undefined {
  return JAPANESE_CONSONANTS.find(spec => spec.id === id);
}
