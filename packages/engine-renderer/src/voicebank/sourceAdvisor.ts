import { spectrumFeatures } from '../consonant/measure.js';
import { dbToGain, gainForPeak, peakOf } from '../utauPcm.js';
import { analyzeSource } from './analysis.js';
import type { TandokuSettings } from './build.js';
import { SINGLE_PATH_RICHNESS, analyzeVowelTimbre, type VowelMode } from './vowel.js';

export type SourceKind =
  | 'voice-rich'
  | 'tonal-sparse'
  | 'percussive-short'
  | 'noisy-unpitched'
  | 'silent';

export type SourceReasonCode =
  | 'steady-long'
  | 'steady-short'
  | 'pitched'
  | 'unpitched'
  | 'pitch-far'
  | 'harmonic-rich'
  | 'harmonic-sparse'
  | 'percussive'
  | 'noisy-bright'
  | 'lead-tail-silence'
  | 'clipped'
  | 'quiet'
  | 'silent'
  | 'distinct-from-vowel';

export interface ClarityBalancePreset {
  step: number;
  level: number;
  material: number;
  consonantLength: number;
  consonantGainDb: number;
  rawVowelDirect: boolean;
}

/** Shared single source of truth for Easy Mode's 0..5 개성 ↔ 발음 명료도 밸런스 presets. */
export const CLARITY_BALANCE_PRESETS: ReadonlyArray<ClarityBalancePreset> = [
  { step: 0, level: 0, material: 5, consonantLength: 1.0, consonantGainDb: -2, rawVowelDirect: true },
  { step: 1, level: 1, material: 5, consonantLength: 1.0, consonantGainDb: -2, rawVowelDirect: false },
  { step: 2, level: 2, material: 4, consonantLength: 1.0, consonantGainDb: -1, rawVowelDirect: false },
  { step: 3, level: 3, material: 2, consonantLength: 1.0, consonantGainDb: 0, rawVowelDirect: false },
  { step: 4, level: 4, material: 1, consonantLength: 1.1, consonantGainDb: 1, rawVowelDirect: false },
  { step: 5, level: 5, material: 0, consonantLength: 1.2, consonantGainDb: 2, rawVowelDirect: false },
];

export function matchClarityBalanceStep(s: TandokuSettings): number | null {
  const mat = s.material ?? 5 - s.level;
  const cLen = s.consonantLength ?? 1;
  const cGain = s.consonantGainDb ?? 0;
  const rawDirect = Boolean(s.rawVowelDirect);
  const hit = CLARITY_BALANCE_PRESETS.find(
    p =>
      p.level === s.level
      && p.material === mat
      && p.rawVowelDirect === rawDirect
      && Math.abs(p.consonantLength - cLen) < 0.02
      && Math.abs(p.consonantGainDb - cGain) < 0.25,
  );
  return hit ? hit.step : null;
}

export function clarityPresetSettingsPatch(step: number): Partial<TandokuSettings> {
  const preset = CLARITY_BALANCE_PRESETS.find(p => p.step === step) ?? CLARITY_BALANCE_PRESETS[0];
  return {
    level: preset.level,
    material: preset.material === 5 - preset.level ? undefined : preset.material,
    consonantLength: preset.consonantLength === 1 ? undefined : preset.consonantLength,
    consonantGainDb: preset.consonantGainDb === 0 ? undefined : preset.consonantGainDb,
    rawVowelDirect: preset.rawVowelDirect ? true : undefined,
  };
}

export interface SourceCandidateInput {
  id: string;
  name: string;
  samples: Float32Array;
  sampleRate: number;
}

export interface SourceTrimSuggestion {
  startSample: number;
  endSample: number;
  startMs: number;
  endMs: number;
  leadSilenceMs: number;
  tailSilenceMs: number;
  normalizePeak: boolean;
  reason: 'silence' | 'clip' | 'quiet' | 'silence+normalize';
}

