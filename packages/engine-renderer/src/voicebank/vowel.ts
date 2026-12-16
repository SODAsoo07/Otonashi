import { Resonator, glottalSource } from '../consonant/render.js';
import type { VowelFormants } from '../consonant/types.js';
import { BiquadFilter, createBiquadCoefficients } from '../biquad.js';
import { pitchShiftLengthPreservingPcm, wsolaStretch } from '../pitchShift.js';
import type { SourceAnalysis } from './analysis.js';
import { flattenPitch, type FlattenResult } from './texture.js';

/**
 * The vowel material prepared once per voicebank: the source's steady stretch, pitched to the
 * target, ready to be looped to any length. Shared by every entry (pitch shifting is the costly part).
 */
export interface PreparedVowelSource {
  sampleRate: number;
  /** Pitched steady stretch, used as a loop. */
  loop: Float32Array;
  /** Pitched attack (onset to steady stretch), used for vowels sung without a consonant. */
  attack: Float32Array;
  /** Everything after the attack (steady stretch and decay), pitched and evened out: what "stretch" mode stretches. */
  tail: Float32Array;
  /** Pitch the loop sits at: the target (unpitched sources are left as they are and labelled with it). */
  f0: number;
  /** What pitch flattening did to the steady part (see flattenPitch); undefined when not tried. */
  pitchFlatten?: FlattenResult;
}

export function prepareVowelSource(samples: Float32Array, analysis: SourceAnalysis, targetHz: number, options: { flattenPitch?: boolean } = {}): PreparedVowelSource {
  const sr = analysis.sampleRate;
  const ratio = analysis.f0 ? Math.max(0.25, Math.min(4, targetHz / analysis.f0)) : 1;
  const shift = (x: Float32Array) => (Math.abs(ratio - 1) < 0.01 ? x.slice() : pitchShiftLengthPreservingPcm(x, sr, ratio));
  // The steady part and everything after the attack; their remaining pitch wobble is evened out
  // when asked (the attack keeps its own pitch movement).
  let loop = shift(samples.subarray(analysis.stableStart, analysis.stableEnd));
  let tail = shift(samples.subarray(analysis.stableStart, analysis.end));
  let pitchFlatten: FlattenResult | undefined;
  if (options.flattenPitch && analysis.f0) {
    pitchFlatten = flattenPitch(tail, sr, targetHz);
    if (pitchFlatten.applied) {
      tail = pitchFlatten.samples;
      loop = flattenPitch(loop, sr, targetHz).samples;
    }
  }
  return {
    sampleRate: sr,
    loop: trimToSeamlessLoop(flattenEnvelope(loop, sr), sr, targetHz),
    attack: shift(samples.subarray(analysis.start, analysis.stableStart)),
    tail: flattenEnvelope(tail, sr),
    f0: targetHz,
    pitchFlatten,
  };
}

/**
 * Evens out a decaying or swelling loop (a ringing cup fades ~6 dB a second): divides by its
 * 50 ms RMS envelope (boost capped at +12 dB), so a looped vowel holds a steady level.
 */
export function flattenEnvelope(x: Float32Array, sampleRate: number): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate * 0.05));
  if (x.length < hop * 2) return x;
  const frames: number[] = [];
  for (let i = 0; i < x.length; i += hop) {
    let s = 0;
    const end = Math.min(x.length, i + hop);
    for (let j = i; j < end; j++) s += x[j] * x[j];
    frames.push(Math.sqrt(s / Math.max(1, end - i)));
  }
  const ref = Math.max(...frames);
  if (ref <= 1e-9) return x;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    // Envelope sampled at frame centres, linearly interpolated.
    const pos = Math.max(0, Math.min(frames.length - 1, i / hop - 0.5));
    const k = Math.floor(pos);
    const env = frames[k] + (frames[Math.min(frames.length - 1, k + 1)] - frames[k]) * (pos - k);
    out[i] = x[i] * Math.min(4, ref / Math.max(env, ref / 4));
  }
  return out;
}

