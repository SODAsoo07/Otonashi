import { Resonator, glottalSource } from '../consonant/render.js';
import { JAPANESE_VOWEL_FORMANTS } from '../consonant/vowels.js';
import { powerSpectrum } from '../fft.js';

/**
 * How loud a sound is to the ear compared with its RMS: the A-weighted share of its power, in dB
 * (0 = all of it where hearing is most sensitive, around 1-5 kHz; a low hum sits well below 0).
 */
export function aWeightedOffsetDb(x: Float32Array, sampleRate: number): number {
  const size = 4096;
  const p = powerSpectrum(x, size);
  const binHz = sampleRate / size;
  let total = 0;
  let weighted = 0;
  for (let k = 1; k < p.length; k++) {
    const f2 = (k * binHz) ** 2;
    const ra = (12194 ** 2 * f2 * f2) / ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2));
    total += p[k];
    weighted += p[k] * ra * ra * 1.5849; // +2 dB: A-weighting is 0 dB at 1 kHz
  }
  return total > 0 ? 10 * Math.log10(Math.max(weighted, 1e-30) / total) : 0;
}

const speechCache = new Map<string, number>();

/**
 * The same measure for a voice-like vowel (glottal pulses through the formants of あ) at `f0`:
 * the vowel the consonant presets were made against.
 */
export function speechVowelOffsetDb(f0: number, sampleRate: number): number {
  const key = `${Math.round(f0)}|${sampleRate}`;
  const cached = speechCache.get(key);
  if (cached !== undefined) return cached;
  const n = Math.round(sampleRate * 0.5);
  const f = JAPANESE_VOWEL_FORMANTS.a;
  const rs = [[f.f1, f.b1], [f.f2, f.b2], [f.f3, f.b3], [f.f4, f.b4]].map(([hz, bw]) => new Resonator(sampleRate, hz, bw * 1.5, 'dc'));
  const src = glottalSource(n, f0, sampleRate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = src[i];
    for (const r of rs) v = r.process(v);
    out[i] = v;
  }
  const value = aWeightedOffsetDb(out.subarray(Math.round(n * 0.2)), sampleRate);
  speechCache.set(key, value);
  return value;
}
