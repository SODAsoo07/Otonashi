/**
 * Render functions never call `Math.random` directly: they take a seed and draw noise from
 * `createPrng` (oscillator.ts), so the same parameters + seed always produce the same samples.
 * "Re-roll" in the UI only changes the seed. This is the one place fresh entropy enters.
 */
export function randomSeed(): number {
  return (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0;
}
