import type { PhonemeBoundary } from './sequence.js';

/**
 * oto.ini template for standalone CV files, computed from the renderer's phoneme boundaries
 * (no analysis of the audio): every value comes from where the sounds were placed.
 */
export interface OtoEntry {
  filename: string;
  alias: string;
  offsetMs: number;
  /** Fixed (consonant) region, from the offset. */
  consonantMs: number;
  /** Negative = length from the offset (UTAU convention). */
  cutoffMs: number;
  preutterMs: number;
  overlapMs: number;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export function standaloneCvOto(filename: string, alias: string, phonemes: PhonemeBoundary[], sampleRate: number): OtoEntry {
  const toMs = (samples: number) => (samples / sampleRate) * 1000;
  const consonant = phonemes.find(p => p.kind === 'consonant');
  const voiced = phonemes.find(p => p.kind === 'vowel' || p.kind === 'moraic-nasal');
  if (!voiced) throw new Error(`no vowel in ${filename}`);
  const soundStart = toMs((consonant ?? voiced).start);
  const vowelStart = toMs(voiced.start);
  const vowelEnd = toMs(voiced.end);

  const offset = Math.max(0, soundStart - 10);
  const preutter = vowelStart - offset;
  // Overlap: a third of the consonant for CV (capped), a short fixed blend for bare vowels.
  const overlap = consonant ? Math.min(30, Math.max(5, preutter / 3)) : Math.min(10, preutter);
  const fixedEnd = Math.min(vowelEnd - 40, vowelStart + 60);
  const cutoffEnd = vowelEnd - 50;
  return {
    filename,
    alias,
    offsetMs: round1(offset),
    consonantMs: round1(Math.max(preutter + 10, fixedEnd - offset)),
    cutoffMs: round1(-(cutoffEnd - offset)),
    preutterMs: round1(preutter),
    overlapMs: round1(overlap),
  };
}

/**
 * Batchim ("a k", Korean KO CV): offset in the steady vowel, preutterance at the vowel-to-coda
 * boundary. A stop coda (unreleased closure) ends just into the silence; a held ㄴ ㅁ ㅇ ㄹ
 * murmur is the stretchable part, to near its end.
 */
export function batchimOto(filename: string, alias: string, phonemes: PhonemeBoundary[], sampleRate: number, sustained: boolean): OtoEntry {
  const toMs = (samples: number) => (samples / sampleRate) * 1000;
  const vowel = phonemes.find(p => p.kind === 'vowel');
  const coda = phonemes.find(p => p.kind === 'consonant');
  if (!vowel || !coda) throw new Error(`no vowel / coda in ${filename}`);
  const b = toMs(coda.start);
  const offset = Math.max(toMs(vowel.start) + 80, b - 160);
  const preutter = b - offset;
  const end = sustained ? toMs(coda.end) - 30 : b + 60;
  return {
    filename,
    alias,
    offsetMs: round1(offset),
    consonantMs: round1(preutter + (sustained ? 60 : 30)),
    cutoffMs: round1(-(end - offset)),
    preutterMs: round1(preutter),
    overlapMs: round1(Math.min(30, preutter / 3)),
  };
}

export function otoLine(e: OtoEntry): string {
  return `${e.filename}=${e.alias},${e.offsetMs},${e.consonantMs},${e.cutoffMs},${e.preutterMs},${e.overlapMs}`;
}

/** Problems a resampler would trip on; empty when the entry is usable. */
export function otoProblems(e: OtoEntry, fileMs: number): string[] {
  const problems: string[] = [];
  if (e.offsetMs < 0) problems.push('offset is negative');
  if (e.overlapMs > e.preutterMs) problems.push('overlap is after the preutterance');
  if (e.consonantMs <= e.preutterMs) problems.push('fixed region ends before the preutterance');
  if (e.cutoffMs >= 0 || -e.cutoffMs <= e.consonantMs) problems.push('cutoff is inside the fixed region');
  if (e.offsetMs - e.cutoffMs > fileMs + 0.5) problems.push('cutoff is past the end of the file');
  return problems;
}
