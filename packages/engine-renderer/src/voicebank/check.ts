import type { ConsonantFamily } from '../consonant/types.js';
import { LEVEL_RATIO_RANGE } from './japanese.js';
import { otoProblems, type OtoEntry } from './oto.js';
import type { PhonemeBoundary } from './sequence.js';
import type { SourceAnalysis } from './analysis.js';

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
  | 'source-unpitched';

export interface CheckIssue {
  severity: 'error' | 'warning';
  code: CheckCode;
  /** Entry alias, or undefined for bank-wide issues. */
  alias?: string;
  message: string;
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

export function checkVoicebank(entries: CheckedEntry[], analysis: SourceAnalysis): VoicebankCheck {
  const issues: CheckIssue[] = [];
  if (!analysis.sustained) {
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
    if (vowelMs < 200) issues.push({ severity: 'warning', code: 'short-vowel', alias: e.alias, message: `Vowel is ${vowelMs.toFixed(0)} ms; resamplers need room to stretch.` });

    const consonant = e.phonemes.find(p => p.kind === 'consonant');
    if (consonant && e.family) {
      const ratio = audibleRmsDb(e.samples.subarray(consonant.start, consonant.end), e.sampleRate) - vowelDb;
      const [lo, hi] = LEVEL_RATIO_RANGE[e.family];
      if (ratio < lo || ratio > hi) {
        issues.push({ severity: 'warning', code: 'level-ratio', alias: e.alias, message: `Consonant is ${ratio.toFixed(1)} dB against the vowel (expected ${lo} to ${hi} dB).` });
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
