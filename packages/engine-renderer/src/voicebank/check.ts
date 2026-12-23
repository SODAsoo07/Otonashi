import { spectrumDistance, spectrumFeatures } from '../consonant/measure.js';
import type { ConsonantFamily } from '../consonant/types.js';
import { LEVEL_RATIO_RANGE } from './japanese.js';
import { otoProblems, type OtoEntry } from './oto.js';
import type { PhonemeBoundary } from './sequence.js';
import type { SourceAnalysis } from './analysis.js';
import type { VowelMode } from './vowel.js';

/**
 * 음원 점검 (voicebank check): what would make the exported bank fail or sound wrong in
 * UTAU / OpenUtau. Errors block the M2 gate; warnings point at entries worth a listen.
 * Messages are English; the UI localizes by `code`.
 */
export type CheckCode =
  | 'clipped'
  | 'silent'
  | 'missing'
  | 'oto-invalid'
  | 'level-ratio'
  | 'short-vowel'
  | 'source-not-sustained'
  | 'source-unpitched'
  /** CVVC: a VC/VV alias's vowel does not match the same vowel in the CV files. */
  | 'seam';

export interface CheckIssueMetrics {
  /** For `level-ratio`: measured consonant-to-vowel RMS ratio (dB) and expected [lo, hi] range. */
  ratioDb?: number;
  expectedRangeDb?: [number, number];
  /** For `short-vowel`: measured vowel duration in ms. */
  vowelMs?: number;
  /** For `seam`: measured level difference (dB) and spectral distance at the join. */
  levelDiffDb?: number;
  spectrumDistance?: number;
}

export interface CheckIssue {
  severity: 'error' | 'warning';
  code: CheckCode;
  /** Entry alias, or undefined for bank-wide issues. */
  alias?: string;
  message: string;
  /** Optional structured measurements enabling safe automatic remediation in Easy Mode. */
  metrics?: CheckIssueMetrics;
}

export interface CheckVoicebankOptions {
  /** Current bank vowel mode; when 'stretch' covers a >= 80 ms tail, short-loop warnings do not apply. */
  vowelMode?: VowelMode;
  /** Prepared vowel tail length in samples (used with `vowelMode === 'stretch'`). */
  tailLengthSamples?: number;
}

export interface VoicebankCheck {
  errors: number;
  warnings: number;
  issues: CheckIssue[];
}

export interface CheckedEntry {
  alias: string;
  samples: Float32Array | null;
  sampleRate: number;
  phonemes: PhonemeBoundary[];
  family: ConsonantFamily | null;
  oto: OtoEntry | null;
}

const dbRms = (x: Float32Array) => {
  let s = 0;
  for (const v of x) s += v * v;
  return 10 * Math.log10(s / Math.max(1, x.length) + 1e-20);
};

/** Consonant loudness from its audible 5 ms frames only, so a silent closure doesn't count. */
function audibleRmsDb(x: Float32Array, sampleRate: number): number {
  const hop = Math.max(1, Math.round(sampleRate * 0.005));
  let sum = 0;
  let n = 0;
  for (let i = 0; i + hop <= x.length; i += hop) {
    let s = 0;
    for (let j = i; j < i + hop; j++) s += x[j] * x[j];
    if (s / hop > 1e-6) {
      sum += s;
      n += hop;
    }
  }
  return n > 0 ? 10 * Math.log10(sum / n) : -120;
}

