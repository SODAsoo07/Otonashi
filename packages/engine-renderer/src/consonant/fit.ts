import { rmsOf, spectrumDistance, spectrumFeatures, type ConsonantMeasurement, type SpectrumFeatures } from './measure.js';
import { renderConsonant } from './render.js';
import { sanitizeConsonantSpec } from './custom.js';
import type { BurstSegment, ConsonantSegment, ConsonantSpec, FricationSegment, ResonatorGains, VoicingSegment, VowelLinkedHz } from './types.js';
import { JAPANESE_VOWEL_FORMANTS, type JapaneseVowel } from './vowels.js';

/**
 * M3 fitting: turn measurements of recorded CVs into segment-model parameters.
 * Durations and levels are read off the recordings directly; spectral parameters (burst shape
 * and peak, resonator gains, filter corners, sonorant formants) are found by coordinate search
 * over a grid, minimizing the spectrum distance to every reference at once. A consonant fitted
 * on か, き, く, け, こ together keeps its vowel-linked frequencies valid for all five vowels.
 */
export interface FitReference {
  measurement: ConsonantMeasurement;
  vowel: JapaneseVowel;
}

export interface FitOptions {
  seed?: number;
  /** Coordinate-search passes over all parameters (each pass tries every grid value once). */
  maxPasses?: number;
}

export interface FitComparison {
  vowel: JapaneseVowel;
  reference: SpectrumFeatures;
  initial: SpectrumFeatures;
  fitted: SpectrumFeatures;
}

export interface FitResult {
  spec: ConsonantSpec;
  /** Spectrum cost of the template as given, after timing/levels, and after the search. */
  initialCost: number;
  timedCost: number;
  cost: number;
  evaluations: number;
  /** Body spectra per reference, for the overlay. */
  comparisons: FitComparison[];
}

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const clampLevel = (db: number) => Math.max(-45, Math.min(6, Math.round(db * 2) / 2));
const msToSamples = (ms: number, sr: number) => Math.max(1, Math.round((ms / 1000) * sr));

/** Indices of the segments that make up the "body" (what follows the burst; closures excluded). */
function layout(spec: ConsonantSpec): { burst: number | null; body: number[] } {
  const burst = spec.segments.findIndex(s => s.kind === 'burst');
  const body = spec.segments.map((s, i) => i).filter(i => spec.segments[i].kind !== 'closure' && spec.segments[i].kind !== 'burst');
  return { burst: burst >= 0 ? burst : null, body };
}

/** Durations from the recordings: burst kept, the rest of the noise part split to the body segments. */
function applyTiming(spec: ConsonantSpec, refs: FitReference[]): void {
  const noiseMs = mean(refs.map(r => r.measurement.noiseMs));
  const closures = refs.map(r => r.measurement.closureMs).filter((v): v is number => v !== null);
  const { burst, body } = layout(spec);
  const closure = spec.segments.find(s => s.kind === 'closure');
  if (closure && closure.kind === 'closure' && closure.voiceBar && closures.length) closure.durationMs = Math.round(mean(closures));
  let rest = noiseMs;
  if (burst !== null) {
    const seg = spec.segments[burst];
    seg.durationMs = Math.max(3, Math.min(seg.durationMs, Math.round(noiseMs / 3)));
    rest -= seg.durationMs;
  }
  // Share what is left between the body segments in their template proportions.
  const total = body.reduce((a, i) => a + spec.segments[i].durationMs, 0) || 1;
  for (const i of body) spec.segments[i].durationMs = Math.max(5, Math.round((rest * spec.segments[i].durationMs) / total));
}

/** Each segment's level = the recording's RMS over the same window, relative to its vowel. */
function applyLevels(spec: ConsonantSpec, refs: FitReference[]): void {
  const perSegment: number[][] = spec.segments.map(() => []);
  for (const { measurement: m } of refs) {
    const sr = m.sampleRate;
    const vowelRms = Math.pow(10, m.vowelRmsDb / 20);
    const { onset, noiseStart, noiseEnd } = m.segmentation;
    let cursor = noiseStart;
    spec.segments.forEach((seg, i) => {
      let from: number;
      let to: number;
      if (seg.kind === 'closure') {
        from = Math.max(onset, noiseStart - msToSamples(seg.durationMs, sr));
        to = noiseStart;
      } else {
        from = cursor;
        to = i === spec.segments.length - 1 ? noiseEnd : Math.min(noiseEnd, cursor + msToSamples(seg.durationMs, sr));
        cursor = to;
      }
      if (to - from < 8) return;
      perSegment[i].push(20 * Math.log10(Math.max(rmsOf(m.samples.subarray(from, to)), 1e-9) / vowelRms));
    });
  }
  spec.segments.forEach((seg, i) => {
    if (seg.kind === 'closure' && !seg.voiceBar) return;
    if (perSegment[i].length) seg.levelDb = clampLevel(mean(perSegment[i]));
  });
}

