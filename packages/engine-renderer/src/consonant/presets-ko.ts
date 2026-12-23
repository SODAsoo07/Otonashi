import type { ConsonantSegment, ConsonantSpec, FricationSegment, ResonatorGains } from './types.js';

/**
 * Korean consonants for the tract tab's timeline (onset and coda tracks). Structural starting
 * points like the Japanese set: lenis / aspirated stops differ mainly in VOT and aspiration level,
 * codas are unreleased (closure only) or sustained sonorants. Fitted in M3.
 */

const S_GAINS: ResonatorGains = { a2: null, a3: null, a4: -24, a5: -12, a6: 0, ab: -6 };
const SH_GAINS: ResonatorGains = { a2: null, a3: 0, a4: -6, a5: -12, a6: -20, ab: null };

const frication = (o: Partial<FricationSegment>): FricationSegment => ({
  kind: 'frication', durationMs: 100, levelDb: -10, riseMs: 15, fallMs: 10, gains: S_GAINS,
  r5Hz: 4500, r6Hz: 6500, highpassHz: 3500, lowpassHz: 10000, voicingDepth: 0, voiceBarDb: null, ...o,
});
const closure = (durationMs: number): ConsonantSegment => ({ kind: 'closure', durationMs, levelDb: 0, voiceBar: false });

export const KOREAN_ONSETS: Record<string, ConsonantSpec> = {
  'ㄱ': { id: 'ㄱ', family: 'voiceless-stop', segments: [
    closure(40),
    { kind: 'burst', durationMs: 8, levelDb: -10, shape: 'compact', peakHz: 'f2f3', lowpassHz: 0 },
    { kind: 'aspiration', durationMs: 20, levelDb: -18, riseMs: 2, fallMs: 8 },
  ] },
  'ㅋ': { id: 'ㅋ', family: 'voiceless-stop', segments: [
    closure(40),
    { kind: 'burst', durationMs: 10, levelDb: -6, shape: 'compact', peakHz: 'f2f3', lowpassHz: 0 },
    { kind: 'aspiration', durationMs: 70, levelDb: -10, riseMs: 2, fallMs: 15 },
  ] },
  'ㄷ': { id: 'ㄷ', family: 'voiceless-stop', segments: [
    closure(40),
    { kind: 'burst', durationMs: 6, levelDb: -12, shape: 'diffuse-rising', peakHz: 3500, lowpassHz: 8000 },
    { kind: 'aspiration', durationMs: 20, levelDb: -18, riseMs: 2, fallMs: 8 },
  ] },
  'ㅌ': { id: 'ㅌ', family: 'voiceless-stop', segments: [
    closure(40),
    { kind: 'burst', durationMs: 8, levelDb: -6, shape: 'diffuse-rising', peakHz: 3500, lowpassHz: 8000 },
    { kind: 'aspiration', durationMs: 70, levelDb: -10, riseMs: 2, fallMs: 15 },
  ] },
  'ㅂ': { id: 'ㅂ', family: 'voiceless-stop', segments: [
    closure(45),
    { kind: 'burst', durationMs: 6, levelDb: -14, shape: 'diffuse-falling', peakHz: 1000, lowpassHz: 0 },
    { kind: 'aspiration', durationMs: 18, levelDb: -20, riseMs: 2, fallMs: 8 },
  ] },
  'ㅍ': { id: 'ㅍ', family: 'voiceless-stop', segments: [
    closure(45),
    { kind: 'burst', durationMs: 8, levelDb: -8, shape: 'diffuse-falling', peakHz: 1200, lowpassHz: 0 },
    { kind: 'aspiration', durationMs: 65, levelDb: -11, riseMs: 2, fallMs: 15 },
  ] },
  'ㅅ': { id: 'ㅅ', family: 'voiceless-fricative', segments: [frication({ durationMs: 110 })] },
  'ㅈ': { id: 'ㅈ', family: 'affricate', segments: [
    closure(35),
    { kind: 'burst', durationMs: 6, levelDb: -12, shape: 'compact', peakHz: 3000, lowpassHz: 0 },
    frication({ durationMs: 45, levelDb: -12, riseMs: 5, gains: SH_GAINS, highpassHz: 1800 }),
  ] },
  'ㅊ': { id: 'ㅊ', family: 'affricate', segments: [
    closure(35),
    { kind: 'burst', durationMs: 6, levelDb: -8, shape: 'compact', peakHz: 3000, lowpassHz: 0 },
    frication({ durationMs: 60, levelDb: -9, riseMs: 5, gains: SH_GAINS, highpassHz: 1800 }),
    { kind: 'aspiration', durationMs: 30, levelDb: -14, riseMs: 3, fallMs: 10 },
  ] },
  'ㅎ': { id: 'ㅎ', family: 'voiceless-fricative', segments: [
    { kind: 'aspiration', durationMs: 80, levelDb: -14, riseMs: 15, fallMs: 10 },
  ] },
  'ㄴ': { id: 'ㄴ', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 45, levelDb: -6, formants: [250, 1500, 2600], toVowel: false, nasal: true, dip: false },
  ] },
  'ㅁ': { id: 'ㅁ', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 50, levelDb: -6, formants: [250, 1100, 2400], toVowel: false, nasal: true, dip: false },
  ] },
  'ㄹ': { id: 'ㄹ', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 22, levelDb: -8, formants: [350, 1500, 2000], toVowel: true, nasal: false, dip: true },
  ] },
};

/** Codas: stops are unreleased (closure only); sonorants are sustained and fill their span. */
export const KOREAN_CODAS: Record<string, ConsonantSpec> = {
  // ㄱ uses a short, damped velar check (midpoint between silent closure and tense 앆) for crisp unreleased [k̚] clarity.
  'ㄱ': { id: 'ㄱ', family: 'voiceless-stop', segments: [
    closure(50),
    { kind: 'burst', durationMs: 5, levelDb: -17, shape: 'compact', peakHz: 'f2f3', lowpassHz: 2900 },
  ] },
  'ㄷ': { id: 'ㄷ', family: 'voiceless-stop', segments: [closure(60)] },
  'ㅂ': { id: 'ㅂ', family: 'voiceless-stop', segments: [closure(60)] },
  'ㄴ': { id: 'ㄴ', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 90, levelDb: -0.5, formants: [250, 1500, 2600], toVowel: false, nasal: true, dip: false },
  ] },
  'ㅁ': { id: 'ㅁ', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 90, levelDb: -2.5, formants: [250, 1100, 2400], toVowel: false, nasal: true, dip: false },
  ] },
  'ㅇ': { id: 'ㅇ', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 90, levelDb: -2.5, formants: [250, 1200, 2400], toVowel: false, nasal: true, dip: false },
  ] },
  'ㄹ': { id: 'ㄹ', family: 'sonorant', segments: [
    { kind: 'voicing', durationMs: 90, levelDb: -3, formants: [350, 1200, 2700], toVowel: false, nasal: false, dip: false },
  ] },
};