/**
 * Trims `loop` by at most 16 ms so that `period = loop.length - fade` aligns in phase with
 * `loop[0 .. fade)`, eliminating out-of-phase crossfade cancellation ("buzzing / ringing") while
 * keeping `extendLoop`'s period equal to `loop.length - fade`.
 */
function trimToSeamlessLoop(loop: Float32Array, sampleRate: number, f0Hz = 220): Float32Array {
  // Long steady loops (>= 600 ms) rarely wrap audibly on typical notes; only snap short loops that repeat fast.
  if (loop.length >= Math.round(sampleRate * 0.6)) return loop;
  const fade = Math.min(Math.round(sampleRate * 0.03), Math.floor(loop.length / 3));
  if (fade < 4) return loop;
  const maxPeriod = loop.length - fade;
  // Search ~1.5 pitch periods (clamped 4..16 ms) to lock phase with minimal trimming.
  const oneAndHalfPeriods = Math.round((sampleRate / Math.max(80, f0Hz)) * 1.5);
  const searchSpan = Math.min(Math.max(Math.round(sampleRate * 0.004), Math.min(Math.round(sampleRate * 0.016), oneAndHalfPeriods)), Math.floor(maxPeriod * 0.2));
  const minPeriod = Math.max(fade + 1, maxPeriod - searchSpan);
  if (minPeriod >= maxPeriod) return loop;

  let eStart = 0;
  for (let i = 0; i < fade; i++) eStart += loop[i] * loop[i];
  if (eStart <= 1e-12) return loop;

  let bestPeriod = maxPeriod;
  let bestScore = -Infinity;
  for (let p = minPeriod; p <= maxPeriod; p += 2) {
    let dot = 0;
    let eEnd = 0;
    for (let i = 0; i < fade; i += 2) {
      const a = loop[i];
      const b = loop[p + i];
      dot += a * b;
      eEnd += b * b;
    }
    const score = dot / Math.sqrt(eStart * eEnd + 1e-12);
    if (score > bestScore) {
      bestScore = score;
      bestPeriod = p;
    }
  }
  const fLo = Math.max(minPeriod, bestPeriod - 3);
  const fHi = Math.min(maxPeriod, bestPeriod + 3);
  bestScore = -Infinity;
  for (let p = fLo; p <= fHi; p++) {
    let dot = 0;
    let eEnd = 0;
    for (let i = 0; i < fade; i++) {
      const a = loop[i];
      const b = loop[p + i];
      dot += a * b;
      eEnd += b * b;
    }
    const score = dot / Math.sqrt(eStart * eEnd + 1e-12);
    if (score > bestScore) {
      bestScore = score;
      bestPeriod = p;
    }
  }
  const targetLen = bestPeriod + fade;
  return targetLen < loop.length ? loop.slice(0, targetLen) : loop;
}

/** Loops `loop` to `length` samples with equal-power crossfades, starting at `offset` into the loop. */
export function extendLoop(loop: Float32Array, length: number, sampleRate: number, offset = 0): Float32Array {
  const out = new Float32Array(length);
  if (loop.length === 0) return out;
  const fade = Math.min(Math.round(sampleRate * 0.03), Math.floor(loop.length / 3));
  if (fade < 2 || loop.length >= length + offset) {
    for (let i = 0; i < length; i++) out[i] = loop[(offset + i) % loop.length];
    return out;
  }
  // Each pass plays loop[0 .. L-fade) and crossfades its last `fade` samples into the next pass's start.
  const period = loop.length - fade;
  for (let i = 0; i < length; i++) {
    const pos = (offset + i) % period;
    if (pos < fade && offset + i >= period) {
      const w = pos / fade;
      const a = Math.cos((w * Math.PI) / 2);
      const b = Math.sin((w * Math.PI) / 2);
      out[i] = loop[period + pos] * a + loop[pos] * b;
    } else {
      out[i] = loop[pos];
    }
  }
  return out;
}

