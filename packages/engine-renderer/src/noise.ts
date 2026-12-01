import type { Prng } from './oscillator.js';

export type NoiseColor = 'white' | 'pink' | 'brown';

/**
 * Colored noise in [-1, 1], drawn from a seeded `Prng` (see oscillator.ts createPrng).
 * Moved from the tract tab / vowel synth `createNoiseBuffer` copies, which used Math.random.
 */
export function generateNoise(length: number, color: NoiseColor, prng: Prng): Float32Array {
  const data = new Float32Array(Math.max(0, length));

  if (color === 'pink') {
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < data.length; i++) {
      const white = prng.nextFloat();
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
      b6 = white * 0.115926;
      data[i] = Math.max(-1, Math.min(1, pink * 0.11));
    }
    return data;
  }

  if (color === 'brown') {
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      const white = prng.nextFloat();
      last = (last + 0.02 * white) / 1.02;
      data[i] = Math.max(-1, Math.min(1, last * 3.5));
    }
    return data;
  }

  for (let i = 0; i < data.length; i++) data[i] = prng.nextFloat();
  return data;
}
