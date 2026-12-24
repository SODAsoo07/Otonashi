import { BiquadFilter, createBiquadCoefficients } from '../biquad.js';
import { generateNoise } from '../noise.js';
import { createPrng } from '../oscillator.js';
import type {
  AspirationSegment,
  BurstSegment,
  ClosureSegment,
  ConsonantRenderContext,
  ConsonantRenderResult,
  ConsonantRenderSources,
  ConsonantSegment,
  ConsonantSpec,
  FricationSegment,
  RenderedSegment,
  VoicingSegment,
  VowelFormants,
  VowelLinkedHz,
} from './types.js';

const dbToGain = (db: number) => Math.pow(10, db / 20);
const msToSamples = (ms: number, sr: number) => Math.max(0, Math.round((ms / 1000) * sr));

/**
 * Klatt-style two-pole resonator. 'peak' scales it to unity gain at its center frequency, so
 * parallel branch gains read as formant peak levels; 'dc' gives unity gain at 0 Hz, the cascade
 * (series) convention where peak heights come out of how close the formants sit.
 */
export class Resonator {
  private a = 0;
  private b = 0;
  private c = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(private readonly sampleRate: number, frequencyHz = 1000, bandwidthHz = 100, private readonly normalize: 'peak' | 'dc' = 'peak') {
    this.set(frequencyHz, bandwidthHz);
  }

  set(frequencyHz: number, bandwidthHz: number): void {
    const f = Math.max(20, Math.min(this.sampleRate * 0.45, frequencyHz));
    const t = 1 / this.sampleRate;
    const c = -Math.exp(-2 * Math.PI * bandwidthHz * t);
    const b = 2 * Math.exp(-Math.PI * bandwidthHz * t) * Math.cos(2 * Math.PI * f * t);
    if (this.normalize === 'dc') {
      this.a = 1 - b - c;
    } else {
      const w = 2 * Math.PI * f * t;
      const re = 1 - b * Math.cos(w) - c * Math.cos(2 * w);
      const im = b * Math.sin(w) + c * Math.sin(2 * w);
      this.a = Math.hypot(re, im);
    }
    this.b = b;
    this.c = c;
  }