/** Share of the source loop that always stays in the formant path's excitation (texture at strength 5). */
export const MATERIAL_SHARE = 0.45;
/** Minimum formant amount right next to a consonant, so CV / VC transitions are heard at strength 0. */
export const TRANSITION_WET = 0.85;
/**
 * Least share of the pulses in the formant path at vowel strength 5, as a fraction of what
 * material strength 0 gives; it scales with the vowel strength (none at 0). A sparse material
 * (a cup's few partials) has nothing near most formants, so material strength 5 alone left the
 * vowels alike (closest pair 2.0); 0.3 brings them to 9.1 of 11.1 while the material's own
 * partials stay as loud as the added harmonics.
 */
export const HARMONIC_FLOOR = 0.3;

/**
 * How a vowel gets longer than the source: 'loop' repeats the source's steady stretch;
 * 'stretch' time-stretches everything after the attack (WSOLA, pitch kept) to the vowel's
 * length, so a short sound plays through once instead of repeating a few tens of ms.
 */
export type VowelMode = 'loop' | 'stretch';

/** Shorter than two WSOLA grains there is nothing to stretch; such sources loop instead. */
const MIN_STRETCH_MS = 80;

/** The vowel body (after any attack) of `length` samples, by loop or by stretch. */
export function vowelBody(source: PreparedVowelSource, length: number, mode: VowelMode, loopOffset: number): Float32Array {
  const sr = source.sampleRate;
  if (mode === 'stretch' && source.tail.length >= (MIN_STRETCH_MS / 1000) * sr && length > 0) {
    const stretched = wsolaStretch(source.tail, sr, length / source.tail.length);
    const out = new Float32Array(length);
    out.set(stretched.subarray(0, Math.min(length, stretched.length)));
    return out;
  }
  return extendLoop(source.loop, length, sr, loopOffset);
}

export interface VowelRenderOptions {
  durationMs: number;
  formants: VowelFormants;
  /** Vowel formant strength, 0..5: 0 keeps the source (pitch only), 5 applies the formants fully. */
  level: number;
  /**
   * Material strength, 0..5: what the formants shape. 5 = the material alone; 0 = the material
   * at MATERIAL_SHARE with glottal pulses for the rest. Default 5 - level, the single
   * naturalness slider's coupling (more formant, more pulses).
   */
  material?: number;
  /** F2 (and a little F1) start here and glide to the vowel over `transitionMs` (CV transitions). */
  locusF2?: number;
  /** Optional F3 locus for rhotic transitions (e.g. English /r/). */
  locusF3?: number;
  transitionMs?: number;
  /** F1-F3 start at this vowel and glide to `formants` over `transitionMs` (VV transitions, M4). */
  fromFormants?: VowelFormants;
  /** F1-F3 glide from `formants` toward this target in the tail of a diphthong (e.g. English ay/aw/oy/ey/ow). */
  toFormants?: VowelFormants;
  /** Optional second prepared vowel source for diphthongs (morphs original WAV A -> original WAV B on off-glide). */
  toSource?: PreparedVowelSource;
  /** Duration of the diphthong off-glide, ms (defaults to ~45% of vowel duration, clamped 80..180 ms). */
  offGlideMs?: number;
  /** F2 glides toward this locus (F1 drops a little) over the last `endTransitionMs` (VC transitions, M4). */
  endLocusF2?: number;
  /** Optional F3 end locus for VC into rhotic consonants. */
  endLocusF3?: number;
  endTransitionMs?: number;
  /** Loop the steady stretch (default) or stretch the whole sound after the attack. */
  mode?: VowelMode;
  /**
   * Formants changing over time (a vowel edited in the tract tab), ms from this piece's start;
   * replaces `formants` as the target the transitions glide to and from, and may add the tract's
   * nasal low-pass. `formants` still gives the bandwidths.
   */
  formantsAt?: (ms: number) => { formants: VowelFormants; lowpassHz: number | null };
  /** Edge fades; defaults 5 ms in (0 with the source attack) and 30 ms out. */
  fadeInMs?: number;
  fadeOutMs?: number;
  /** Start with the source's own attack instead of a short fade-in (vowels without a consonant). */
  withAttack: boolean;
  /** Loop start offset, so different entries don't all repeat the same cycle. */
  loopOffset: number;
  /** Output RMS (dBFS) of the steady part. */
  rmsDb: number;
}

