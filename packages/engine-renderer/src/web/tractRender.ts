import { renderConsonant } from '../consonant/render.js';
import type { ConsonantSpec, VowelFormants } from '../consonant/types.js';
import { generateNoise, type NoiseColor } from '../noise.js';
import { createPrng, type Prng } from '../oscillator.js';
import { connectEqChain, sumInto, type EqBandParams } from './types.js';

/** Articulator positions, each 0..1 (the tract visualizer's state). */
export interface TractShape {
  x: number;
  y: number;
  lips: number;
  lipLen: number;
  throat: number;
  nasal: number;
}

/** One automation sample of the timeline, already resolved (consonant overlays blended in). */
export interface TractFrame {
  tract: TractShape;
  /** Formant scale from the gender track. */
  gender: number;
  /** Breath noise gain, final (track value x breath gain x intensity scale, 0 when breath is off). */
  breath: number;
  /** Master gain track value (the renderer scales it by 0.25 for filter headroom). */
  gain: number;
}

export interface TractConsonantSegment {
  /** Seconds. */
  start: number;
  end: number;
  /** Band-pass center and bandwidth, Hz. */
  freq: number;
  bw: number;
  /** Peak gain (clamped at 0). */
  gain: number;
  /** Seconds; each is capped at 40% of the segment. */
  attack: number;
  release: number;
  /** Key into `TractRenderSources.consonantBuffers`; generated white noise when absent. */
  sourceName?: string;
}

/**
 * A consonant from the segment renderer (M1) placed on the timeline span [start, end] (seconds).
 * Onsets end at `end` and lead into the vowel there (compressed if the span is shorter);
 * codas start at `start` and are stretched to fill the span. The tract output is ducked under
 * the consonant so closures are silent and the consonant replaces the vowel.
 */
export interface TractSpecConsonant {
  start: number;
  end: number;
  role: 'onset' | 'coda';
  spec: ConsonantSpec;
  /** Linear gain on top of the spec's levels (the consonant-volume track). */
  gain: number;
}

export type TractSourceSpec =
  | { kind: 'blend'; blend: { sawtooth: number; sine: number; square: number; noise: number } }
  | { kind: 'file'; loop: boolean }
  | { kind: 'sawtooth' };

/** The tract tab's timeline render. JSON-serializable. */
export interface TractRenderParams {
  sampleRate: number;
  durationSec: number;
  source: TractSourceSpec;
  noiseColor: NoiseColor;
  /** Breath noise from a file (`TractRenderSources.noiseBuffer`) instead of generated noise. */
  noiseFile: { loop: boolean } | null;
  /** Evenly spaced over the duration, first at 0 and last at the end (61 in the tab). */
  frames: TractFrame[];
  /** Evenly spaced pitch in Hz for the oscillators (101 in the tab); null leaves the default 440 Hz. */
  pitchCurve: number[] | null;
  /** Formant peak strength (1 = 12/12/10 dB). */
  intensity: number;
  fadeOutSec: number;
  /** Band-pass noise consonants (custom consonants with their own noise files). */
  consonantSegments: TractConsonantSegment[];
  /** Segment-renderer consonants; levels are set against the rendered vowel, so this renders twice. */
  specConsonants?: TractSpecConsonant[];
  eqBands: EqBandParams[];
  seed: number;
}

export interface TractRenderSources {
  sourceBuffer?: AudioBuffer;
  noiseBuffer?: AudioBuffer;
  consonantBuffers?: Record<string, AudioBuffer>;
}

const BLEND_ORDER = ['sawtooth', 'sine', 'square', 'noise'] as const;

function noiseBuffer(ctx: BaseAudioContext, length: number, color: NoiseColor, prng: Prng): AudioBuffer {
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  buffer.copyToChannel(generateNoise(length, color, prng), 0);
  return buffer;
}

