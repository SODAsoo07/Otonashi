/**
 * The vocal tract tab's articulator model, shared with the easy-mode voicebank engine so a bank's
 * vowels can be opened in the tract tab and edited there with their parameters kept.
 */

/** Articulator positions, each 0..1 (the tract visualizer's state). */
export interface TractShape {
  x: number;
  y: number;
  lips: number;
  lipLen: number;
  throat: number;
  nasal: number;
}

/** F1-F3 of a tract shape, the same mapping the tract renderer's formant filters follow. */
export function tractFormants(tract: TractShape, gender: number): [number, number, number] {
  const lF = 1.0 - tract.lipLen * 0.3;
  const lipF = 0.5 + tract.lips * 0.5;
  return [
    Math.max(50, 200 + (1 - tract.y) * 600 - tract.throat * 50) * lF * lipF * gender,
    (800 + tract.x * 1400) * lF * lipF * gender,
    (2000 + tract.lips * 1500) * lF * gender,
  ];
}

/** Low-pass corner the tract renderer puts on the voice for a nasal amount, Hz. */
export function tractNasalLowpassHz(nasal: number, gender: number): number {
  return Math.max(400, 10000 - nasal * 9000) * gender;
}

/**
 * The tract tab's vowel presets (core vowels tuned for clear formant contrast; W / Y semivowels;
 * EO / EU for Korean ㅓ (mid back, unrounded) and ㅡ (high, spread lips)).
 */
export const TRACT_VOWEL_PRESETS: Record<'A' | 'E' | 'I' | 'O' | 'U' | 'W' | 'Y' | 'EO' | 'EU', TractShape> = {
  A: { x: 0.24, y: 0.12, lips: 0.86, lipLen: 0.38, nasal: 0.0, throat: 0.16 },
  E: { x: 0.74, y: 0.62, lips: 0.56, lipLen: 0.36, nasal: 0.0, throat: 0.24 },
  I: { x: 0.95, y: 0.90, lips: 0.20, lipLen: 0.24, nasal: 0.0, throat: 0.16 },
  O: { x: 0.20, y: 0.46, lips: 0.34, lipLen: 0.70, nasal: 0.0, throat: 0.42 },
  U: { x: 0.12, y: 0.84, lips: 0.14, lipLen: 0.90, nasal: 0.0, throat: 0.48 },
  W: { x: 0.0, y: 0.9, lips: 0.0, lipLen: 1.0, nasal: 0.0, throat: 0.4 },
  Y: { x: 1.0, y: 0.9, lips: 0.8, lipLen: 0.1, nasal: 0.0, throat: 0.2 },
  EO: { x: 0.3, y: 0.35, lips: 0.65, lipLen: 0.3, nasal: 0.0, throat: 0.3 },
  EU: { x: 0.65, y: 0.8, lips: 0.6, lipLen: 0.15, nasal: 0.0, throat: 0.3 },
};