/**
 * Vowel = pitched source loop, blended (amount = level / 5) with a "voiced" path: the loop plus
 * a glottal pulse train that follows the loop's own envelope, through a Klatt cascade of F1-F4
 * resonators (series, so formant peak heights follow the vowel as in natural speech). The
 * pulses supply harmonics a sparse found sound lacks (a cup has no energy near an i's F2), so
 * high levels read as a vowel while the dry path keeps the texture. Both paths are matched in
 * loudness so the slider changes timbre, not volume.
 */
export function renderVowel(source: PreparedVowelSource, o: VowelRenderOptions): Float32Array {
  const sr = source.sampleRate;
  const length = Math.max(1, Math.round((o.durationMs / 1000) * sr));
  const attack = o.withAttack ? source.attack : new Float32Array(0);
  const body = vowelBody(source, Math.max(0, length - attack.length), o.mode ?? 'loop', o.loopOffset);
  const dry = new Float32Array(length);
  dry.set(attack.subarray(0, Math.min(attack.length, length)));
  dry.set(body.subarray(0, length - Math.min(attack.length, length)), Math.min(attack.length, length));

  // Pre-compute diphthong off-glide timing so both 2-source dry morphing and formant sweep stay synchronized.
  const preTransition = o.locusF2 !== undefined || o.fromFormants ? Math.round(((o.transitionMs ?? 40) / 1000) * sr) : 0;
  const preEndTransition = o.endLocusF2 !== undefined ? Math.min(Math.floor(length / 2), Math.round(((o.endTransitionMs ?? 40) / 1000) * sr)) : 0;
  const preEndFrom = length - preEndTransition;
  const preBodySpan = Math.max(0, preEndFrom - preTransition);
  const preOffGlideLen = o.toFormants
    ? Math.min(Math.floor(preBodySpan * 0.45), Math.round((Math.min(150, Math.max(60, o.offGlideMs ?? o.durationMs * 0.3)) / 1000) * sr))
    : 0;
  const preOffGlideFrom = preTransition + Math.floor((preBodySpan - preOffGlideLen) * 0.45);

  // Two-source diphthong morphing: when a distinct off-glide vowel WAV exists (e.g. ay = a -> i),
  // crossfade `dry` directly into the second original vowel WAV so raw character keeps both authentic timbres.
  if (o.toFormants && o.toSource && o.toSource !== source && preOffGlideLen > 16) {
    const toBody = vowelBody(o.toSource, length, o.mode ?? 'loop', o.loopOffset);
    // Match toBody RMS to dry RMS over the steady span so the crossfade has no loudness step.
    let drySq = 0;
    let toSq = 0;
    const mStart = Math.min(length - 1, Math.max(attack.length, preTransition));
    const mEnd = Math.max(mStart + 1, preEndFrom);
    for (let i = mStart; i < mEnd; i++) {
      drySq += dry[i] * dry[i];
      toSq += toBody[i] * toBody[i];
    }
    const rmsMatch = toSq > 1e-12 ? Math.min(4, Math.sqrt(drySq / toSq)) : 1;
    for (let i = preOffGlideFrom; i < length; i++) {
      const p = Math.min(1, (i - preOffGlideFrom) / Math.max(1, preOffGlideLen));
      const wTo = Math.sin((p * Math.PI) / 2);
      const wFrom = Math.cos((p * Math.PI) / 2);
      dry[i] = dry[i] * wFrom + toBody[i] * rmsMatch * wTo;
    }
  }

  const wetAmount = Math.max(0, Math.min(1, o.level / 5));
  // Consonant cues need formants even when the vowel keeps the raw material: next to a
  // consonant (the CV onset, the VC end) the formant path is brought up to at least
  // TRANSITION_WET and eases back to the bank's amount over the transition plus 40 ms.
  const startBoost = o.locusF2 !== undefined ? Math.round((((o.transitionMs ?? 40) + 40) / 1000) * sr) : 0;
  const endBoost = o.endLocusF2 !== undefined ? Math.min(Math.floor(length / 2), Math.round((((o.endTransitionMs ?? 40) + 40) / 1000) * sr)) : 0;
  const boosted = (base: number) => {
    const boostTo = Math.max(base, TRANSITION_WET);
    return (i: number): number => {
      let w = base;
      if (startBoost > 0 && i < startBoost) {
        const p = i / startBoost;
        w = Math.max(w, boostTo - (boostTo - base) * p * p * (3 - 2 * p));
      }
      if (endBoost > 0 && i >= length - endBoost) {
        const p = (length - 1 - i) / endBoost;
        w = Math.max(w, boostTo - (boostTo - base) * p * p * (3 - 2 * p));
      }
      return w;
    };
  };
  const wetAt = boosted(wetAmount);
  // The pulses' part of the formant path follows the material strength, never below
  // HARMONIC_FLOOR x the vowel strength (formants need harmonics to shape), with the same lift
  // next to consonants (their cues need a voice-like excitation whatever the material). The
  // single-slider coupling (material = 5 - level) is always above the floor, so it is unchanged.
  const voiceAt = boosted(Math.max(1 - Math.max(0, Math.min(1, (o.material ?? 5 - o.level) / 5)), HARMONIC_FLOOR * wetAmount));
  let out = dry;
  if (wetAmount > 0 || startBoost > 0 || endBoost > 0) {
    const f = o.formants;
    const bws = [f.b1 * 1.5, f.b2 * 1.5, f.b3 * 1.5, f.b4 * 1.5];
    const targets = [f.f1, f.f2, f.f3, f.f4];
    const rs = targets.map((hz, k) => new Resonator(sr, hz, bws[k], 'dc'));
    const transition = o.locusF2 !== undefined || o.fromFormants ? Math.round(((o.transitionMs ?? 40) / 1000) * sr) : 0;
    const endTransition = o.endLocusF2 !== undefined ? Math.min(Math.floor(length / 2), Math.round(((o.endTransitionMs ?? 40) / 1000) * sr)) : 0;
    const endFrom = length - endTransition;
    // Diphthong off-glide: hold nucleus, glide over `offGlideLen` in the middle, then settle on `toFormants` for the tail.
    const bodySpan = Math.max(0, endFrom - transition);
    const offGlideLen = o.toFormants
      ? Math.min(Math.floor(bodySpan * 0.45), Math.round((Math.min(150, Math.max(60, o.offGlideMs ?? o.durationMs * 0.3)) / 1000) * sr))
      : 0;
    const offGlideFrom = transition + Math.floor((bodySpan - offGlideLen) * 0.45);
    // Excitation: the loop plus envelope-following pulses, the pulses growing as the material
    // strength drops. The loop never drops below MATERIAL_SHARE of it, so even at 0 the formants
    // shape the material itself (its partials, noise and grain), not a synthetic voice beside it.
    const pulses = glottalSource(length, source.f0, sr);
    let e = 0;
    const k = Math.exp(-1 / (0.01 * sr));
    const oneMinusK = 1 - k;
    let drySq = 0;
    let shapedSq = 0;
    for (let i = 0; i < length; i++) {
      const d = dry[i];
      drySq += d * d;
      e = k * e + oneMinusK * (d < 0 ? -d : d);
      const sh = pulses[i] * e;
      pulses[i] = sh;
      shapedSq += sh * sh;
    }
    const dryRms = Math.sqrt(drySq / length) || 1;
    const shapedRms = Math.sqrt(shapedSq / length) || 1;
    const pulseGain = dryRms / shapedRms;
    const excitation = new Float32Array(length);
    const pulseScale = 1 - MATERIAL_SHARE;
    for (let i = 0; i < length; i++) {
      const pulseShare = pulseScale * voiceAt(i);
      excitation[i] = dry[i] * (1 - pulseShare) + pulseGain * pulses[i] * pulseShare;
    }
    const wet = new Float32Array(length);
    const r0 = rs[0], r1 = rs[1], r2 = rs[2], r3 = rs[3];
    if (o.formantsAt) renderMovingFormants(wet, excitation, o, o.formantsAt, rs, bws, transition, endTransition, sr);
    else {
      const hasMoving = transition > 0 || offGlideLen > 0 || endTransition > 0;
      const updateF3 = Boolean(o.fromFormants || o.toFormants || o.locusF3 !== undefined || o.endLocusF3 !== undefined);
      for (let i = 0; i < length; i++) {
        if ((i & 15) === 0 && hasMoving) {
          let f1 = f.f1;
          let f2 = f.f2;
          let f3 = f.f3;
          let changed = false;
          if (offGlideLen > 0 && i >= offGlideFrom) {
            const p = Math.min(1, (i - offGlideFrom) / Math.max(1, offGlideLen));
            const ease = p * p * (3 - 2 * p);
            const to = o.toFormants!;
            f1 = f.f1 + (to.f1 - f.f1) * ease;
            f2 = f.f2 + (to.f2 - f.f2) * ease;
            f3 = f.f3 + (to.f3 - f.f3) * ease;
            changed = true;
          }
          if (transition > 0 && i <= transition) {
            const p = i / transition;
            const ease = p * p * (3 - 2 * p);
            if (o.fromFormants) {
              const from = o.fromFormants;
              f1 = from.f1 + (f1 - from.f1) * ease;
              f2 = from.f2 + (f2 - from.f2) * ease;
              f3 = from.f3 + (f3 - from.f3) * ease;
            } else {
              f2 = o.locusF2! + (f2 - o.locusF2!) * ease;
              f1 = f1 * (0.75 + 0.25 * ease);
              if (o.locusF3 !== undefined) f3 = o.locusF3 + (f3 - o.locusF3) * ease;
            }
            changed = true;
          }
          if (endTransition > 0 && i >= endFrom) {
            const p = (i - endFrom) / endTransition;
            const ease = p * p * (3 - 2 * p);
            f2 = f2 + (o.endLocusF2! - f2) * ease;
            f1 = f1 * (1 - 0.25 * ease);
            if (o.endLocusF3 !== undefined) f3 = f3 + (o.endLocusF3 - f3) * ease;
            changed = true;
          }
          if (changed) {
            r0.set(f1, bws[0]);
            r1.set(f2, bws[1]);
            if (updateF3) r2.set(f3, bws[2]);
          }
        }
        wet[i] = r3.process(r2.process(r1.process(r0.process(excitation[i]))));
      }
    }
    let wetSq = 0;
    for (let i = 0; i < length; i++) wetSq += wet[i] * wet[i];
    const match = dryRms / (Math.sqrt(wetSq / length) || 1);
    out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const w = wetAt(i);
      out[i] = dry[i] * (1 - w) + wet[i] * match * w;
    }
    // The loop and the pulses beat against each other (an inharmonic source's partials drift
    // against the pulses' harmonics), so the mix swells and dips by up to ~10 dB every half
    // second. Level it out after any attack, which keeps its own shape.
    {
      const from = Math.min(length, attack.length);
      let leveled = flattenEnvelope(out.subarray(from), sr);
      // Diphthongs sweep F1/F2 across harmonics (up to ~16 dB cascade gain swing); a second pass keeps nucleus and off-glide level.
      if (o.toFormants) leveled = flattenEnvelope(leveled, sr);
      out.set(leveled, from);
    }
  }

  // Edges: short fade-in (unless the source attack is used) and a 30 ms fade-out.
  const fadeIn = o.withAttack ? 0 : Math.min(Math.floor(length / 2), Math.round(sr * (o.fadeInMs ?? 5) / 1000));
  const fadeOut = Math.min(Math.round(sr * (o.fadeOutMs ?? 30) / 1000), Math.floor(length / 2));
  for (let i = 0; i < fadeIn; i++) out[i] *= i / fadeIn;
  for (let i = 0; i < fadeOut; i++) out[length - 1 - i] *= i / fadeOut;

  // Loudness of the steady part (after the attack / transition) sets the output level.
  const from = Math.min(length - 1, Math.max(attack.length, Math.round(sr * 0.06)));
  let sum = 0;
  for (let i = from; i < length - fadeOut; i++) sum += out[i] * out[i];
  const rms = Math.sqrt(sum / Math.max(1, length - fadeOut - from));
  if (rms > 1e-9) {
    const g = Math.pow(10, o.rmsDb / 20) / rms;
    for (let i = 0; i < length; i++) out[i] *= g;
  }
  return out;
}

