import { BiquadFilter, createBiquadCoefficients } from '../biquad.js';
import { powerSpectrum } from '../fft.js';
import type { ConsonantFamily } from './types.js';

/**
 * M3 measurement: find the consonant and vowel in a recorded standalone CV (lead silence,
 * consonant, vowel) and measure what the segment model has parameters for: spectrum shape,
 * segment durations, and level relative to the vowel.
 */

/** Bands (Hz) for the band-energy profile; the top is capped at 11 kHz so 22.05 kHz and 48 kHz recordings compare. */
export const MEASURE_BANDS: Array<[number, number]> = [
  [0, 500], [500, 1000], [1000, 1500], [1500, 2000], [2000, 3000],
  [3000, 4000], [4000, 5000], [5000, 6500], [6500, 8000], [8000, 11000],
];

/** Band levels below this (dB re total) are treated as "nothing there", so noise floors do not dominate distances. */
const BAND_FLOOR_DB = -60;

export interface SpectrumFeatures {
  /** Band power in dB relative to the total power in 0-11 kHz (level independent). */
  bandsDb: number[];
  centroidHz: number;
  spreadHz: number;
  /** Slope of the band power density against log2(frequency), 500 Hz-11 kHz, in dB per octave. */
  tiltDbPerOct: number;
}

export function spectrumFeatures(x: Float32Array, sampleRate: number): SpectrumFeatures {
  const size = 1024;
  const p = powerSpectrum(x, size);
  const binHz = sampleRate / size;
  const top = Math.min(11000, sampleRate / 2);
  let total = 0;
  let moment = 0;
  for (let k = 0; k < p.length; k++) {
    const hz = k * binHz;
    if (hz > top) break;
    total += p[k];
    moment += p[k] * hz;
  }
  const safeTotal = Math.max(total, 1e-30);
  const centroidHz = moment / safeTotal;
  let spread = 0;
  for (let k = 0; k < p.length; k++) {
    const hz = k * binHz;
    if (hz > top) break;
    spread += p[k] * (hz - centroidHz) * (hz - centroidHz);
  }
  const bandPower = MEASURE_BANDS.map(([lo, hi]) => {
    let s = 0;
    for (let k = Math.ceil(lo / binHz); k * binHz < Math.min(hi, top) && k < p.length; k++) s += p[k];
    return s;
  });
  const bandsDb = bandPower.map(s => Math.max(BAND_FLOOR_DB, 10 * Math.log10(Math.max(s, 1e-30) / safeTotal)));

  // Tilt: least squares of density (dB per Hz) against log2 of the band centre, above 500 Hz.
  const xs: number[] = [];
  const ys: number[] = [];
  MEASURE_BANDS.forEach(([lo, hi], b) => {
    if (lo < 500 || lo >= top) return;
    const width = Math.min(hi, top) - lo;
    xs.push(Math.log2((lo + Math.min(hi, top)) / 2));
    ys.push(10 * Math.log10(Math.max(bandPower[b], 1e-30) / width));
  });
  const mx = xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  const my = ys.reduce((a, b) => a + b, 0) / Math.max(1, ys.length);
  let num = 0;
  let den = 0;
  xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); den += (x - mx) * (x - mx); });
  return { bandsDb, centroidHz, spreadHz: Math.sqrt(spread / safeTotal), tiltDbPerOct: den > 0 ? num / den : 0 };
}

/**
 * Distance between two spectra: band-profile RMS difference (dB) plus centroid distance
 * (6 per octave) plus a little tilt. Used as the fitting cost.
 */
export function spectrumDistance(a: SpectrumFeatures, b: SpectrumFeatures): number {
  let s = 0;
  for (let i = 0; i < a.bandsDb.length; i++) s += (a.bandsDb[i] - b.bandsDb[i]) ** 2;
  const bands = Math.sqrt(s / a.bandsDb.length);
  const centroid = Math.abs(Math.log2(Math.max(1, a.centroidHz) / Math.max(1, b.centroidHz)));
  return bands + 6 * centroid + 0.3 * Math.abs(a.tiltDbPerOct - b.tiltDbPerOct);
}