  process(x: number): number {
    const y = this.a * x + this.b * this.y1 + this.c * this.y2;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** Resolves a vowel-linked frequency against the following vowel. */
export function resolveHz(value: VowelLinkedHz, vowel: VowelFormants): number {
  if (typeof value === 'number') return value;
  if (value === 'f2') return vowel.f2;
  if (value === 'f3') return vowel.f3;
  if (value === 'f4') return vowel.f4;
  return (vowel.f2 + vowel.f3) / 2;
}

function filterChain(x: Float32Array, filters: BiquadFilter[]): Float32Array {
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let v = x[i];
    for (const f of filters) v = f.process(v);
    out[i] = v;
  }
  return out;
}

/** 4th-order (two cascaded Butterworth sections) high- or low-pass. */
function steep(type: 'highpass' | 'lowpass', hz: number, sr: number): BiquadFilter[] {
  return [new BiquadFilter(createBiquadCoefficients(type, hz, 0.5412, sr)), new BiquadFilter(createBiquadCoefficients(type, hz, 1.3066, sr))];
}

/** Raised-cosine fade in/out, in place. */
function applyRamps(x: Float32Array, riseSamples: number, fallSamples: number): void {
  const rise = Math.min(riseSamples, Math.floor(x.length / 2));
  const fall = Math.min(fallSamples, x.length - rise);
  for (let i = 0; i < rise; i++) x[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / rise);
  for (let i = 0; i < fall; i++) x[x.length - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fall);
}

/** Scales `x` so its RMS is `targetDb` dBFS; silence stays silent. */
function normalizeRms(x: Float32Array, targetDb: number): Float32Array {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
  const rms = Math.sqrt(sum / Math.max(1, x.length));
  if (rms < 1e-9) return x;
  const g = dbToGain(targetDb) / rms;
  for (let i = 0; i < x.length; i++) x[i] *= g;
  return x;
}

/**
 * Glottal source: band-limited differentiated Rosenberg/LF pulses at f0 (the derivative stands in
 * for lip radiation). Uses PolyBLEP suppression on the glottal closure discontinuity plus a gentle
 * 1-pole LF return-phase low-pass (~4.8 kHz) so high pitches avoid Nyquist foldback aliasing and
 * metallic buzzing while keeping rich F1-F4 harmonics and rock-steady F0 periodicity.
 */
export function glottalSource(length: number, f0: number, sampleRate: number): Float32Array {
  const out = new Float32Array(length);
  const open = 0.4;
  const close = 0.16;
  const closeEnd = open + close;
  const dt = Math.max(1e-6, f0 / sampleRate);
  const openPeak = (0.5 * Math.PI) / open;
  const closeStep = Math.PI / (2 * close);
  const lpCutoff = Math.min(sampleRate * 0.42, 4800);
  const alpha = 1 - Math.exp((-2 * Math.PI * lpCutoff) / sampleRate);
  let lpState = 0;
  let phase = 0;
  for (let i = 0; i < length; i++) {
    let d = 0;
    if (phase < open) {
      d = openPeak * Math.sin((Math.PI * phase) / open);
    } else if (phase < closeEnd) {
      d = -closeStep * Math.sin((Math.PI * (phase - open)) / (2 * close));
    }
    // PolyBLEP on the +closeStep derivative jump at glottal closure (phase = closeEnd).
    let dist = phase - closeEnd;
    if (dist > 0.5) dist -= 1;
    else if (dist < -0.5) dist += 1;
    if (dist > -dt && dist < 0) {
      const t = dist / dt + 1;
      d += closeStep * 0.5 * t * t;
    } else if (dist >= 0 && dist < dt) {
      const t = dist / dt;
      d -= closeStep * 0.5 * (1 - t) * (1 - t);
    }
    const raw = d * dt;
    lpState += alpha * (raw - lpState);
    out[i] = lpState;
    phase += dt;
    if (phase >= 1) phase -= 1;
  }
  return out;
}

interface Shared {
  ctx: ConsonantRenderContext;
  noiseAt: (length: number) => Float32Array;
  voiceAt: (start: number, length: number) => Float32Array;
}

function voiceBar(sh: Shared, start: number, n: number, levelDb: number): Float32Array {
  const sr = sh.ctx.sampleRate;
  const r = new Resonator(sr, 200, 100);
  const src = sh.voiceAt(start, n);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = r.process(src[i]);
  applyRamps(out, msToSamples(sh.ctx.skipLeadingFade ? 0 : 5, sr), msToSamples(5, sr));
  return normalizeRms(out, sh.ctx.vowelRmsDb + levelDb);
}

function renderClosure(seg: ClosureSegment, sh: Shared, start: number, n: number): Float32Array {
  return seg.voiceBar ? voiceBar(sh, start, n, seg.levelDb) : new Float32Array(n);
}

function renderBurst(seg: BurstSegment, sh: Shared, n: number): Float32Array {
  const { sampleRate: sr, vowel } = sh.ctx;
  const peak = resolveHz(seg.peakHz, vowel);
  const noise = sh.noiseAt(n);
  // Sharp onset, exponential decay to e^-4 by the end of the segment.
  const attack = Math.max(1, msToSamples(0.5, sr));
  for (let i = 0; i < n; i++) noise[i] *= (i < attack ? i / attack : 1) * Math.exp((-4 * i) / Math.max(1, n));

  let out: Float32Array;
  if (seg.shape === 'compact') {
    const r = new Resonator(sr, peak, Math.max(150, peak * 0.25));
    out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = r.process(noise[i]);
  } else {
    out = filterChain(noise, steep(seg.shape === 'diffuse-rising' ? 'highpass' : 'lowpass', peak, sr));
  }
  if (seg.lowpassHz > 0) out = filterChain(out, [new BiquadFilter(createBiquadCoefficients('lowpass', seg.lowpassHz, 0.7071, sr))]);
  return normalizeRms(out, sh.ctx.vowelRmsDb + seg.levelDb);
}

function renderFrication(seg: FricationSegment, sh: Shared, start: number, n: number): Float32Array {
  const { sampleRate: sr, vowel, f0 } = sh.ctx;
  let noise = sh.noiseAt(n);
  if (seg.voicingDepth > 0) {
    for (let i = 0; i < n; i++) {
      const am = 0.5 + 0.5 * Math.cos((2 * Math.PI * f0 * (start + i)) / sr);
      noise[i] *= 1 - seg.voicingDepth + seg.voicingDepth * am;
    }
  }
  if (seg.highpassHz > 0) noise = filterChain(noise, steep('highpass', seg.highpassHz, sr));

  const branches: Array<[number | null, number, number]> = [
    [seg.gains.a2, vowel.f2, vowel.b2 * 2],
    [seg.gains.a3, vowel.f3, vowel.b3 * 2],
    [seg.gains.a4, vowel.f4, vowel.b4 * 2],
    [seg.gains.a5, seg.r5Hz, 500],
    [seg.gains.a6, seg.r6Hz, 800],
  ];
  const active = branches
    .filter((b): b is [number, number, number] => b[0] !== null)
    .map(([db, hz, bw]) => ({ gain: dbToGain(db), r: new Resonator(sr, hz, bw) }));
  const bypass = seg.gains.ab === null ? 0 : dbToGain(seg.gains.ab);

  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bypass * noise[i];
    for (const b of active) v += b.gain * b.r.process(noise[i]);
    out[i] = v;
  }
  const capped = seg.lowpassHz > 0 ? filterChain(out, [new BiquadFilter(createBiquadCoefficients('lowpass', seg.lowpassHz, 0.7071, sr))]) : out;
  applyRamps(capped, msToSamples(seg.riseMs, sr), msToSamples(seg.fallMs, sr));
  normalizeRms(capped, sh.ctx.vowelRmsDb + seg.levelDb);

