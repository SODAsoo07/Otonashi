import { findConsonantPreset } from '../consonant/presets.js';
import { renderConsonant } from '../consonant/render.js';
import type { ConsonantSpec } from '../consonant/types.js';
import { JAPANESE_VOWEL_FORMANTS, type JapaneseVowel } from '../consonant/vowels.js';
import { extendLoop, renderVowel, type PreparedVowelSource } from './vowel.js';

/**
 * Phoneme-sequence renderer (M2): one recording-list line in, continuous audio and phoneme
 * boundaries out. Standalone CV, CVVC and VCV differ only in their lists and oto templates.
 */
export type Phoneme =
  | { kind: 'rest'; ms: number }
  | { kind: 'consonant'; id: string; spec?: ConsonantSpec }
  | { kind: 'vowel'; vowel: JapaneseVowel; ms: number }
  /** Moraic nasal ん: a sustained nasal murmur on the vowel source. */
  | { kind: 'moraic-nasal'; ms: number };

export interface PhonemeBoundary {
  label: string;
  kind: Phoneme['kind'];
  start: number;
  end: number;
}

export interface SequenceContext {
  vowelSource: PreparedVowelSource;
  /** Optional found sound used as consonant noise (burst / frication / aspiration). */
  consonantNoise?: Float32Array;
  /** Inanimate-to-voice amount 0..5 (see renderVowel). */
  level: number;
  /** Vowel reference loudness (dBFS); consonant presets are relative to it. */
  vowelRmsDb: number;
  seed: number;
  /** Multiplies CV transition lengths (easy-mode "transition speed"; 1 = preset). */
  transitionScale?: number;
}

export interface SequenceResult {
  samples: Float32Array;
  sampleRate: number;
  phonemes: PhonemeBoundary[];
}

/** F2 where a CV transition starts, by place of articulation; null = no transition. */
export function consonantLocus(id: string, vowel: JapaneseVowel): { f2: number; ms: number } | null {
  const v = JAPANESE_VOWEL_FORMANTS[vowel];
  if (['p', 'b', 'm', 'ɸ', 'w'].includes(id)) return { f2: 1000, ms: 45 };
  if (['t', 'd', 'n', 's', 'z', 'ts', 'r'].includes(id)) return { f2: 1800, ms: id === 'r' ? 35 : 45 };
  if (['k', 'g'].includes(id)) return { f2: v.f2 + (v.f3 - v.f2) * 0.25, ms: 45 };
  if (['sh', 'j', 'ch', 'ç', 'y'].includes(id)) return { f2: 2200, ms: id === 'y' ? 30 : 40 };
  return null;
}

const OVERLAP_MS = 5;

export function renderPhonemeSequence(line: Phoneme[], ctx: SequenceContext): SequenceResult {
  const sr = ctx.vowelSource.sampleRate;
  const ms = (x: number) => Math.round((x / 1000) * sr);
  const voice = extendLoop(ctx.vowelSource.loop, sr * 2, sr);
  const pieces: Array<{ samples: Float32Array; overlap: number; label: string; kind: Phoneme['kind'] }> = [];

  line.forEach((ph, index) => {
    const next = line[index + 1];
    const prev = line[index - 1];
    const seed = (ctx.seed + 7919 * (index + 1)) >>> 0;
    if (ph.kind === 'rest') {
      pieces.push({ samples: new Float32Array(ms(ph.ms)), overlap: 0, label: '_', kind: 'rest' });
      return;
    }
    if (ph.kind === 'consonant') {
      const spec = ph.spec ?? findConsonantPreset(ph.id);
      if (!spec) throw new Error(`no consonant preset for "${ph.id}"`);
      const vowel = next?.kind === 'vowel' ? next.vowel : 'a';
      const r = renderConsonant(spec, {
        sampleRate: sr, vowel: JAPANESE_VOWEL_FORMANTS[vowel], f0: ctx.vowelSource.f0, vowelRmsDb: ctx.vowelRmsDb, seed,
      }, { noise: ctx.consonantNoise, voice });
      blendSourceAttackIntoBurst(r.samples, r.segments, ctx);
      pieces.push({ samples: r.samples, overlap: 0, label: ph.id, kind: 'consonant' });
      return;
    }
    if (ph.kind === 'moraic-nasal') {
      const spec = findConsonantPreset('N')!;
      const scaled: ConsonantSpec = { ...spec, segments: spec.segments.map(s => ({ ...s, durationMs: ph.ms })) };
      const r = renderConsonant(scaled, {
        sampleRate: sr, vowel: JAPANESE_VOWEL_FORMANTS.u, f0: ctx.vowelSource.f0, vowelRmsDb: ctx.vowelRmsDb, seed,
      }, { voice });
      pieces.push({ samples: r.samples, overlap: 0, label: 'N', kind: 'moraic-nasal' });
      return;
    }
    const afterConsonant = prev?.kind === 'consonant';
    const locus = afterConsonant ? consonantLocus(prev.id, ph.vowel) : null;
    const samples = renderVowel(ctx.vowelSource, {
      durationMs: ph.ms + (afterConsonant ? OVERLAP_MS : 0),
      formants: JAPANESE_VOWEL_FORMANTS[ph.vowel],
      level: ctx.level,
      locusF2: locus?.f2,
      transitionMs: locus ? locus.ms * (ctx.transitionScale ?? 1) : undefined,
      withAttack: !afterConsonant,
      loopOffset: seed % Math.max(1, ctx.vowelSource.loop.length),
      rmsDb: ctx.vowelRmsDb,
    });
    pieces.push({ samples, overlap: afterConsonant ? ms(OVERLAP_MS) : 0, label: ph.vowel, kind: 'vowel' });
  });

  // Lay pieces end to end; a vowel after a consonant starts `overlap` early and is summed in.
  let total = 0;
  for (const p of pieces) total += p.samples.length - p.overlap;
  const out = new Float32Array(Math.max(1, total));
  const phonemes: PhonemeBoundary[] = [];
  let cursor = 0;
  for (const p of pieces) {
    const at = Math.max(0, cursor - p.overlap);
    for (let i = 0; i < p.samples.length && at + i < out.length; i++) out[at + i] += p.samples[i];
    phonemes.push({ label: p.label, kind: p.kind, start: cursor, end: at + p.samples.length });
    cursor = at + p.samples.length;
  }
  return { samples: out, sampleRate: sr, phonemes };
}

/**
 * Below level 5, stop/affricate bursts take on the vowel source's own attack (a tap, a click),
 * so consonants keep the found sound's texture: level 0 = the source attack, 5 = synthetic burst.
 */
function blendSourceAttackIntoBurst(samples: Float32Array, segments: Array<{ kind: string; startSample: number; endSample: number }>, ctx: SequenceContext): void {
  const amount = 1 - Math.max(0, Math.min(1, ctx.level / 5));
  const attack = ctx.vowelSource.attack;
  if (amount <= 0 || attack.length < 8) return;
  for (const seg of segments) {
    if (seg.kind !== 'burst') continue;
    const n = seg.endSample - seg.startSample;
    const piece = attack.subarray(0, Math.min(n, attack.length));
    const rms = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / Math.max(1, x.length));
    const target = rms(samples.subarray(seg.startSample, seg.endSample));
    const have = rms(piece);
    if (have < 1e-9 || target < 1e-9) continue;
    const g = target / have;
    for (let i = 0; i < n; i++) {
      const src = i < piece.length ? piece[i] * g * (1 - i / n) : 0;
      samples[seg.startSample + i] = samples[seg.startSample + i] * (1 - amount) + src * amount;
    }
  }
}