/** F1-F3 of a tract shape, the same mapping the renderer's formant filters follow. */
export function tractFormants(tract: TractShape, gender: number): [number, number, number] {
  const lF = 1.0 - tract.lipLen * 0.3;
  const lipF = 0.5 + tract.lips * 0.5;
  return [
    Math.max(50, 200 + (1 - tract.y) * 600 - tract.throat * 50) * lF * lipF * gender,
    (800 + tract.x * 1400) * lF * lipF * gender,
    (2000 + tract.lips * 1500) * lF * gender,
  ];
}

const UPPER_FORMANTS = { f4: 3500, f5: 4500, b1: 80, b2: 100, b3: 150, b4: 250, b5: 300 };

function frameAt(p: TractRenderParams, timeSec: number): TractFrame {
  const steps = Math.max(1, p.frames.length - 1);
  const i = Math.round(Math.max(0, Math.min(1, timeSec / Math.max(1e-6, p.durationSec))) * steps);
  return p.frames[Math.min(p.frames.length - 1, i)];
}

function pitchAt(p: TractRenderParams, timeSec: number): number {
  if (!p.pitchCurve || p.pitchCurve.length < 2) return 440;
  const pos = Math.max(0, Math.min(1, timeSec / Math.max(1e-6, p.durationSec))) * (p.pitchCurve.length - 1);
  const i = Math.floor(pos);
  const next = p.pitchCurve[Math.min(p.pitchCurve.length - 1, i + 1)];
  return p.pitchCurve[i] + (next - p.pitchCurve[i]) * (pos - i);
}

/** Mean power (dBFS) of the 10 ms frames within 20 dB of the loudest: the vowel's working level. */
function voicedRmsDb(samples: Float32Array, sampleRate: number): number {
  const hop = Math.max(1, Math.round(sampleRate * 0.01));
  const powers: number[] = [];
  for (let i = 0; i + hop <= samples.length; i += hop) {
    let sum = 0;
    for (let j = i; j < i + hop; j++) sum += samples[j] * samples[j];
    powers.push(sum / hop);
  }
  const max = Math.max(0, ...powers);
  if (max <= 0) return -60;
  const loud = powers.filter(pw => pw >= max / 100);
  return 10 * Math.log10(loud.reduce((a, b) => a + b, 0) / loud.length);
}

interface PlacedConsonant {
  samples: Float32Array;
  startSec: number;
  duck: [number, number];
}

function placeConsonants(p: TractRenderParams, vowelRmsDb: number): PlacedConsonant[] {
  return (p.specConsonants ?? []).map((c, index) => {
    const span = Math.max(0.001, c.end - c.start);
    const naturalSec = c.spec.segments.reduce((a, s) => a + s.durationMs, 0) / 1000;
    const scale = c.role === 'coda' ? span / naturalSec : Math.min(1, span / naturalSec);
    const spec: ConsonantSpec = { ...c.spec, segments: c.spec.segments.map(s => ({ ...s, durationMs: s.durationMs * scale })) };
    const startSec = c.role === 'coda' ? c.start : Math.max(0, c.end - naturalSec * scale);
    // Onsets take the vowel they lead into; codas the vowel they close.
    const anchor = frameAt(p, c.role === 'coda' ? c.start : c.end);
    const [f1, f2, f3] = tractFormants(anchor.tract, anchor.gender);
    const vowel: VowelFormants = { f1, f2, f3, ...UPPER_FORMANTS };
    const gainDb = 20 * Math.log10(Math.max(1e-4, c.gain));
    const rendered = renderConsonant(spec, {
      sampleRate: p.sampleRate,
      vowel,
      f0: pitchAt(p, (startSec + c.end) / 2),
      vowelRmsDb: vowelRmsDb + gainDb,
      seed: (p.seed + 1009 * (index + 1)) >>> 0,
    });
    return { samples: rendered.samples, startSec, duck: [startSec, startSec + rendered.samples.length / p.sampleRate] };
  });
}

export async function renderTract(p: TractRenderParams, sources: TractRenderSources = {}): Promise<AudioBuffer> {
  if (!p.specConsonants || p.specConsonants.length === 0) return renderTractGraph(p, sources, []);
  const vowelOnly = await renderTractGraph(p, sources, []);
  const placed = placeConsonants(p, voicedRmsDb(vowelOnly.getChannelData(0), p.sampleRate));
  return renderTractGraph(p, sources, placed);
}