  if (seg.voiceBarDb !== null) {
    const bar = voiceBar(sh, start, n, seg.voiceBarDb);
    for (let i = 0; i < n; i++) capped[i] += bar[i];
  }
  return capped;
}

function renderAspiration(seg: AspirationSegment, sh: Shared, n: number): Float32Array {
  const { sampleRate: sr, vowel } = sh.ctx;
  const noise = sh.noiseAt(n);
  // The vowel's own formants, F1 weak (the glottis is open, so F1 is damped).
  const branches = [
    { gain: dbToGain(-20), r: new Resonator(sr, vowel.f1, vowel.b1 * 3) },
    { gain: dbToGain(-2), r: new Resonator(sr, vowel.f2, vowel.b2 * 2) },
    { gain: 1, r: new Resonator(sr, vowel.f3, vowel.b3 * 2) },
    { gain: dbToGain(-8), r: new Resonator(sr, vowel.f4, vowel.b4 * 2) },
  ];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (const b of branches) v += b.gain * b.r.process(noise[i]);
    out[i] = v;
  }
  applyRamps(out, msToSamples(seg.riseMs, sr), msToSamples(seg.fallMs, sr));
  return normalizeRms(out, sh.ctx.vowelRmsDb + seg.levelDb);
}

function renderVoicing(seg: VoicingSegment, sh: Shared, start: number, n: number): Float32Array {
  const { sampleRate: sr, vowel } = sh.ctx;
  const target = seg.formants === 'vowel' ? [vowel.f1, vowel.f2, vowel.f3] : seg.formants;
  const end = seg.toVowel && sh.ctx.transitionTarget
    ? [sh.ctx.transitionTarget.f1, sh.ctx.transitionTarget.f2, sh.ctx.transitionTarget.f3]
    : [vowel.f1, vowel.f2, vowel.f3];
  const baseBws = seg.nasal ? [100, vowel.b2 * 2, vowel.b3 * 2] : [vowel.b1, vowel.b2, vowel.b3];
  const openBws = [vowel.b1, vowel.b2, vowel.b3];
  const baseGains = seg.nasal ? [1, dbToGain(-20), dbToGain(-26)] : [1, dbToGain(-6), dbToGain(-12)];
  const openGains = [1, dbToGain(-6), dbToGain(-12)];
  const bws = baseBws.slice();
  const gains = baseGains.slice();
  const rs = target.map((hz, k) => new Resonator(sr, hz, bws[k]));
  // Acoustic nasal antiformant (oral-cavity side-branch zero around 900 Hz for bilabial /m/, ~1350 Hz for alveolar/velar /n,ng,N/).
  const notchHz = target[1] < 1200 ? 900 : 1350;
  const nasalNotch = seg.nasal
    ? new BiquadFilter(createBiquadCoefficients('peaking', notchHz, 2.4, sr, -8.0))
    : null;
  const releaseNasal = seg.nasal && seg.toVowel;
  const src = sh.voiceAt(start, n);
  const out = new Float32Array(n);
  const block = 32;
  for (let i = 0; i < n; i++) {
    if (seg.toVowel && i % block === 0) {
      const p = n > 1 ? i / (n - 1) : 1;
      const ease = releaseNasal ? p * p * (3 - 2 * p) : p;
      if (releaseNasal) {
        // Gradually open the velum during the final ~22% (~11 ms) of an onset nasal so the
        // distinctive nasal murmur (m vs n) stays clear while the -8 dB antiformant eases into the vowel.
        const u = Math.max(0, Math.min(1, (p - 0.78) / 0.22));
        const rel = u * u * (3 - 2 * u);
        for (let k = 0; k < 3; k++) {
          bws[k] = baseBws[k] + (openBws[k] - baseBws[k]) * rel;
          gains[k] = baseGains[k] + (openGains[k] - baseGains[k]) * rel;
        }
        if (nasalNotch) {
          nasalNotch.setCoefficients(createBiquadCoefficients('peaking', notchHz, 2.4, sr, -8.0 * (1 - rel)));
        }
      }
      rs.forEach((r, k) => r.set(target[k] + (end[k] - target[k]) * ease, bws[k]));
    }
    let v = 0;
    for (let k = 0; k < 3; k++) v += gains[k] * rs[k].process(src[i]);
    if (nasalNotch) v = nasalNotch.process(v);
    if (seg.dip) v *= 1 - 0.7 * Math.pow(Math.sin((Math.PI * i) / Math.max(1, n - 1)), 2);
    out[i] = v;
  }
  applyRamps(out, msToSamples(sh.ctx.skipLeadingFade ? 0 : 5, sr), msToSamples(seg.toVowel ? 0 : 5, sr));
  return normalizeRms(out, sh.ctx.vowelRmsDb + seg.levelDb);
}

