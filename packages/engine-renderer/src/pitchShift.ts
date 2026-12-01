import { resamplePcm } from './utauPcm.js';

/**
 * Length-preserving pitch shift: time-stretch by `ratio` with WSOLA (n -> n*ratio samples), then
 * band-limited resample by `ratio` (n*ratio -> n). Pitch moves by `ratio`, length stays the same.
 *
 * Replaces AudioUtils.pitchShiftLengthPreserving, which (1) stretched by 1/ratio, so raising the
 * pitch left the output silent after 1/ratio² of its length and lowering it dropped the second
 * half of the source, and (2) used plain overlap-add, whose unaligned grain phases pulled the
 * result off pitch (220 Hz x2 came out near 460 Hz instead of 440 Hz).
 *
 * Ratios within 1% of 1 return a copy.
 */
export function pitchShiftLengthPreservingPcm(input: Float32Array, sampleRate: number, pitchRatio: number): Float32Array {
  if (Math.abs(pitchRatio - 1.0) < 0.01) return input.slice();
  if (!(pitchRatio > 0)) throw new Error(`invalid pitch ratio: ${pitchRatio}`);

  const stretched = wsolaStretch(input, sampleRate, pitchRatio);
  const resampled = resamplePcm(stretched, sampleRate * pitchRatio, sampleRate);
  const output = new Float32Array(input.length);
  output.set(resampled.subarray(0, Math.min(resampled.length, output.length)));
  return output;
}

/**
 * WSOLA time stretch. Each output grain is taken from near its nominal input position, shifted
 * by up to ±tolerance to the spot whose waveform best continues the previous grain, so
 * overlapping grains add in phase and the local pitch is kept.
 */
export function wsolaStretch(input: Float32Array, sampleRate: number, stretch: number): Float32Array {
  const outLength = Math.max(1, Math.floor(input.length * stretch));
  const grain = Math.max(64, Math.floor(sampleRate * 0.04));
  const synthesisHop = Math.floor(grain / 2);
  const analysisHop = synthesisHop / stretch;
  // ±10 ms covers one full period down to 50 Hz.
  const tolerance = Math.floor(sampleRate * 0.01);
  const lastStart = input.length - grain;

  const out = new Float32Array(outLength + grain);
  const weight = new Float32Array(outLength + grain);
  const win = new Float32Array(grain);
  for (let i = 0; i < grain; i++) win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / grain));

  if (lastStart < 0) {
    // Shorter than one grain: nothing to align, fall back to plain resampling of the length.
    return resamplePcm(input, sampleRate, sampleRate * stretch);
  }

  let prev = 0;
  for (let k = 0; ; k++) {
    const outPos = k * synthesisHop;
    if (outPos >= outLength) break;
    const nominal = Math.round(k * analysisHop);

    let pos = Math.min(nominal, lastStart);
    if (k > 0) {
      // The input that naturally follows the previous grain is the template to match.
      const natural = Math.min(prev + synthesisHop, lastStart);
      const from = Math.max(0, nominal - tolerance);
      const to = Math.min(lastStart, nominal + tolerance);
      let best = -Infinity;
      for (let candidate = from; candidate <= to; candidate++) {
        let corr = 0;
        for (let i = 0; i < synthesisHop; i += 2) corr += input[candidate + i] * input[natural + i];
        if (corr > best) {
          best = corr;
          pos = candidate;
        }
      }
    }

    for (let i = 0; i < grain; i++) {
      out[outPos + i] += input[pos + i] * win[i];
      weight[outPos + i] += win[i];
    }
    prev = pos;
  }

  const result = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) result[i] = weight[i] > 1e-3 ? out[i] / weight[i] : out[i];
  return result;
}
