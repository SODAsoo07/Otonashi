/**
 * Segment model for consonants (M1). A consonant is a list of segments rendered back to back;
 * spectra come from Klatt-style parallel resonators tuned to the following vowel.
 * Everything here is JSON-serializable so presets, recipes and overrides share one format.
 */

/** Formant frequencies (Hz) and bandwidths of the following vowel. F4/F5 are speaker-ish constants. */
export interface VowelFormants {
  f1: number;
  f2: number;
  f3: number;
  f4: number;
  f5: number;
  b1: number;
  b2: number;
  b3: number;
  b4: number;
  b5: number;
}

/**
 * A frequency that is either fixed (Hz) or taken from the following vowel:
 * 'f2' / 'f3' / 'f4' or 'f2f3' (midpoint of F2 and F3, where velar bursts sit).
 */
export type VowelLinkedHz = number | 'f2' | 'f3' | 'f4' | 'f2f3';

/** Parallel resonator gains in dB relative to the strongest branch; null switches a branch off. */
export interface ResonatorGains {
  a2: number | null;
  a3: number | null;
  a4: number | null;
  a5: number | null;
  a6: number | null;
  /** Bypass branch: the (high-passed) noise itself, for flat high-frequency energy such as s. */
  ab: number | null;
}

interface SegmentBase {
  durationMs: number;
  /**
   * Segment RMS in dB relative to the vowel reference level (RenderContext.vowelRmsDb), so
   * consonant/vowel level ratios are part of the preset. Ignored by silent closures.
   */
  levelDb: number;
}

/** Stop closure: silence, or a low "voice bar" for voiced stops. */
export interface ClosureSegment extends SegmentBase {
  kind: 'closure';
  voiceBar: boolean;
}

/** Release burst: a 5-15 ms noise transient whose spectral shape tells place of articulation apart. */
export interface BurstSegment extends SegmentBase {
  kind: 'burst';
  /** compact: one mid peak (velar); diffuse-rising: high-frequency energy (alveolar); diffuse-falling: low/flat (labial). */
  shape: 'compact' | 'diffuse-rising' | 'diffuse-falling';
  peakHz: VowelLinkedHz;
  /** Optional 2nd-order low-pass that caps the top of the spectrum; 0 disables. */
  lowpassHz: number;
}

/** Frication noise through the resonator bank (and bypass), with a steep high-pass. */
export interface FricationSegment extends SegmentBase {
  kind: 'frication';
  riseMs: number;
  fallMs: number;
  gains: ResonatorGains;
  /** Fixed frequencies for the upper resonators; R2-R4 follow the vowel's F2-F4. */
  r5Hz: number;
  r6Hz: number;
  /** 4th-order high-pass corner; 0 disables. */
  highpassHz: number;
  /** 2nd-order low-pass that caps the top of the spectrum (white noise is flat to Nyquist); 0 disables. */
  lowpassHz: number;
  /** 0..1 amplitude modulation of the noise at F0 (voiced fricatives). */
  voicingDepth: number;
  /** Voice bar mixed under the noise (voiced fricatives), dB relative to the vowel; null for none. */
  voiceBarDb: number | null;
}

/** Aspiration (VOT) or h: noise shaped by the following vowel's formants. */
export interface AspirationSegment extends SegmentBase {
  kind: 'aspiration';
  riseMs: number;
  fallMs: number;
}

/** Voiced sonorant stretch: nasal murmur, flap, or glide, made from the glottal source. */
export interface VoicingSegment extends SegmentBase {
  kind: 'voicing';
  /** F1-F3 targets of the consonant itself; 'vowel' uses the following vowel's formants. */
  formants: [number, number, number] | 'vowel';
  /** Glides: formants move from the targets to the vowel over the segment. */
  toVowel: boolean;
  /** Nasal murmur: low formant dominant, upper formants damped. */
  nasal: boolean;
  /** Flap: brief amplitude dip in the middle. */
  dip: boolean;
}

export type ConsonantSegment = ClosureSegment | BurstSegment | FricationSegment | AspirationSegment | VoicingSegment;
export type SegmentKind = ConsonantSegment['kind'];

/** The six families the M1 gate requires the structure to cover. */
export type ConsonantFamily = 'voiceless-stop' | 'voiced-stop' | 'voiceless-fricative' | 'voiced-fricative' | 'affricate' | 'sonorant';

export interface ConsonantSpec {
  /** Romanized symbol, e.g. 'k', 'sh', 'ç', 'N'. */
  id: string;
  family: ConsonantFamily;
  segments: ConsonantSegment[];
}

export interface ConsonantRenderContext {
  sampleRate: number;
  /** Following vowel; drives resonator frequencies. */
  vowel: VowelFormants;
  /** Fundamental for voicing, voice bars and voiced-fricative modulation. */
  f0: number;
  /** Reference vowel RMS in dBFS that segment levels are relative to. */
  vowelRmsDb: number;
  seed: number;
  /**
   * Optional CV onset formants (f1, f2, f3) that a `toVowel` voicing segment glides toward
   * instead of the steady vowel target, keeping consonant->vowel formants continuous.
   */
  transitionTarget?: { f1: number; f2: number; f3: number };
  /**
   * When true, omits the 5 ms leading ramp on voicing/voice-bar starts so a preceding
   * phase-aligned VC crossfade does not dip at the overlap start.
   */
  skipLeadingFade?: boolean;
}

export interface ConsonantRenderSources {
  /** Replaces generated noise in burst/frication/aspiration (keeps a found sound's texture). Looped. */
  noise?: Float32Array;
  /** Replaces the synthetic glottal source in voicing and voice bars. Looped. */
  voice?: Float32Array;
}

export interface RenderedSegment {
  kind: SegmentKind;
  startSample: number;
  endSample: number;
}

export interface ConsonantRenderResult {
  samples: Float32Array;
  sampleRate: number;
  segments: RenderedSegment[];
}