/** The reference's burst and body windows, sized like the spec's segments. */
function referenceWindows(m: ConsonantMeasurement, spec: ConsonantSpec): { burst: Float32Array | null; body: Float32Array } {
  const { burst } = layout(spec);
  const { noiseStart, noiseEnd } = m.segmentation;
  if (burst === null || m.segmentation.burst === null) return { burst: null, body: m.samples.subarray(noiseStart, noiseEnd) };
  const n = Math.min(noiseEnd - noiseStart - 8, msToSamples(spec.segments[burst].durationMs, m.sampleRate));
  return { burst: m.samples.subarray(noiseStart, noiseStart + n), body: m.samples.subarray(noiseStart + n, noiseEnd) };
}

interface Evaluated {
  cost: number;
  bodies: SpectrumFeatures[];
}

interface Param {
  options: unknown[];
  get: (spec: ConsonantSpec) => unknown;
  set: (spec: ConsonantSpec, value: unknown) => void;
}

const GAIN_OPTIONS = [null, -30, -24, -18, -12, -6, 0];
const PEAK_OPTIONS: VowelLinkedHz[] = ['f2', 'f3', 'f2f3', 800, 1000, 1200, 1500, 2000, 2500, 3000, 3500, 4000, 5000, 6000];
const range = (from: number, to: number, step: number) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

/** The searchable parameters of a spec, by segment kind. */
function searchSpace(spec: ConsonantSpec): Param[] {
  const params: Param[] = [];
  spec.segments.forEach((seg, i) => {
    const field = <S extends ConsonantSegment, K extends keyof S>(key: K, options: unknown[]): Param => ({
      options,
      get: s => (s.segments[i] as S)[key],
      set: (s, v) => { (s.segments[i] as S)[key] = v as S[K]; },
    });
    if (seg.kind === 'burst') {
      params.push(field<BurstSegment, 'shape'>('shape', ['compact', 'diffuse-rising', 'diffuse-falling']));
      params.push(field<BurstSegment, 'peakHz'>('peakHz', PEAK_OPTIONS));
      params.push(field<BurstSegment, 'lowpassHz'>('lowpassHz', [0, 4000, 6000, 8000, 10000]));
    } else if (seg.kind === 'frication') {
      params.push(field<FricationSegment, 'highpassHz'>('highpassHz', [0, 300, 600, 1000, 1500, 1800, 2500, 3000, 3500, 4000, 5000]));
      params.push(field<FricationSegment, 'lowpassHz'>('lowpassHz', [0, 6000, 8000, 10000, 12000]));
      for (const key of ['a2', 'a3', 'a4', 'a5', 'a6', 'ab'] as Array<keyof ResonatorGains>) {
        params.push({
          options: GAIN_OPTIONS,
          get: s => (s.segments[i] as FricationSegment).gains[key],
          set: (s, v) => { (s.segments[i] as FricationSegment).gains[key] = v as number | null; },
        });
      }
      params.push(field<FricationSegment, 'r5Hz'>('r5Hz', range(3500, 6000, 500)));
      params.push(field<FricationSegment, 'r6Hz'>('r6Hz', range(5500, 9000, 500)));
    } else if (seg.kind === 'voicing' && Array.isArray(seg.formants)) {
      // F2 and F3 trade off against each other, so they are searched as pairs (F3 above F2).
      const formants = (s: ConsonantSpec) => (s.segments[i] as VoicingSegment).formants as [number, number, number];
      params.push({
        options: range(200, 500, 50),
        get: s => formants(s)[0],
        set: (s, v) => { formants(s)[0] = v as number; },
      });
      const pairs = range(700, 2500, 100).flatMap(f2 => range(1800, 3400, 100).filter(f3 => f3 >= f2 + 300).map(f3 => [f2, f3]));
      params.push({
        options: pairs,
        get: s => [formants(s)[1], formants(s)[2]],
        set: (s, v) => { const [f2, f3] = v as number[]; formants(s)[1] = f2; formants(s)[2] = f3; },
      });
    }
  });
  return params;
}

