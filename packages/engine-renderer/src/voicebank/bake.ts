import type { PhonemeBoundary } from './sequence.js';

/**
 * "Baking" (M2): a cell whose waveform was edited by hand (studio trim / fade / EQ) is fixed as
 * audio. It is no longer re-rendered, but its oto still needs phoneme boundaries, so the
 * rendered boundaries are carried over to the edited audio by finding how far it moved.
 */
export interface BakedEntry {
  /** Mono, 44.1 kHz, before the bank-wide gain (so it is levelled like every other cell). */
  samples: Float32Array;
  phonemes: PhonemeBoundary[];
}

function envelope(x: Float32Array, hop: number): Float32Array {
  const n = Math.floor(x.length / hop);
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let s = 0;
    for (let i = k * hop; i < (k + 1) * hop; i++) s += x[i] * x[i];
    out[k] = Math.sqrt(s / hop);
  }
  return out;
}

/**
 * Lag (samples) at which `edited` best lines up with `original`, from their 5 ms RMS envelopes,
 * searched within ±maxShiftMs. Positive = the edited audio starts later (e.g. silence added),
 * negative = earlier (e.g. the lead-in was trimmed).
 */
export function findBakeShift(original: Float32Array, edited: Float32Array, sampleRate: number, maxShiftMs = 400): number {
  const hop = Math.max(1, Math.round(sampleRate * 0.005));
  const a = envelope(original, hop);
  const b = envelope(edited, hop);
  const maxLag = Math.round(maxShiftMs / 5);
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let num = 0;
    let ea = 0;
    let eb = 0;
    for (let k = 0; k < a.length; k++) {
      const j = k + lag;
      if (j < 0 || j >= b.length) continue;
      num += a[k] * b[j];
      ea += a[k] * a[k];
      eb += b[j] * b[j];
    }
    const score = ea > 0 && eb > 0 ? num / Math.sqrt(ea * eb) : -Infinity;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = lag;
    }
  }
  return best * hop;
}

/** The rendered boundaries moved onto the edited audio and clamped to its length. */
export function alignBakedPhonemes(original: Float32Array, edited: Float32Array, phonemes: PhonemeBoundary[], sampleRate: number): PhonemeBoundary[] {
  const shift = findBakeShift(original, edited, sampleRate);
  const clamp = (v: number) => Math.max(0, Math.min(edited.length, v + shift));
  return phonemes.map(p => ({ ...p, start: clamp(p.start), end: clamp(p.end) }));
}

/**
 * Expands alias-keyed baked CV entries (e.g. Japanese "か" or Korean "ga") into phoneme-pair keys
 * (`"k a"`, `"ㄱ a"`) so `renderPhonemeSequence` can splice preserved original CV onsets into
 * VCV / CVVC / ARPAsing recording lines and multilingual singing previews.
 */
export function indexBakedCvsForSequence(
  baked: Record<string, BakedEntry> | undefined,
  entries: ReadonlyArray<{
    alias: string;
    consonant?: string | null;
    consonantSpec?: { id: string } | null;
    vowel?: string | null;
    korean?: string | null;
    glide?: unknown;
    coda?: unknown;
  }>,
): Record<string, BakedEntry> | undefined {
  if (!baked || Object.keys(baked).length === 0) return undefined;
  const out: Record<string, BakedEntry> = { ...baked };
  for (const e of entries) {
    if (e.glide || e.coda) continue;
    const hit = baked[e.alias];
    if (!hit) continue;
    const vKey = e.korean ?? e.vowel;
    if (!vKey) continue;
    if (e.consonant) out[`${e.consonant} ${vKey}`] = hit;
    if (e.consonantSpec?.id) out[`${e.consonantSpec.id} ${vKey}`] = hit;
  }
  return out;
}