export function rmsOf(x: Float32Array): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, x.length));
}

export interface CvSegmentation {
  /** First audible sample: closure voice bar, burst, frication or murmur. */
  onset: number;
  /** Release transient of stops and affricates; null for fricatives and sonorants. */
  burst: number | null;
  /** The consonant's audible part that the noise/voicing segments model: burst (or onset) to vowel. */
  noiseStart: number;
  noiseEnd: number;
  vowelStart: number;
  vowelEnd: number;
}

export interface ConsonantMeasurement {
  sampleRate: number;
  family: ConsonantFamily;
  segmentation: CvSegmentation;
  /** Closure is only measurable when it is voiced (voice bar); a silent closure merges with the lead silence. */
  closureMs: number | null;
  /** Burst (or onset) to vowel: VOT for stops, frication length for fricatives, murmur for sonorants. */
  noiseMs: number;
  /** RMS of the noise part relative to the steady vowel, dB. */
  levelDb: number;
  /** Steady vowel RMS, dBFS. */
  vowelRmsDb: number;
  f0: number | null;
  /** Spectrum of the noise part (the 10 ms burst excluded for stops). */
  body: SpectrumFeatures;
  /** First 10 ms after the release; null without a burst. */
  burstSpectrum: SpectrumFeatures | null;
  /** 5 ms RMS frames from onset to vowel start, dB relative to the vowel. */
  envelopeDb: number[];
  /** The recording (mono), kept for re-measuring windows during fitting and for A/B playback. */
  samples: Float32Array;
}

const HOP_MS = 5;

/** Normalized autocorrelation peak for pitches 70-500 Hz on a 4x decimated signal; ~1 for periodic frames. */
function periodicity(dec: Float32Array, decRate: number, start: number, length: number): number {
  const end = Math.min(dec.length, start + length);
  const minLag = Math.floor(decRate / 500);
  const maxLag = Math.ceil(decRate / 70);
  if (end - start < maxLag * 2) return 0;
  let best = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let num = 0;
    let e1 = 0;
    let e2 = 0;
    for (let i = start; i + lag < end; i++) {
      num += dec[i] * dec[i + lag];
      e1 += dec[i] * dec[i];
      e2 += dec[i + lag] * dec[i + lag];
    }
    if (e1 > 0 && e2 > 0) best = Math.max(best, num / Math.sqrt(e1 * e2));
  }
  return best;
}

/**
 * YIN pitch (cumulative-mean-normalized difference) on the decimated signal, 70-500 Hz.
 * Plain autocorrelation peaks can lock onto a strong F1 in clean vowels; YIN does not.
 */
function yinPitch(dec: Float32Array, decRate: number): number | null {
  const minLag = Math.floor(decRate / 500);
  const maxLag = Math.ceil(decRate / 70);
  const n = Math.min(dec.length - maxLag, Math.round(decRate * 0.08));
  if (n < maxLag) return null;
  const d = new Float64Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i < n; i++) {
      const v = dec[i] - dec[i + lag];
      s += v * v;
    }
    d[lag] = s;
  }
  let running = 0;
  let best = -1;
  let bestValue = Infinity;
  let dip = false;
  for (let lag = 1; lag <= maxLag; lag++) {
    running += d[lag];
    const cmnd = running > 0 ? (d[lag] * lag) / running : 1;
    if (lag < minLag) continue;
    if (cmnd < 0.15) {
      // Walk to the bottom of this dip.
      let l = lag;
      let v = cmnd;
      let r = running;
      while (l + 1 <= maxLag) {
        r += d[l + 1];
        const next = r > 0 ? (d[l + 1] * (l + 1)) / r : 1;
        if (next >= v) break;
        v = next;
        l++;
      }
      best = l;
      dip = true;
      break;
    }
    if (cmnd < bestValue) { bestValue = cmnd; best = lag; }
  }
  // No clear dip: accept the deepest point only if it is still fairly periodic.
  if (best < 0 || (!dip && bestValue > 0.35)) return null;
  return decRate / best;
}

