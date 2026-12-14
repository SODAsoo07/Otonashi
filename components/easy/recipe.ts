import { DEFAULT_TANDOKU_SETTINGS, type TandokuSettings } from '../../packages/engine-renderer/src/voicebank/build';
import type { ConsonantSpec } from '../../packages/engine-renderer/src/consonant/types';
import type { JapaneseVowel } from '../../packages/engine-renderer/src/consonant/vowels';
import type { PhonemeBoundary } from '../../packages/engine-renderer/src/voicebank/sequence';
import type { CellTract } from '../../packages/engine-renderer/src/voicebank/tractVowel';
import type { TractShape } from '../../packages/engine-renderer/src/tract';

/**
 * "Open in advanced": one easy-mode cell's consonant handed to the consonant generator's
 * structured mode. The edited spec comes back as that cell's `consonant` override.
 */
export interface ConsonantEditRequest {
  /** Changes on every open, so reopening the same cell reloads it. */
  token: number;
  alias: string;
  consonantId: string;
  /** Shown instead of the alias / consonant id (a Korean cell: its Hangul syllable and jamo). */
  label?: string;
  consonantLabel?: string;
  vowel: JapaneseVowel;
  /** The cell's current consonant (override or preset, with its easy edits applied). */
  spec: ConsonantSpec;
  /** Easy-mode sources, preselected so the preview sounds like the bank. */
  noiseSourceId: string | null;
  voiceSourceId: string | null;
  /**
   * The bank's consonant length and level, already applied to `spec` so the editor shows what
   * the bank renders; taken back out of the returned spec (see withoutBankConsonant).
   */
  bankLengthFactor: number;
  bankLevelDb: number;
}

/**
 * "Open in the tract tab": a vowel as tract-tab articulator tracks, either one cell's or the
 * bank's shape for that vowel (every CV cell and VC / VV / VCV line that sings it). The tract tab
 * edits the tracks and previews through the easy-mode engine (`render`, `live`), so what it plays
 * is what the bank gets; the tracks come back as parameters (the cell's `tract` override or the
 * bank's `vowelTracts`), not audio.
 */
export interface TractCellEditRequest {
  /** Changes on every open, so reopening the same cell reloads it. */
  token: number;
  target: 'cell' | 'vowel';
  /** The cell's alias (its override key), or the vowel's own cell's alias for a bank vowel. */
  alias: string;
  /** Shown in the tract tab instead of the alias (the Hangul syllable). */
  label?: string;
  /** The vowel key in its language's set (Japanese a i u e o; Korean a eo o u eu i e). */
  vowel: string;
  /** Which language's vowels (bank shapes are kept per language). */
  vowelSet: 'ja' | 'ko';
  /** The tracks to edit (what the cell / vowel uses now). */
  tract: CellTract;
  /** What it uses with nothing kept; a return equal to this keeps nothing. */
  base: CellTract;
  /** The cell's vowel strength; editable in the tract tab for a cell only. */
  level: number;
  /** Renders the cell (or the vowel's own cell) with these tracks and strength (44.1 kHz, before bank gain). */
  render: (tract: CellTract, level: number) => TractCellRender;
  /** A short looping steady vowel for one shape, for live sound while dragging. */
  live: (shape: TractShape, gender: number, level: number) => { samples: Float32Array; sampleRate: number };
}

export interface TractCellRender {
  samples: Float32Array;
  sampleRate: number;
  /** Where the vowel starts in `samples`, seconds (keyframe ms are counted from here). */
  vowelStartSec: number;
}

/**
 * "Edit in studio" (baking): one cell's audio handed to the studio. Whatever rack file is
 * selected when the user bakes becomes that cell's audio.
 */
export interface BakeRequest {
  alias: string;
  /** The rack file the cell was exported to. */
  fileId: string;
  /** Bank gain the cell was exported at. */
  gain: number;
  /** The cell before editing (pre-gain, 44.1 kHz) and its boundaries, to realign after the edit. */
  original: Float32Array;
  phonemes: PhonemeBoundary[];
}

/**
 * The easy-mode recipe: everything needed to re-render the same voicebank. Audio is not stored
 * here; sources are file-rack ids, and the project file bundles the rack audio.
 */
/** What the export holds: standalone CV, Japanese CVVC / VCV, or Korean CVVC. */
export type EasyBankFormat = 'tandoku' | 'cvvc' | 'vcv' | 'ko-cvvc';
/** The bank's language: Japanese or Korean (KO CV / KO CVVC). */
export type EasyBankLanguage = 'ja' | 'ko';

export interface EasyRecipe {
  schema: 'otonashi-easy-1';
  /** Missing in recipes saved before M4: standalone. */
  format?: EasyBankFormat;
  /** Missing: Japanese. */
  language?: EasyBankLanguage;
  /** Korean CVVC's coda-to-onset transition aliases. Defaults to included. */
  includeCc?: boolean;
  /** Renderer the recipe was last rendered with; a mismatch means the sound may differ. */
  rendererVersion: string;
  vowelSourceId: string | null;
  consonantSourceId: string | null;
  settings: TandokuSettings;
}

/** Bump when a change to the M1/M2 renderers alters the sound of an existing recipe. */
export const EASY_RENDERER_VERSION = 'm5.5';

export const createDefaultEasyRecipe = (): EasyRecipe => ({
  schema: 'otonashi-easy-1',
  rendererVersion: EASY_RENDERER_VERSION,
  format: 'tandoku',
  vowelSourceId: null,
  consonantSourceId: null,
  settings: { ...DEFAULT_TANDOKU_SETTINGS, seed: Math.floor(Math.random() * 1e9), overrides: {} },
});

/** Accepts a recipe read from a project file; anything unusable falls back to defaults. */
export function sanitizeEasyRecipe(value: unknown): EasyRecipe | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Partial<EasyRecipe>;
  if (r.schema !== 'otonashi-easy-1' || !r.settings) return null;
  return {
    schema: 'otonashi-easy-1',
    rendererVersion: typeof r.rendererVersion === 'string' ? r.rendererVersion : 'unknown',
    format: r.format === 'cvvc' || r.format === 'vcv' || r.format === 'ko-cvvc' ? r.format : 'tandoku',
    language: r.language === 'ko' ? 'ko' : 'ja',
    includeCc: r.includeCc !== false,
    vowelSourceId: typeof r.vowelSourceId === 'string' ? r.vowelSourceId : null,
    consonantSourceId: typeof r.consonantSourceId === 'string' ? r.consonantSourceId : null,
    settings: { ...DEFAULT_TANDOKU_SETTINGS, ...r.settings, overrides: { ...(r.settings.overrides ?? {}) } },
  };
}