/**
 * The formant path for a vowel whose target moves (tract-tab edits): every 16 samples the target
 * is read from `formantsAt`, the CV / VV glide in and the VC glide out are applied to it as for a
 * fixed vowel, and the tract's nasal low-pass follows when it is closed.
 */
function renderMovingFormants(
  wet: Float32Array, excitation: Float32Array, o: VowelRenderOptions, formantsAt: NonNullable<VowelRenderOptions['formantsAt']>,
  rs: Resonator[], bws: number[], transition: number, endTransition: number, sr: number,
): void {
  const length = wet.length;
  const endFrom = length - endTransition;
  let lowpass: BiquadFilter | null = null;
  let lowpassHz = 0;
  for (let i = 0; i < length; i++) {
    if (i % 16 === 0) {
      const at = formantsAt((i / sr) * 1000);
      const f = at.formants;
      let f1 = f.f1;
      let f2 = f.f2;
      let f3 = f.f3;
      if (transition > 0 && i <= transition) {
        const p = i / transition;
        const ease = p * p * (3 - 2 * p);
        if (o.fromFormants) {
          f1 = o.fromFormants.f1 + (f1 - o.fromFormants.f1) * ease;
          f2 = o.fromFormants.f2 + (f2 - o.fromFormants.f2) * ease;
          f3 = o.fromFormants.f3 + (f3 - o.fromFormants.f3) * ease;
        } else if (o.locusF2 !== undefined) {
          f2 = o.locusF2 + (f2 - o.locusF2) * ease;
          f1 = f1 * (0.75 + 0.25 * ease);
        }
      }
      if (endTransition > 0 && i >= endFrom && o.endLocusF2 !== undefined) {
        const p = (i - endFrom) / endTransition;
        const ease = p * p * (3 - 2 * p);
        f2 = f2 + (o.endLocusF2 - f2) * ease;
        f1 = f1 * (1 - 0.25 * ease);
      }
      rs[0].set(f1, bws[0]);
      rs[1].set(f2, bws[1]);
      rs[2].set(f3, bws[2]);
      rs[3].set(f.f4, bws[3]);
      if (at.lowpassHz !== null) {
        const hz = Math.min(at.lowpassHz, sr * 0.45);
        if (!lowpass) lowpass = new BiquadFilter(createBiquadCoefficients('lowpass', hz, 0.7071, sr));
        else if (Math.abs(hz - lowpassHz) > 1) lowpass.setCoefficients(createBiquadCoefficients('lowpass', hz, 0.7071, sr));
        lowpassHz = hz;
      } else {
        lowpassHz = 0;
      }
    }
    let v = excitation[i];
    for (let r = 0; r < 4; r++) v = rs[r].process(v);
    wet[i] = lowpass && lowpassHz > 0 ? lowpass.process(v) : v;
  }
}