export function checkVoicebank(entries: CheckedEntry[], analysis: SourceAnalysis, options?: CheckVoicebankOptions): VoicebankCheck {
  const issues: CheckIssue[] = [];
  const stretchCoversTail =
    options?.vowelMode === 'stretch'
    && options.tailLengthSamples !== undefined
    && options.tailLengthSamples >= Math.round(analysis.sampleRate * 0.08);
  if (!analysis.sustained && !stretchCoversTail) {
    issues.push({ severity: 'warning', code: 'source-not-sustained', message: 'The vowel source has no steady part longer than 80 ms; vowels are looped from a very short stretch.' });
  }
  if (analysis.f0 === null) {
    issues.push({ severity: 'warning', code: 'source-unpitched', message: 'No pitch found in the vowel source; it was not pitched to the target.' });
  }

  for (const e of entries) {
    if (!e.samples || e.samples.length === 0 || !e.oto) {
      issues.push({ severity: 'error', code: 'missing', alias: e.alias, message: 'Entry was not rendered.' });
      continue;
    }
    let peak = 0;
    for (const v of e.samples) peak = Math.max(peak, Math.abs(v));
    if (peak >= 0.999) issues.push({ severity: 'error', code: 'clipped', alias: e.alias, message: `Peak ${peak.toFixed(3)} reaches full scale.` });

    const voiced = e.phonemes.find(p => p.kind === 'vowel' || p.kind === 'moraic-nasal');
    if (!voiced) {
      issues.push({ severity: 'error', code: 'missing', alias: e.alias, message: 'Entry has no vowel.' });
      continue;
    }
    const vowel = e.samples.subarray(voiced.start, voiced.end);
    const vowelDb = dbRms(vowel);
    if (vowelDb < -40) issues.push({ severity: 'error', code: 'silent', alias: e.alias, message: `Vowel is nearly silent (${vowelDb.toFixed(1)} dBFS).` });
    const vowelMs = ((voiced.end - voiced.start) / e.sampleRate) * 1000;
    if (vowelMs < 200) {
      issues.push({
        severity: 'warning',
        code: 'short-vowel',
        alias: e.alias,
        message: `Vowel is ${vowelMs.toFixed(0)} ms; resamplers need room to stretch.`,
        metrics: { vowelMs },
      });
    }

    const consonant = e.phonemes.find(p => p.kind === 'consonant');
    if (consonant && e.family) {
      const ratio = audibleRmsDb(e.samples.subarray(consonant.start, consonant.end), e.sampleRate) - vowelDb;
      const [lo, hi] = LEVEL_RATIO_RANGE[e.family];
      if (ratio < lo || ratio > hi) {
        issues.push({
          severity: 'warning',
          code: 'level-ratio',
          alias: e.alias,
          message: `Consonant is ${ratio.toFixed(1)} dB against the vowel (expected ${lo} to ${hi} dB).`,
          metrics: { ratioDb: ratio, expectedRangeDb: [lo, hi] },
        });
      }
    }

    for (const problem of otoProblems(e.oto, (e.samples.length / e.sampleRate) * 1000)) {
      issues.push({ severity: 'error', code: 'oto-invalid', alias: e.alias, message: `oto.ini: ${problem}.` });
    }
  }

  return {
    errors: issues.filter(i => i.severity === 'error').length,
    warnings: issues.filter(i => i.severity === 'warning').length,
    issues,
  };
}

/** One VC/VV alias's vowel part and the CV files' steady stretch of the same vowel. */
export interface SeamSample {
  alias: string;
  part: Float32Array;
  reference: Float32Array | null;
  sampleRate: number;
}

/** Beyond these, the join between a CV note and the following VC (or a VV) is audible. */
export const SEAM_LEVEL_DB = 3;
export const SEAM_SPECTRUM = 8;

/**
 * M4 seam check: where a CV's vowel hands over to a VC alias (or a VV starts a new vowel), the
 * two recordings of the same vowel should match in loudness and spectrum; a jump in either is
 * what a listener hears as a seam. A vowel made from a found sound shimmers a little by itself,
 * and the resampler may join at any moment of it, so the part is compared with the closest
 * same-length window of the reference vowel, not one fixed window.
 */
export function checkSeams(samples: SeamSample[]): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const refWindows = new Map<string, ReturnType<typeof spectrumFeatures>[]>();
  const refIds = new Map<Float32Array, number>();
  for (const s of samples) {
    if (!s.reference || s.reference.length < 64 || s.part.length < 64) {
      issues.push({ severity: 'warning', code: 'seam', alias: s.alias, message: 'Seam not checked: vowel part too short or no reference vowel.' });
      continue;
    }
    const levelDiff = dbRms(s.part) - dbRms(s.reference);
    if (!refIds.has(s.reference)) refIds.set(s.reference, refIds.size);
    const width = Math.min(s.part.length, s.reference.length);
    const key = `${refIds.get(s.reference)}:${width}`;
    if (!refWindows.has(key)) {
      const hop = Math.max(1, Math.round(s.sampleRate * 0.02));
      const windows: ReturnType<typeof spectrumFeatures>[] = [];
      for (let i = 0; i + width <= s.reference.length; i += hop) windows.push(spectrumFeatures(s.reference.subarray(i, i + width), s.sampleRate));
      refWindows.set(key, windows);
    }
    const part = spectrumFeatures(s.part, s.sampleRate);
    const windows = refWindows.get(key)!;
    let distance = Infinity;
    for (let i = 0; i < windows.length; i++) {
      const d = spectrumDistance(part, windows[i]);
      if (d < distance) distance = d;
    }
    if (Math.abs(levelDiff) > SEAM_LEVEL_DB || distance > SEAM_SPECTRUM) {
      issues.push({
        severity: 'warning',
        code: 'seam',
        alias: s.alias,
        message: `Vowel differs from the CV files at the join (${levelDiff >= 0 ? '+' : ''}${levelDiff.toFixed(1)} dB, spectrum distance ${distance.toFixed(1)}).`,
        metrics: { levelDiffDb: levelDiff, spectrumDistance: distance },
      });
    }
  }
  return issues;
}