const STOP_LIKE: ConsonantFamily[] = ['voiceless-stop', 'voiced-stop', 'affricate'];

export function measureCv(samples: Float32Array, sampleRate: number, family: ConsonantFamily): ConsonantMeasurement {
  const hop = Math.max(1, Math.round((HOP_MS / 1000) * sampleRate));
  const frames = Math.max(1, Math.floor(samples.length / hop));
  const rms = new Float64Array(frames);
  const emph = new Float64Array(frames);
  const low = new Float64Array(frames);
  // Below 1 kHz: where vowels (F1) are strong and fricatives, bursts and aspiration are weak.
  const lp = [new BiquadFilter(createBiquadCoefficients('lowpass', 1000, 0.5412, sampleRate)), new BiquadFilter(createBiquadCoefficients('lowpass', 1000, 1.3066, sampleRate))];
  for (let f = 0; f < frames; f++) {
    let s = 0;
    let e = 0;
    let l = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) {
      s += samples[i] * samples[i];
      const d = samples[i] - (i > 0 ? 0.95 * samples[i - 1] : 0);
      e += d * d;
      const y = lp[1].process(lp[0].process(samples[i]));
      l += y * y;
    }
    rms[f] = Math.sqrt(s / hop);
    emph[f] = Math.sqrt(e / hop);
    low[f] = Math.sqrt(l / hop);
  }

  // Low-passed, 4x decimated copy for the periodicity check.
  const decim = 4;
  const decRate = sampleRate / decim;
  const dec = new Float32Array(Math.floor(samples.length / decim));
  for (let i = 0; i < dec.length; i++) {
    let s = 0;
    for (let j = 0; j < decim; j++) s += samples[i * decim + j];
    dec[i] = s / decim;
  }
  const decHop = hop / decim;
  const decWin = Math.round(0.03 * decRate);
  const voiced = new Uint8Array(frames);
  const maxRms = Math.max(1e-9, ...rms);
  for (let f = 0; f < frames; f++) {
    if (rms[f] < maxRms * 0.01) continue;
    voiced[f] = periodicity(dec, decRate, Math.round(f * decHop), decWin) >= 0.6 ? 1 : 0;
  }

  // Noise floor from the quietest frames; audible = 12 dB above it and within 50 dB of the peak.
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const threshold = Math.max(floor * 4, maxRms * Math.pow(10, -50 / 20));
  let onsetF = 0;
  while (onsetF < frames - 1 && !(rms[onsetF] > threshold && rms[onsetF + 1] > threshold)) onsetF++;

  // The vowel: the longest voiced run (one-frame gaps allowed).
  let runStart = -1;
  let bestStart = onsetF;
  let bestEnd = frames;
  let bestLen = 0;
  let gap = 0;
  for (let f = onsetF; f <= frames; f++) {
    const v = f < frames && voiced[f] === 1 && rms[f] > threshold;
    if (v) {
      if (runStart < 0) runStart = f;
      gap = 0;
    } else if (runStart >= 0) {
      gap++;
      if (gap > 1 || f === frames) {
        const end = f - gap + 1;
        if (end - runStart > bestLen) { bestLen = end - runStart; bestStart = runStart; bestEnd = end; }
        runStart = -1;
        gap = 0;
      }
    }
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
  const steadyFrom = Math.min(bestEnd - 1, bestStart + Math.round(50 / HOP_MS));
  const steadyTo = Math.min(bestEnd, bestStart + Math.round(200 / HOP_MS));
  const vowelRef = median(Array.from(rms.subarray(steadyFrom, Math.max(steadyFrom + 1, steadyTo))));
  const vowelEmph = median(Array.from(emph.subarray(steadyFrom, Math.max(steadyFrom + 1, steadyTo))));
  const vowelLow = median(Array.from(low.subarray(steadyFrom, Math.max(steadyFrom + 1, steadyTo))));

  // Vowel start: sonorants are voiced too, so their boundary is where the upper spectrum comes
  // in (pre-emphasised level within 6 dB of the vowel's); others start where voiced low-band
  // energy reaches the vowel's (frication tails and aspiration have little below 1 kHz).
  let vowelF = bestStart;
  if (family === 'sonorant') {
    vowelF = onsetF;
    while (vowelF < bestEnd - 1 && emph[vowelF] < vowelEmph * Math.pow(10, -6 / 20)) vowelF++;
  } else {
    vowelF = onsetF;
    while (vowelF < bestEnd - 1 && !(voiced[vowelF] && low[vowelF] >= vowelLow * Math.pow(10, -8 / 20))) vowelF++;
  }
  vowelF = Math.max(vowelF, onsetF + 1);

  // Burst: the biggest frame-to-frame jump of high-frequency (pre-emphasised) level before the
  // vowel; a voice bar's onset is low-frequency and does not count.
  let burstF: number | null = null;
  if (STOP_LIKE.includes(family)) {
    const maxEmph = Math.max(1e-9, ...emph);
    const emphFloor = maxEmph * Math.pow(10, -45 / 20);
    let bestJump = -Infinity;
    for (let f = onsetF; f < vowelF; f++) {
      const jump = Math.max(emph[f], emphFloor) / Math.max(f > 0 ? emph[f - 1] : 0, emphFloor);
      if (jump > bestJump) { bestJump = jump; burstF = f; }
    }
  }
  // Refine the burst to the first sample above 30% of the local peak.
  let burst: number | null = null;
  if (burstF !== null) {
    const from = Math.max(0, (burstF - 1) * hop);
    const to = Math.min(samples.length, (burstF + 2) * hop);
    let peak = 0;
    for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(samples[i]));
    burst = from;
    while (burst < to - 1 && Math.abs(samples[burst]) < peak * 0.3) burst++;
  }

  const onset = onsetF * hop;
  const vowelStart = vowelF * hop;
  const vowelEnd = Math.min(samples.length, bestEnd * hop);
  const noiseStart = burst ?? onset;
  const noiseEnd = Math.max(noiseStart + 1, vowelStart);
  const ms = (n: number) => (n / sampleRate) * 1000;

  // Voiced closure: audible energy before the release, almost all of it below 1 kHz (voice bar).
  let closureMs: number | null = null;
  if (burst !== null && burstF !== null && burstF - onsetF >= 2) {
    let lowShare = 0;
    for (let f = onsetF; f < burstF; f++) lowShare += low[f] / Math.max(rms[f], 1e-12);
    if (lowShare / (burstF - onsetF) >= 0.7) closureMs = ms(burst - onset);
  }

  const vowelSteady = samples.subarray(steadyFrom * hop, Math.max(steadyFrom * hop + hop, steadyTo * hop));
  const vowelRms = Math.max(1e-9, rmsOf(vowelSteady));
  const region = samples.subarray(noiseStart, noiseEnd);
  const burstLen = Math.round(0.01 * sampleRate);
  const body = burst !== null && noiseEnd - noiseStart > burstLen * 2 ? samples.subarray(noiseStart + burstLen, noiseEnd) : region;
  const envelopeDb: number[] = [];
  for (let f = onsetF; f < vowelF; f++) envelopeDb.push(20 * Math.log10(Math.max(rms[f], 1e-9) / vowelRms));

  return {
    sampleRate,
    family,
    segmentation: { onset, burst, noiseStart, noiseEnd, vowelStart, vowelEnd },
    closureMs,
    noiseMs: ms(noiseEnd - noiseStart),
    levelDb: 20 * Math.log10(Math.max(rmsOf(region), 1e-9) / vowelRms),
    vowelRmsDb: 20 * Math.log10(vowelRms),
    f0: yinPitch(dec.subarray(Math.floor((steadyFrom * hop) / decim)), decRate),
    body: spectrumFeatures(body, sampleRate),
    burstSpectrum: burst !== null ? spectrumFeatures(samples.subarray(burst, Math.min(noiseEnd, burst + burstLen)), sampleRate) : null,
    envelopeDb,
    samples,
  };
}