export interface SourceProfile {
  id: string;
  name: string;
  sampleRate: number;
  durationMs: number;
  audibleMs: number;
  steadyMs: number;
  leadSilenceMs: number;
  tailSilenceMs: number;
  sustained: boolean;
  f0: number | null;
  peak: number;
  rmsDb: number;
  crestDb: number;
  clipRatio: number;
  richness: number;
  tiltDb: number;
  aWeightedDb: number;
  centroidHz: number;
  spreadHz: number;
  kind: SourceKind;
  pitchShiftSemitones: number | null;
  /** Nearest standard voicebank base pitch (C3..C5) folded by octave; reused by multi-pitch/prefix.map. */
  recommendedBasePitchHz: number | null;
  recommendedBasePitchLabel: string | null;
  vowelScore: number;
  consonantScore: number;
  vowelReasons: SourceReasonCode[];
  consonantReasons: SourceReasonCode[];
  trimSuggestion: SourceTrimSuggestion | null;
}

export interface SourceRecommendation {
  profiles: SourceProfile[];
  bestVowelId: string | null;
  bestConsonantId: string | null;
  /** Set when another file in the rack outscores the current vowel source by >= 15 points. */
  currentVowelBetterCandidateId: string | null;
  /** Set when no consonant source is chosen and a distinct file scores >= 55. */
  currentConsonantCandidateId: string | null;
}

export type OneClickActionKind =
  | 'clarity'
  | 'vowel-mode'
  | 'flatten-pitch'
  | 'target-pitch'
  | 'trim-normalize';

export interface OneClickAction {
  kind: OneClickActionKind;
  group: 'settings' | 'pitch' | 'trim';
  fromValue: string;
  toValue: string;
}

export interface OneClickFixOptions {
  /** Opt-in: apply recommended `targetHz`. Defaults to false. */
  includePitch?: boolean;
  /** Opt-in: trim excessive silence and/or peak-normalize into a new buffer. Defaults to false. */
  includeTrim?: boolean;
}