async function renderTractGraph(p: TractRenderParams, sources: TractRenderSources, placed: PlacedConsonant[]): Promise<AudioBuffer> {
  const sr = p.sampleRate;
  const dur = p.durationSec;
  const len = Math.max(1, Math.floor(sr * dur));
  const offline = new OfflineAudioContext(1, len, sr);
  // One stream, consumed in a fixed order: blend noise, breath noise, then consonant segments.
  const prng = createPrng(p.seed);

  let sNode: AudioNode;
  const sourceNodes: AudioScheduledSourceNode[] = [];
  const pitchOscillators: OscillatorNode[] = [];
  if (p.source.kind === 'file' && sources.sourceBuffer) {
    const b = offline.createBufferSource();
    b.buffer = sources.sourceBuffer;
    b.loop = p.source.loop;
    sNode = b;
    sourceNodes.push(b);
  } else if (p.source.kind !== 'blend') {
    const osc = offline.createOscillator();
    osc.type = 'sawtooth';
    sNode = osc;
    sourceNodes.push(osc);
    pitchOscillators.push(osc);
  } else {
    const blend = p.source.blend;
    const blendBus = offline.createGain();
    blendBus.gain.value = 1;
    const blendNoise = noiseBuffer(offline, len, p.noiseColor, prng);
    const weighted: AudioNode[] = [];
    for (const w of BLEND_ORDER) {
      const weight = blend[w];
      if (weight <= 0.0001) continue;
      const wg = offline.createGain();
      wg.gain.value = weight;
      if (w === 'noise') {
        const noiseSrc = offline.createBufferSource();
        noiseSrc.buffer = blendNoise;
        noiseSrc.loop = true;
        noiseSrc.connect(wg);
        sourceNodes.push(noiseSrc);
      } else {
        const osc = offline.createOscillator();
        osc.type = w;
        osc.connect(wg);
        sourceNodes.push(osc);
        pitchOscillators.push(osc);
      }
      weighted.push(wg);
    }
    sumInto(offline, weighted, blendBus);
    sNode = blendBus;
  }

  if (pitchOscillators.length > 0 && p.pitchCurve && p.pitchCurve.length > 1) {
    const steps = p.pitchCurve.length - 1;
    p.pitchCurve.forEach((hz, i) => {
      pitchOscillators.forEach(osc => osc.frequency.linearRampToValueAtTime(hz, (i / steps) * dur));
    });
  }

  const nNode = offline.createBufferSource();
  if (p.noiseFile && sources.noiseBuffer) {
    nNode.buffer = sources.noiseBuffer;
    nNode.loop = p.noiseFile.loop;
  } else {
    nNode.buffer = noiseBuffer(offline, len, p.noiseColor, prng);
    nNode.loop = true;
  }

  const nG = offline.createGain();
  const mG = offline.createGain();
  const fG = offline.createGain();

  const steps = Math.max(1, p.frames.length - 1);
  p.frames.forEach((frame, i) => {
    // Scaled by 0.25 to keep headroom for the resonant filters.
    mG.gain.linearRampToValueAtTime(frame.gain * 0.25, (i / steps) * dur);
  });

  const startFade = Math.max(0, dur - p.fadeOutSec);
  fG.gain.setValueAtTime(1, 0);
  fG.gain.setValueAtTime(1, startFade);
  fG.gain.linearRampToValueAtTime(0, dur);

  const f1 = offline.createBiquadFilter(), f2 = offline.createBiquadFilter(), f3 = offline.createBiquadFilter(), nasF = offline.createBiquadFilter();
  f1.type = 'peaking'; f1.Q.value = 4; f1.gain.value = 12 * p.intensity;
  f2.type = 'peaking'; f2.Q.value = 4; f2.gain.value = 12 * p.intensity;
  f3.type = 'peaking'; f3.Q.value = 4; f3.gain.value = 10 * p.intensity;
  nasF.type = 'lowpass';

  p.frames.forEach((frame, i) => {
    const time = (i / steps) * dur;
    const { tract, gender: g } = frame;
    const [hz1, hz2, hz3] = tractFormants(tract, g);
    f1.frequency.linearRampToValueAtTime(hz1, time);
    f2.frequency.linearRampToValueAtTime(hz2, time);
    f3.frequency.linearRampToValueAtTime(hz3, time);
    nasF.frequency.linearRampToValueAtTime(Math.max(400, 10000 - tract.nasal * 9000) * g, time);
    nG.gain.linearRampToValueAtTime(frame.breath, time);
  });

  const masterInputs: AudioNode[] = [];
  for (const seg of p.consonantSegments) {
    const segLen = Math.max(0.0005, seg.end - seg.start);
    const attack = Math.min(seg.attack, segLen * 0.4);
    const release = Math.min(seg.release, segLen * 0.4);
    const sustainEnd = Math.max(seg.start + attack, seg.end - release);
    const targetGain = Math.max(0, seg.gain);

    const bpf = offline.createBiquadFilter();
    bpf.type = 'bandpass';
    bpf.frequency.setValueAtTime(seg.freq, seg.start);
    bpf.Q.value = Math.max(0.001, seg.freq / Math.max(1, seg.bw));

    const g = offline.createGain();
    g.gain.setValueAtTime(0, 0);
    g.gain.setValueAtTime(0, seg.start);
    g.gain.linearRampToValueAtTime(targetGain, seg.start + attack);
    g.gain.setValueAtTime(targetGain, sustainEnd);
    g.gain.linearRampToValueAtTime(0, seg.end);

    const src = offline.createBufferSource();
    const custom = seg.sourceName ? sources.consonantBuffers?.[seg.sourceName] : undefined;
    src.buffer = custom ?? noiseBuffer(offline, Math.max(1, Math.floor(sr * Math.max(0.3, segLen + 0.05))), 'white', prng);
    src.loop = true;

    src.connect(bpf);
    bpf.connect(g);
    masterInputs.push(g);
    src.start(seg.start);
    src.stop(Math.min(dur, seg.end + 0.03));
  }

  masterInputs.push(sNode);
  sumInto(offline, masterInputs, mG);
  nNode.connect(nG); nG.connect(f1);
  mG.connect(fG);
  fG.connect(f1); f1.connect(f2); f2.connect(f3); f3.connect(nasF);

  if (placed.length === 0) {
    connectEqChain(offline, nasF, p.eqBands).connect(offline.destination);
  } else {
    // Duck the tract under each consonant, then mix the consonants in ahead of the EQ.
    const duck = offline.createGain();
    const regions = placed.map(c => c.duck).sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const r of regions) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1] + 0.01) last[1] = Math.max(last[1], r[1]);
      else merged.push([r[0], r[1]]);
    }
    duck.gain.setValueAtTime(1, 0);
    for (const [a, b] of merged) {
      duck.gain.setValueAtTime(1, Math.max(0, a - 0.003));
      duck.gain.linearRampToValueAtTime(0, a);
      duck.gain.setValueAtTime(0, b);
      duck.gain.linearRampToValueAtTime(1, b + 0.005);
    }
    nasF.connect(duck);
    const mixInputs: AudioNode[] = [duck];
    for (const c of placed) {
      const buffer = offline.createBuffer(1, Math.max(1, c.samples.length), sr);
      buffer.copyToChannel(c.samples, 0);
      const src = offline.createBufferSource();
      src.buffer = buffer;
      src.start(c.startSec);
      mixInputs.push(src);
    }
    const eqInput = offline.createGain();
    sumInto(offline, mixInputs, eqInput);
    connectEqChain(offline, eqInput, p.eqBands).connect(offline.destination);
  }
  sourceNodes.forEach(node => node.start(0));
  nNode.start(0);

  return await offline.startRendering();
}
