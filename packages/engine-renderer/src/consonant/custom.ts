/**
 * Custom consonants: specs the user builds from scratch or from a preset, with any segments in
 * any order. Everything read back (a preset pack, a saved workbench) goes through
 * sanitizeConsonantSpec, so a hand-edited or old file can never hand the renderer a broken spec.
 */
import type { ConsonantFamily, ConsonantSegment, ConsonantSpec, ResonatorGains, SegmentKind, VowelLinkedHz } from './types.js';

export const CONSONANT_FAMILIES: ConsonantFamily[] = ['voiceless-stop', 'voiced-stop', 'voiceless-fricative', 'voiced-fricative', 'affricate', 'sonorant'];
export const SEGMENT_KINDS: SegmentKind[] = ['closure', 'burst', 'frication', 'aspiration', 'voicing'];

/** Longest consonant name; names are what packs and the rack file name use. */
export const CUSTOM_CONSONANT_NAME_MAX = 12;
const MAX_SEGMENTS = 12;

/** A sensible new segment of each kind. */
export function newSegment(kind: SegmentKind): ConsonantSegment {
  switch (kind) {
    case 'closure': return { kind, durationMs: 40, levelDb: 0, voiceBar: false };
    case 'burst': return { kind, durationMs: 8, levelDb: -6, shape: 'diffuse-rising', peakHz: 'f2f3', lowpassHz: 0 };
    case 'frication': return {
      kind, durationMs: 80, levelDb: -8, riseMs: 15, fallMs: 10,
      gains: { a2: null, a3: null, a4: -6, a5: -3, a6: 0, ab: null }, r5Hz: 4500, r6Hz: 6500,
      highpassHz: 2500, lowpassHz: 10000, voicingDepth: 0, voiceBarDb: null,
    };
    case 'aspiration': return { kind, durationMs: 40, levelDb: -14, riseMs: 5, fallMs: 15 };
    case 'voicing': return { kind, durationMs: 40, levelDb: -6, formants: [300, 1500, 2500], toVowel: true, nasal: false, dip: false };
  }
}

/** A blank custom consonant: one voiced stretch into the vowel. */
export function blankCustomConsonant(id: string): ConsonantSpec {
  return { id, family: 'sonorant', segments: [newSegment('voicing')] };
}

/** Trimmed name, or why it can't be used ('empty' | 'long' | 'space' | 'taken'). */
export function checkConsonantName(name: string, taken: (id: string) => boolean): { id: string } | { error: 'empty' | 'long' | 'space' | 'taken' } {
  const id = name.trim();
  if (!id) return { error: 'empty' };
  if ([...id].length > CUSTOM_CONSONANT_NAME_MAX) return { error: 'long' };
  if (/\s/.test(id)) return { error: 'space' };
  if (taken(id)) return { error: 'taken' };
  return { id };
}

const num = (v: unknown, fallback: number, lo: number, hi: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const nullableNum = (v: unknown, fallback: number | null, lo: number, hi: number): number | null =>
  v === null ? null : typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const linkedHz = (v: unknown, fallback: VowelLinkedHz): VowelLinkedHz =>
  v === 'f2' || v === 'f3' || v === 'f4' || v === 'f2f3' ? v : num(v, typeof fallback === 'number' ? fallback : 2000, 50, 20000);

function sanitizeSegment(value: unknown): ConsonantSegment | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Record<string, unknown>;
  if (!SEGMENT_KINDS.includes(s.kind as SegmentKind)) return null;
  const d = newSegment(s.kind as SegmentKind);
  const base = { durationMs: num(s.durationMs, d.durationMs, 1, 1000), levelDb: num(s.levelDb, d.levelDb, -60, 12) };
  switch (d.kind) {
    case 'closure': return { ...d, ...base, voiceBar: bool(s.voiceBar, d.voiceBar) };
    case 'burst': return {
      ...d, ...base,
      shape: s.shape === 'compact' || s.shape === 'diffuse-rising' || s.shape === 'diffuse-falling' ? s.shape : d.shape,
      peakHz: linkedHz(s.peakHz, d.peakHz),
      lowpassHz: num(s.lowpassHz, d.lowpassHz, 0, 20000),
    };
    case 'frication': {
      const g = (s.gains && typeof s.gains === 'object' ? s.gains : {}) as Record<string, unknown>;
      const gains = Object.fromEntries((Object.keys(d.gains) as Array<keyof ResonatorGains>)
        .map(k => [k, nullableNum(g[k], d.gains[k], -80, 24)])) as unknown as ResonatorGains;
      return {
        ...d, ...base, gains,
        riseMs: num(s.riseMs, d.riseMs, 0, 1000), fallMs: num(s.fallMs, d.fallMs, 0, 1000),
        r5Hz: num(s.r5Hz, d.r5Hz, 50, 20000), r6Hz: num(s.r6Hz, d.r6Hz, 50, 20000),
        highpassHz: num(s.highpassHz, d.highpassHz, 0, 20000), lowpassHz: num(s.lowpassHz, d.lowpassHz, 0, 20000),
        voicingDepth: num(s.voicingDepth, d.voicingDepth, 0, 1),
        voiceBarDb: nullableNum(s.voiceBarDb, d.voiceBarDb, -60, 12),
      };
    }
    case 'aspiration': return { ...d, ...base, riseMs: num(s.riseMs, d.riseMs, 0, 1000), fallMs: num(s.fallMs, d.fallMs, 0, 1000) };
    case 'voicing': {
      const f = s.formants;
      const formants: [number, number, number] | 'vowel' = f === 'vowel'
        ? 'vowel'
        : Array.isArray(f) && f.length === 3
          ? [num(f[0], 300, 50, 8000), num(f[1], 1500, 50, 8000), num(f[2], 2500, 50, 8000)]
          : d.formants;
      return { ...d, ...base, formants, toVowel: bool(s.toVowel, d.toVowel), nasal: bool(s.nasal, d.nasal), dip: bool(s.dip, d.dip) };
    }
  }
}

/** A well-formed copy of a spec read from outside, or null when it has no name or no usable segment. */
export function sanitizeConsonantSpec(value: unknown): ConsonantSpec | null {
  if (!value || typeof value !== 'object') return null;
  const c = value as Record<string, unknown>;
  if (typeof c.id !== 'string' || !c.id.trim() || !Array.isArray(c.segments)) return null;
  const segments = c.segments.map(sanitizeSegment).filter((s): s is ConsonantSegment => s !== null).slice(0, MAX_SEGMENTS);
  if (!segments.length) return null;
  const family = CONSONANT_FAMILIES.includes(c.family as ConsonantFamily) ? (c.family as ConsonantFamily) : 'sonorant';
  return { id: c.id.trim().slice(0, 32), family, segments };
}

export const MAX_CONSONANT_SEGMENTS = MAX_SEGMENTS;