export interface OneClickFixPlan {
  profile: SourceProfile;
  recommendedClarityStep: number;
  recommendedVowelMode: VowelMode;
  recommendedTargetHz: number | null;
  /** Default slider-only settings patch (clarity, vowelMode, flattenPitch). */
  settingsPatch: Partial<TandokuSettings>;
  /** Optional target pitch patch when pitch shift is large and sourceHz is automatic. */
  pitchPatch: Partial<TandokuSettings> | null;
  /** Optional non-destructive trim/normalize suggestion. */
  trimSuggestion: SourceTrimSuggestion | null;
  /** Human-readable change descriptors across all groups. */
  actions: OneClickAction[];
  /** True if default settings sliders would change. */
  defaultChanged: boolean;
  /** True if any action (settings, pitch, or trim) is available. */
  hasAnyChange: boolean;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BASE_PITCH_MIN_MIDI = 48; // C3
const BASE_PITCH_MAX_MIDI = 84; // C6
const MAX_SCAN_SEC = 6;
const MIN_VOWEL_SWAP_DELTA = 15;
const MIN_CONSONANT_RECOMMEND_SCORE = 55;
const MAX_TRIM_PAD_MS = 25;
const LEAD_SILENCE_TRIM_MS = 120;
const TAIL_SILENCE_TRIM_MS = 250;
const CLIP_THRESHOLD = 0.995;
const CLIP_RATIO_WARN = 0.001;
const QUIET_RMS_DB = -36;
const LARGE_PITCH_SHIFT_ST = 7;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function midiToHz(midi: number): number {
  return Math.round(440 * Math.pow(2, (midi - 69) / 12) * 100) / 100;
}

function midiToLabel(midi: number): string {
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

/** Picks the nearest C3..C5 note to `f0`, folding octaves when `f0` lies outside the range. */
export function snapToBasePitch(f0: number): { hz: number; label: string; midi: number } {
  const rawMidi = Math.round(69 + 12 * Math.log2(Math.max(20, f0) / 440));
  let midi = rawMidi;
  while (midi < BASE_PITCH_MIN_MIDI) midi += 12;
  while (midi > BASE_PITCH_MAX_MIDI) midi -= 12;
  return { hz: midiToHz(midi), label: midiToLabel(midi), midi };
}

function rmsOfSlice(x: Float32Array): number {
  if (x.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / x.length);
}

/**
 * Computes a bounded slice for very long recordings so scanning many rack files stays responsive.
 * Uses the original buffer directly when shorter than `MAX_SCAN_SEC`.
 */
function pickAnalysisSlice(samples: Float32Array, sampleRate: number): { slice: Float32Array; offset: number } {
  const maxLen = Math.round(sampleRate * MAX_SCAN_SEC);
  if (samples.length <= maxLen) return { slice: samples, offset: 0 };
  // Pick the loudest MAX_SCAN_SEC window aligned to 0.5 s hops.
  const hop = Math.max(1, Math.round(sampleRate * 0.5));
  let bestOffset = 0;
  let bestEnergy = -1;
  for (let off = 0; off + maxLen <= samples.length; off += hop) {
    let e = 0;
    const step = Math.max(1, Math.floor(maxLen / 2000));
    for (let i = off; i < off + maxLen; i += step) e += samples[i] * samples[i];
    if (e > bestEnergy) {
      bestEnergy = e;
      bestOffset = off;
    }
  }
  return { slice: samples.subarray(bestOffset, bestOffset + maxLen), offset: bestOffset };
}

/**
 * Analyses a single audio file for Easy Mode source recommendation and one-click optimization.
 * Reuses `analyzeSource`, `analyzeVowelTimbre`, and `spectrumFeatures`.
 */
export function analyzeSourceProfile(input: SourceCandidateInput, targetHz = 261.63): SourceProfile {
  const sr = Math.max(1, input.sampleRate);
  const totalSamples = input.samples.length;
  const durationMs = (totalSamples / sr) * 1000;

  if (totalSamples === 0) {
    return {
      id: input.id,
      name: input.name,
      sampleRate: sr,
      durationMs: 0,
      audibleMs: 0,
      steadyMs: 0,
      leadSilenceMs: 0,
      tailSilenceMs: 0,
      sustained: false,
      f0: null,
      peak: 0,
      rmsDb: -120,
      crestDb: 0,
      clipRatio: 0,
      richness: 0,
      tiltDb: -10,
      aWeightedDb: -6,
      centroidHz: 0,
      spreadHz: 0,
      kind: 'silent',
      pitchShiftSemitones: null,
      recommendedBasePitchHz: null,
      recommendedBasePitchLabel: null,
      vowelScore: 0,
      consonantScore: 0,
      vowelReasons: ['silent'],
      consonantReasons: ['silent'],
      trimSuggestion: null,
    };
  }

  const { slice, offset } = pickAnalysisSlice(input.samples, sr);
  const analysis = analyzeSource(slice, sr);

  // Use full-file bounds for lead/tail silence when not truncated; otherwise relative to slice.
  const fullStart = offset + analysis.start;
  const fullEnd = offset + analysis.end;
  const audibleMs = Math.max(0, ((analysis.end - analysis.start) / sr) * 1000);
  const steadyMs = Math.max(0, ((analysis.stableEnd - analysis.stableStart) / sr) * 1000);
  const leadSilenceMs = (fullStart / sr) * 1000;
  const tailSilenceMs = Math.max(0, ((totalSamples - fullEnd) / sr) * 1000);

  const audibleSlice = slice.subarray(analysis.start, Math.max(analysis.start, analysis.end));
  const steadySlice = slice.subarray(analysis.stableStart, Math.max(analysis.stableStart, analysis.stableEnd));
  const peak = analysis.peak;

  let clippedCount = 0;
  for (let i = 0; i < audibleSlice.length; i++) {
    if (Math.abs(audibleSlice[i]) >= CLIP_THRESHOLD) clippedCount++;
  }
  const clipRatio = audibleSlice.length > 0 ? clippedCount / audibleSlice.length : 0;

  const rmsSource = steadySlice.length >= Math.round(sr * 0.04) ? steadySlice : audibleSlice;
  const rms = rmsOfSlice(rmsSource);
  const rmsDb = rms > 1e-6 ? 20 * Math.log10(rms) : -120;
  const crestDb = rms > 1e-6 && peak > 1e-6 ? Math.max(0, 20 * Math.log10(peak / rms)) : 0;

  const isSilent = peak < 1e-4 || audibleMs < 30 || rmsDb < -65;

  const timbreSlice = steadySlice.length >= 64 ? steadySlice : audibleSlice;
  const timbre = isSilent || timbreSlice.length < 32
    ? { richness: 0, tiltDb: -10, sourcePeaks: [], aWeightedDb: -6 }
    : analyzeVowelTimbre(timbreSlice, sr, analysis.f0 ?? 220);

  const specSlice = audibleSlice.length >= 64 ? audibleSlice : slice;
  const spec = isSilent || specSlice.length < 64
    ? { bandsDb: [], centroidHz: 0, spreadHz: 0, tiltDbPerOct: 0 }
    : spectrumFeatures(specSlice.subarray(0, Math.min(specSlice.length, Math.round(sr * 0.8))), sr);

  const f0 = isSilent ? null : analysis.f0;
  const pitchShiftSemitones = f0 !== null && f0 > 0 && targetHz > 0
    ? 12 * Math.log2(targetHz / f0)
    : null;
  const basePitch = f0 !== null && f0 > 0 ? snapToBasePitch(f0) : null;

  // Classify material kind.
  let kind: SourceKind;
  if (isSilent) {
    kind = 'silent';
  } else if (f0 !== null && analysis.sustained && timbre.richness >= SINGLE_PATH_RICHNESS) {
    kind = 'voice-rich';
  } else if (f0 !== null && analysis.sustained) {
    kind = 'tonal-sparse';
  } else if (!analysis.sustained && audibleMs >= 50 && (crestDb >= 9.5 || audibleMs <= 380)) {
    kind = 'percussive-short';
  } else if (f0 === null) {
    kind = 'noisy-unpitched';
  } else {
    kind = 'percussive-short';
  }

  // Score vowel suitability (0..100).
  const vowelReasons: SourceReasonCode[] = [];
  let vowelScore = 0;
  if (isSilent) {
    vowelReasons.push('silent');
  } else {
    // 1. Steady duration (0..40)
    if (steadyMs >= 220) {
      vowelScore += 40;
      vowelReasons.push('steady-long');
    } else if (steadyMs >= 80) {
      vowelScore += Math.round(20 + ((steadyMs - 80) / 140) * 20);
    } else {
      vowelScore += Math.round(clamp(audibleMs / 120, 0, 1) * 14);
      vowelReasons.push('steady-short');
    }

    // 2. Pitch detection + shift distance (0..30)
    if (f0 !== null) {
      vowelScore += 18;
      vowelReasons.push('pitched');
      const absSt = Math.abs(pitchShiftSemitones ?? 0);
      if (absSt <= 5) vowelScore += 12;
      else if (absSt <= 9) vowelScore += 7;
      else {
        vowelScore += 1;
        vowelReasons.push('pitch-far');
      }
    } else {
      vowelReasons.push('unpitched');
    }

    // 3. Harmonic richness (0..22)
    vowelScore += Math.round(clamp(timbre.richness, 0, 1) * 22);
    if (timbre.richness >= SINGLE_PATH_RICHNESS) vowelReasons.push('harmonic-rich');
    else if (f0 !== null) vowelReasons.push('harmonic-sparse');

    // 4. Signal health (0..8)
    if (clipRatio <= CLIP_RATIO_WARN && rmsDb >= QUIET_RMS_DB) {
      vowelScore += 8;
    } else {
      if (clipRatio > CLIP_RATIO_WARN) {
        vowelScore -= 12;
        vowelReasons.push('clipped');
      }
      if (rmsDb < QUIET_RMS_DB) {
        vowelScore -= 8;
        vowelReasons.push('quiet');
      }
    }

    // Unpitched noise or very short percussive clips should trail tonal sustained sources.
    if (kind === 'noisy-unpitched') vowelScore -= 10;
    if (kind === 'percussive-short') vowelScore -= 8;
    vowelScore = Math.round(clamp(vowelScore, 0, 100));
  }

  // Score consonant suitability (0..100).
  const consonantReasons: SourceReasonCode[] = [];
  let consonantScore = 0;
  if (isSilent) {
    consonantReasons.push('silent');
  } else {
    // Unpitched / noisy / high-centroid material excels for consonant synthesis & bursts.
    if (f0 === null) {
      consonantScore += 38;
      consonantReasons.push('unpitched');
    } else if (timbre.richness < 0.35) {
      consonantScore += 20;
    } else {
      consonantScore += 8;
    }

    if (spec.centroidHz >= 1800) {
      consonantScore += 24;
      consonantReasons.push('noisy-bright');
    } else if (spec.centroidHz >= 1000) {
      consonantScore += 14;
    }

    if (crestDb >= 10 || !analysis.sustained) {
      consonantScore += 20;
      consonantReasons.push('percussive');
    } else if (crestDb >= 7) {
      consonantScore += 10;
    }

    if (audibleMs >= 40 && audibleMs <= 450) {
      consonantScore += 14;
    } else if (audibleMs > 450 && audibleMs <= 1200) {
      consonantScore += 7;
    }

    if (clipRatio > CLIP_RATIO_WARN) {
      consonantScore -= 10;
      consonantReasons.push('clipped');
    }
    if (rmsDb < QUIET_RMS_DB) {
      consonantScore -= 8;
      consonantReasons.push('quiet');
    }
    consonantScore = Math.round(clamp(consonantScore, 0, 100));
  }

  // Non-destructive trim/normalize suggestion.
  let trimSuggestion: SourceTrimSuggestion | null = null;
  if (!isSilent) {
    const needsTrim = leadSilenceMs > LEAD_SILENCE_TRIM_MS || tailSilenceMs > TAIL_SILENCE_TRIM_MS;
    const needsNormalize = clipRatio > CLIP_RATIO_WARN || peak > 0.99 || rmsDb < QUIET_RMS_DB;
    if (needsTrim || needsNormalize) {
      const padSamples = Math.round((MAX_TRIM_PAD_MS / 1000) * sr);
      const startSample = needsTrim ? Math.max(0, fullStart - padSamples) : 0;
      const endSample = needsTrim ? Math.min(totalSamples, fullEnd + padSamples) : totalSamples;
      const validRange = endSample - startSample >= Math.round(sr * 0.03);
      if (validRange) {
        if (needsTrim) vowelReasons.push('lead-tail-silence');
        const reason = needsTrim && needsNormalize
          ? 'silence+normalize'
          : needsTrim
            ? 'silence'
            : clipRatio > CLIP_RATIO_WARN || peak > 0.99
              ? 'clip'
              : 'quiet';
        trimSuggestion = {
          startSample,
          endSample,
          startMs: Math.round((startSample / sr) * 1000),
          endMs: Math.round((endSample / sr) * 1000),
          leadSilenceMs: Math.round(leadSilenceMs),
          tailSilenceMs: Math.round(tailSilenceMs),
          normalizePeak: needsNormalize,
          reason,
        };
      }
    }
  }

  return {
    id: input.id,
    name: input.name,
    sampleRate: sr,
    durationMs: Math.round(durationMs),
    audibleMs: Math.round(audibleMs),
    steadyMs: Math.round(steadyMs),
    leadSilenceMs: Math.round(leadSilenceMs),
    tailSilenceMs: Math.round(tailSilenceMs),
    sustained: analysis.sustained,
    f0,
    peak,
    rmsDb: Math.round(rmsDb * 10) / 10,
    crestDb: Math.round(crestDb * 10) / 10,
    clipRatio,
    richness: Math.round(timbre.richness * 1000) / 1000,
    tiltDb: Math.round(timbre.tiltDb * 10) / 10,
    aWeightedDb: Math.round(timbre.aWeightedDb * 10) / 10,
    centroidHz: Math.round(spec.centroidHz),
    spreadHz: Math.round(spec.spreadHz),
    kind,
    pitchShiftSemitones: pitchShiftSemitones !== null ? Math.round(pitchShiftSemitones * 10) / 10 : null,
    recommendedBasePitchHz: basePitch ? basePitch.hz : null,
    recommendedBasePitchLabel: basePitch ? basePitch.label : null,
    vowelScore,
    consonantScore,
    vowelReasons,
    consonantReasons,
    trimSuggestion,
  };
}

/** Scores and ranks all candidate audio files in the rack for vowel and consonant roles. */
export function recommendSources(
  inputs: SourceCandidateInput[],
  options: { targetHz?: number; currentVowelId?: string | null; currentConsonantId?: string | null } = {},
): SourceRecommendation {
  const targetHz = options.targetHz ?? 261.63;
  const profiles = inputs.map(item => analyzeSourceProfile(item, targetHz));
  const usable = profiles.filter(p => p.kind !== 'silent');

  const vowelRanked = [...usable].sort((a, b) => b.vowelScore - a.vowelScore);
  const bestVowel = vowelRanked[0] ?? null;

  const vowelRefId = options.currentVowelId ?? bestVowel?.id ?? null;
  const consonantRanked = [...usable]
    .filter(p => p.id !== vowelRefId)
    .sort((a, b) => b.consonantScore - a.consonantScore);
  const bestConsonant = consonantRanked[0] ?? null;

  // Suggest switching vowel source only when another candidate is meaningfully better.
  let currentVowelBetterCandidateId: string | null = null;
  if (bestVowel && options.currentVowelId && bestVowel.id !== options.currentVowelId) {
    const currentProfile = profiles.find(p => p.id === options.currentVowelId);
    if (!currentProfile || bestVowel.vowelScore - currentProfile.vowelScore >= MIN_VOWEL_SWAP_DELTA) {
      currentVowelBetterCandidateId = bestVowel.id;
    }
  }

  let currentConsonantCandidateId: string | null = null;
  if (!options.currentConsonantId && bestConsonant && bestConsonant.consonantScore >= MIN_CONSONANT_RECOMMEND_SCORE) {
    currentConsonantCandidateId = bestConsonant.id;
  }

  return {
    profiles,
    bestVowelId: bestVowel?.id ?? null,
    bestConsonantId: bestConsonant?.id ?? null,
    currentVowelBetterCandidateId,
    currentConsonantCandidateId,
  };
}

/** Maps a classified source kind to the recommended Easy Mode clarity balance step (0..5). */
export function recommendedClarityStepForKind(kind: SourceKind, currentSettings?: TandokuSettings): number {
  switch (kind) {
    case 'voice-rich':
      // Respect Raw Direct (step 0) when already selected on a rich vocal source.
      return currentSettings?.rawVowelDirect ? 0 : 1;
    case 'tonal-sparse':
      return 3;
    case 'percussive-short':
      return 3;
    case 'noisy-unpitched':
      return 4;
    case 'silent':
    default:
      return currentSettings ? (matchClarityBalanceStep(currentSettings) ?? 3) : 3;
  }
}

/**
 * Builds a non-destructive one-click optimization plan for the active vowel source.
 * By default, `settingsPatch` only touches settings sliders (`clarity`, `vowelMode`, `flattenPitch`).
 * `targetHz` pitch snapping and buffer trim/normalization are exposed as separate opt-in actions.
 */
export function buildOneClickFixPlan(
  profile: SourceProfile,
  settings: TandokuSettings,
  options: OneClickFixOptions = {},
): OneClickFixPlan {
  const recommendedClarityStep = recommendedClarityStepForKind(profile.kind, settings);
  const currentClarityStep = matchClarityBalanceStep(settings);
  const currentVowelMode: VowelMode = settings.vowelMode ?? 'loop';
  const recommendedVowelMode: VowelMode =
    !profile.sustained && profile.audibleMs >= 80
      ? 'stretch'
      : profile.steadyMs >= 180
        ? 'loop'
        : currentVowelMode;

  const settingsPatch: Partial<TandokuSettings> = {};
  const actions: OneClickAction[] = [];

  if (profile.kind !== 'silent') {
    // 1. Clarity balance preset (default group).
    if (currentClarityStep !== recommendedClarityStep) {
      Object.assign(settingsPatch, clarityPresetSettingsPatch(recommendedClarityStep));
      actions.push({
        kind: 'clarity',
        group: 'settings',
        fromValue: currentClarityStep !== null ? `${currentClarityStep}` : 'custom',
        toValue: `${recommendedClarityStep}`,
      });
    }

    // 2. Vowel mode ('loop' vs 'stretch') (default group).
    if (recommendedVowelMode !== currentVowelMode) {
      settingsPatch.vowelMode = recommendedVowelMode;
      actions.push({
        kind: 'vowel-mode',
        group: 'settings',
        fromValue: currentVowelMode,
        toValue: recommendedVowelMode,
      });
    }

    // 3. Pitch flattening (default group; skipped when user manually set sourceHz).
    if (settings.flattenPitch === false && !settings.sourceHz && profile.f0 !== null && profile.sustained) {
      settingsPatch.flattenPitch = true;
      actions.push({
        kind: 'flatten-pitch',
        group: 'settings',
        fromValue: 'off',
        toValue: 'on',
      });
    }
  }

  // 4. Optional target pitch snap (opt-in only; skipped when sourceHz is manually overridden).
  let recommendedTargetHz: number | null = null;
  let pitchPatch: Partial<TandokuSettings> | null = null;
  if (
    profile.kind !== 'silent'
    && !settings.sourceHz
    && profile.recommendedBasePitchHz !== null
    && profile.pitchShiftSemitones !== null
    && Math.abs(profile.pitchShiftSemitones) >= LARGE_PITCH_SHIFT_ST
    && Math.abs(settings.targetHz - profile.recommendedBasePitchHz) >= 1
  ) {
    recommendedTargetHz = profile.recommendedBasePitchHz;
    pitchPatch = { targetHz: recommendedTargetHz };
    actions.push({
      kind: 'target-pitch',
      group: 'pitch',
      fromValue: `${Math.round(settings.targetHz)} Hz`,
      toValue: `${profile.recommendedBasePitchLabel ?? ''} (${Math.round(recommendedTargetHz)} Hz)`.trim(),
    });
  }

  // 5. Optional trim / peak normalize (opt-in only; creates a new buffer without mutating the original).
  const trimSuggestion = profile.trimSuggestion;
  if (trimSuggestion) {
    actions.push({
      kind: 'trim-normalize',
      group: 'trim',
      fromValue: `0–${profile.durationMs} ms`,
      toValue: `${trimSuggestion.startMs}–${trimSuggestion.endMs} ms${trimSuggestion.normalizePeak ? ' + -1 dBFS' : ''}`,
    });
  }

  if (options.includePitch && pitchPatch) {
    Object.assign(settingsPatch, pitchPatch);
  }

  const defaultChanged = actions.some(a => a.group === 'settings');
  const hasAnyChange = actions.length > 0;

  return {
    profile,
    recommendedClarityStep,
    recommendedVowelMode,
    recommendedTargetHz,
    settingsPatch,
    pitchPatch,
    trimSuggestion,
    actions,
    defaultChanged,
    hasAnyChange,
  };
}

/**
 * Produces a new trimmed and optionally peak-normalized mono buffer without mutating the source.
 * Adds tiny 3 ms edge fades when trimmed so hard cuts never introduce clicks.
 */
export function applyTrimAndNormalize(
  samples: Float32Array,
  sampleRate: number,
  trim: SourceTrimSuggestion,
  targetPeakDb = -1,
): Float32Array {
  const from = Math.max(0, Math.min(samples.length, trim.startSample));
  const to = Math.max(from + 1, Math.min(samples.length, trim.endSample));
  const out = samples.slice(from, to);

  if (trim.normalizePeak && out.length > 0) {
    const p = peakOf(out);
    if (p > 1e-6) {
      const maxGain = dbToGain(24);
      const g = Math.min(maxGain, gainForPeak(p, targetPeakDb));
      if (Math.abs(g - 1) > 0.01) {
        for (let i = 0; i < out.length; i++) out[i] *= g;
      }
    }
  }

  const fade = Math.min(Math.round(sampleRate * 0.003), Math.floor(out.length / 4));
  if (fade > 1) {
    if (from > 0) {
      for (let i = 0; i < fade; i++) out[i] *= i / fade;
    }
    if (to < samples.length) {
      for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
    }
  }

  return out;
}