function renderSegment(seg: ConsonantSegment, sh: Shared, start: number, n: number): Float32Array {
  switch (seg.kind) {
    case 'closure': return renderClosure(seg, sh, start, n);
    case 'burst': return renderBurst(seg, sh, n);
    case 'frication': return renderFrication(seg, sh, start, n);
    case 'aspiration': return renderAspiration(seg, sh, n);
    case 'voicing': return renderVoicing(seg, sh, start, n);
  }
}

/**
 * Renders a consonant as its segments back to back, at the vowel reference level, with the
 * sample boundaries of each segment. Deterministic for a given spec, context and sources.
 */
export function renderConsonant(spec: ConsonantSpec, ctx: ConsonantRenderContext, sources: ConsonantRenderSources = {}): ConsonantRenderResult {
  const sr = ctx.sampleRate;
  const lengths = spec.segments.map(seg => Math.max(1, msToSamples(seg.durationMs, sr)));
  const total = lengths.reduce((a, b) => a + b, 0);

  const prng = createPrng(ctx.seed);
  let noiseCursor = 0;
  const noiseAt = (length: number): Float32Array => {
    if (sources.noise && sources.noise.length > 0) {
      const src = sources.noise;
      const out = new Float32Array(length);
      for (let i = 0; i < length; i++) out[i] = src[(noiseCursor + i) % src.length];
      noiseCursor += length;
      return out;
    }
    return generateNoise(length, 'white', prng);
  };
  const glottal = sources.voice && sources.voice.length > 0 ? null : glottalSource(total, ctx.f0, sr);
  const voiceAt = (start: number, length: number): Float32Array => {
    if (glottal) return glottal.slice(start, start + length);
    const src = sources.voice!;
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) out[i] = src[(start + i) % src.length];
    return out;
  };

  const shared: Shared = { ctx, noiseAt, voiceAt };
  const samples = new Float32Array(total);
  const segments: RenderedSegment[] = [];
  const blendSamples = msToSamples(2.5, sr);
  let cursor = 0;
  spec.segments.forEach((seg, k) => {
    const n = lengths[k];
    const nextSeg = spec.segments[k + 1];
    // Smoothly overlap non-closure boundaries (e.g. burst -> aspiration/voicing, frication -> voicing)
    // by 2.5 ms without shifting segment timing or smearing silent closures into sharp burst onsets.
    const canBlendTail = Boolean(
      nextSeg
      && seg.kind !== 'closure'
      && nextSeg.kind !== 'closure'
      && blendSamples >= 4
      && lengths[k + 1] > blendSamples,
    );
    const extra = canBlendTail ? Math.min(blendSamples, total - (cursor + n)) : 0;
    const rendered = renderSegment(seg, shared, cursor, n + extra);
    if (extra > 0) {
      for (let i = 0; i < extra; i++) {
        rendered[n + i] *= 0.5 * (1 + Math.cos((Math.PI * (i + 1)) / (extra + 1)));
      }
    }
    for (let i = 0; i < rendered.length && cursor + i < total; i++) {
      samples[cursor + i] += rendered[i];
    }
    segments.push({ kind: seg.kind, startSample: cursor, endSample: cursor + n });
    cursor += n;
  });
  return { samples, sampleRate: sr, segments };
}