export function fitConsonant(template: ConsonantSpec, refs: FitReference[], options: FitOptions = {}): FitResult {
  if (!refs.length) throw new Error('fitConsonant needs at least one reference');
  const seed = options.seed ?? 1;
  const maxPasses = options.maxPasses ?? 3;
  let evaluations = 0;

  const targets = refs.map(r => {
    const w = (spec: ConsonantSpec) => referenceWindows(r.measurement, spec);
    return { ref: r, windows: w };
  });

  const evaluate = (spec: ConsonantSpec): Evaluated => {
    evaluations++;
    const { burst, body } = layout(spec);
    let cost = 0;
    const bodies: SpectrumFeatures[] = [];
    for (const { ref, windows } of targets) {
      const m = ref.measurement;
      const r = renderConsonant(spec, {
        sampleRate: m.sampleRate, vowel: JAPANESE_VOWEL_FORMANTS[ref.vowel], f0: m.f0 ?? 150, vowelRmsDb: -20, seed,
      });
      const segs = r.segments;
      const bodyFrom = body.length ? segs[body[0]].startSample : 0;
      const bodyTo = body.length ? segs[body[body.length - 1]].endSample : r.samples.length;
      const candidateBody = spectrumFeatures(r.samples.subarray(bodyFrom, bodyTo), m.sampleRate);
      const w = windows(spec);
      bodies.push(candidateBody);
      cost += spectrumDistance(candidateBody, spectrumFeatures(w.body, m.sampleRate));
      if (burst !== null && w.burst) {
        const b = segs[burst];
        cost += 0.5 * spectrumDistance(spectrumFeatures(r.samples.subarray(b.startSample, b.endSample), m.sampleRate), spectrumFeatures(w.burst, m.sampleRate));
      }
    }
    return { cost: cost / targets.length, bodies };
  };

  const initial = evaluate(clone(template));
  const spec = clone(template);
  applyTiming(spec, refs);
  applyLevels(spec, refs);
  const timed = evaluate(spec);

  let best = timed;
  const params = searchSpace(spec);
  for (let pass = 0; pass < maxPasses; pass++) {
    let improved = false;
    for (const p of params) {
      const current = p.get(spec);
      let bestValue = current;
      for (const option of p.options) {
        if (JSON.stringify(option) === JSON.stringify(current)) continue;
        p.set(spec, option);
        const e = evaluate(spec);
        if (e.cost < best.cost - 1e-6) { best = e; bestValue = option; improved = true; }
      }
      p.set(spec, bestValue);
    }
    if (!improved) break;
  }
  // Spectral changes (filters, gains) do not move segment RMS, which the renderer normalizes,
  // but the burst window may have changed; read the levels once more.
  applyLevels(spec, refs);

  const comparisons = targets.map(({ ref, windows }, k) => ({
    vowel: ref.vowel,
    reference: spectrumFeatures(windows(spec).body, ref.measurement.sampleRate),
    initial: initial.bodies[k],
    fitted: best.bodies[k],
  }));
  return { spec, initialCost: initial.cost, timedCost: timed.cost, cost: best.cost, evaluations, comparisons };
}

/**
 * A/B "B" side: the fitted consonant spliced onto the recording's own vowel, so only the
 * consonant differs from the original. The consonant ends where the recorded vowel starts.
 */
export function spliceOntoReference(spec: ConsonantSpec, m: ConsonantMeasurement, vowel: JapaneseVowel, seed = 1): Float32Array {
  const sr = m.sampleRate;
  const r = renderConsonant(spec, { sampleRate: sr, vowel: JAPANESE_VOWEL_FORMANTS[vowel], f0: m.f0 ?? 150, vowelRmsDb: m.vowelRmsDb, seed });
  const { vowelStart } = m.segmentation;
  const lead = Math.max(0, r.samples.length - vowelStart);
  const out = new Float32Array(lead + m.samples.length);
  const fade = Math.round(0.005 * sr);
  const consStart = lead + vowelStart - r.samples.length;
  for (let i = 0; i < r.samples.length; i++) out[consStart + i] = r.samples[i];
  for (let i = vowelStart - fade; i < m.samples.length; i++) {
    if (i < 0) continue;
    const g = i < vowelStart ? (i - (vowelStart - fade)) / fade : 1;
    out[lead + i] += m.samples[i] * g;
  }
  return out;
}

/** A shareable set of fitted consonants. */
export interface ConsonantPresetPack {
  schema: 'otonashi-consonant-presets-1';
  /** Free text: whose recordings, when. */
  source: string;
  consonants: ConsonantSpec[];
}

export function sanitizePresetPack(value: unknown): ConsonantPresetPack | null {
  if (!value || typeof value !== 'object') return null;
  const p = value as Partial<ConsonantPresetPack>;
  if (p.schema !== 'otonashi-consonant-presets-1' || !Array.isArray(p.consonants)) return null;
  // Every spec is rebuilt field by field (custom consonants included), so a bad file can't break rendering.
  const consonants = p.consonants.map(sanitizeConsonantSpec).filter((c): c is ConsonantSpec => c !== null);
  return { schema: 'otonashi-consonant-presets-1', source: typeof p.source === 'string' ? p.source : '', consonants };
}
