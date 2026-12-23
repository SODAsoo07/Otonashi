import { DEFAULT_TANDOKU_SETTINGS, type TandokuSettings } from '../../packages/engine-renderer/src/voicebank/build';
import type { EasyFormatId, VoicebankLanguageId } from '../../packages/engine-renderer/src/voicebank/languageAdapter';
import type { SourceMapping } from '../../packages/engine-renderer/src/voicebank/sourceManager';
import { normalizeMultiPitchEntries, type MultiPitchConfig, type MultiPitchEntry } from '../../packages/engine-renderer/src/voicebank/prefixMap';
import { sanitizeTimbreSet, type TimbreSetConfig } from '../../packages/engine-renderer/src/voicebank/timbrePresets';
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
  /** The vowel key in its language's set (Japanese a i u e o; Korean a eo o u eu i e; English 16 ARPAbet vowels). */
  vowel: string;
  /** Which language's vowels (bank shapes are kept per language). */
  vowelSet: 'ja' | 'ko' | 'en';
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
/** What the export holds: standalone CV, Japanese CVVC / VCV, Korean CVVC, or English ARPAsing. */
export type EasyBankFormat = EasyFormatId;
/** The bank's language: Japanese, Korean, or English (ARPAsing). */
export type EasyBankLanguage = VoicebankLanguageId;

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
  /** Default vowel source (file-rack id). Preserved for full backward compatibility. */
  vowelSourceId: string | null;
  /** Optional per-vowel individual WAV sources keyed by language vowel key (e.g. 'a', 'i', 'eo', 'iy'). */
  vowelSources?: Record<string, string | null>;
  consonantSourceId: string | null;
  /** Optional per-consonant individual WAV sources keyed by language consonant key (e.g. 'k', 's', 'ㄱ', 'sh'). */
  consonantSources?: Record<string, string | null>;
  /** Optional multi-pitch export settings (generates pitch subfolders + root prefix.map). */
  multiPitch?: MultiPitchConfig;
  /** Optional voice color / timbre variation set (Power, Soft, Falsetto, custom presets). */
  timbreSet?: TimbreSetConfig;
  settings: TandokuSettings;
}

/** Extracts a SourceMapping view from an EasyRecipe. */
export function recipeSourceMapping(recipe: EasyRecipe): SourceMapping {
  return {
    defaultVowelSourceId: recipe.vowelSourceId,
    vowelSources: recipe.vowelSources ?? {},
    consonantSourceId: recipe.consonantSourceId,
    consonantSources: recipe.consonantSources ?? {},
  };
}

/** Bump when a change to the M1/M2 renderers alters the sound of an existing recipe. */
export const EASY_RENDERER_VERSION = 'm5.5';

export const createDefaultEasyRecipe = (): EasyRecipe => ({
  schema: 'otonashi-easy-1',
  rendererVersion: EASY_RENDERER_VERSION,
  format: 'tandoku',
  vowelSourceId: null,
  vowelSources: {},
  consonantSourceId: null,
  consonantSources: {},
  settings: { ...DEFAULT_TANDOKU_SETTINGS, seed: Math.floor(Math.random() * 1e9), overrides: {} },
});

function sanitizeSourceMap(raw: unknown): Record<string, string | null> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === 'string' && k.length > 0 && typeof v === 'string' && v.length > 0) {
      out[k] = v;
    }
  }
  return out;
}

function sanitizeVowelSourceHz(raw: unknown): Record<string, number | null> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === 'string' && k.length > 0 && typeof v === 'number' && Number.isFinite(v) && v >= 40 && v <= 2000) {
      out[k] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeMultiPitch(raw: unknown): MultiPitchConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Partial<MultiPitchConfig>;
  if (!Array.isArray(r.pitches)) return undefined;
  const rawEntries: MultiPitchEntry[] = [];
  for (const item of r.pitches) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Partial<MultiPitchEntry>;
    if (typeof e.hz !== 'number' || !Number.isFinite(e.hz)) continue;
    rawEntries.push({
      label: typeof e.label === 'string' ? e.label : '',
      hz: e.hz,
      ...(typeof e.suffix === 'string' && e.suffix.trim() ? { suffix: e.suffix.trim() } : {}),
    });
  }
  const pitches = normalizeMultiPitchEntries(rawEntries).slice(0, 4);
  if (pitches.length === 0) return undefined;
  return { enabled: Boolean(r.enabled) && pitches.length >= 2, pitches };
}

const finiteNumber = (value: unknown, fallback: number, min?: number, max?: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  let v = value;
  if (min !== undefined) v = Math.max(min, v);
  if (max !== undefined) v = Math.min(max, v);
  return v;
};

/** Accepts a recipe read from a project file; anything unusable falls back to defaults. */
export function sanitizeEasyRecipe(value: unknown): EasyRecipe | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Partial<EasyRecipe>;
  if (r.schema !== 'otonashi-easy-1' || !r.settings || typeof r.settings !== 'object' || Array.isArray(r.settings)) return null;
  const format: EasyBankFormat =
    r.format === 'cvvc' || r.format === 'vcv' || r.format === 'ko-cvvc' || r.format === 'ko-vcv' || r.format === 'ko-cpv' || r.format === 'arpasing' || r.format === 'en-cpv'
      ? r.format
      : 'tandoku';
  const language: EasyBankLanguage = r.language === 'ko' || r.language === 'en' ? r.language : 'ja';
  const rawSettings = r.settings as Partial<TandokuSettings>;
  const rawOverrides =
    rawSettings.overrides && typeof rawSettings.overrides === 'object' && !Array.isArray(rawSettings.overrides)
      ? rawSettings.overrides
      : {};
  const settings: TandokuSettings = {
    ...DEFAULT_TANDOKU_SETTINGS,
    ...rawSettings,
    name: typeof rawSettings.name === 'string' && rawSettings.name.trim().length > 0 ? rawSettings.name : DEFAULT_TANDOKU_SETTINGS.name,
    level: finiteNumber(rawSettings.level, DEFAULT_TANDOKU_SETTINGS.level, 0, 5),
    targetHz: finiteNumber(rawSettings.targetHz, DEFAULT_TANDOKU_SETTINGS.targetHz, 40, 2000),
    seed: finiteNumber(rawSettings.seed, DEFAULT_TANDOKU_SETTINGS.seed, 0, 2e9),
    vowelMs: finiteNumber(rawSettings.vowelMs, DEFAULT_TANDOKU_SETTINGS.vowelMs, 50, 5000),
    leadMs: finiteNumber(rawSettings.leadMs, DEFAULT_TANDOKU_SETTINGS.leadMs, 0, 2000),
    tailMs: finiteNumber(rawSettings.tailMs, DEFAULT_TANDOKU_SETTINGS.tailMs, 0, 2000),
    vowelRmsDb: finiteNumber(rawSettings.vowelRmsDb, DEFAULT_TANDOKU_SETTINGS.vowelRmsDb, -60, 0),
    material: rawSettings.material === undefined ? undefined : finiteNumber(rawSettings.material, 5 - DEFAULT_TANDOKU_SETTINGS.level, 0, 5),
    sourceHz:
      rawSettings.sourceHz === null || rawSettings.sourceHz === undefined
        ? rawSettings.sourceHz
        : finiteNumber(rawSettings.sourceHz, DEFAULT_TANDOKU_SETTINGS.targetHz, 40, 2000),
    vowelSourceHz: sanitizeVowelSourceHz(rawSettings.vowelSourceHz),
    formantScale: rawSettings.formantScale === undefined ? undefined : finiteNumber(rawSettings.formantScale, 1, 0.5, 2),
    consonantLength: rawSettings.consonantLength === undefined ? undefined : finiteNumber(rawSettings.consonantLength, 1, 0.25, 4),
    consonantGainDb: rawSettings.consonantGainDb === undefined ? undefined : finiteNumber(rawSettings.consonantGainDb, 0, -24, 24),
    consonantSourceMode: rawSettings.consonantSourceMode === 'clip' || rawSettings.consonantSourceMode === 'texture' ? rawSettings.consonantSourceMode : undefined,
    rawVowelDirect: rawSettings.rawVowelDirect === true ? true : undefined,
    vowelMode: rawSettings.vowelMode === 'stretch' || rawSettings.vowelMode === 'loop' ? rawSettings.vowelMode : undefined,
    includeExtras: rawSettings.includeExtras === true ? true : undefined,
    overrides: { ...rawOverrides },
  };
  return {
    schema: 'otonashi-easy-1',
    rendererVersion: typeof r.rendererVersion === 'string' ? r.rendererVersion : 'unknown',
    format,
    language,
    includeCc: r.includeCc !== false,
    vowelSourceId: typeof r.vowelSourceId === 'string' ? r.vowelSourceId : null,
    vowelSources: sanitizeSourceMap(r.vowelSources),
    consonantSourceId: typeof r.consonantSourceId === 'string' ? r.consonantSourceId : null,
    consonantSources: sanitizeSourceMap(r.consonantSources),
    ...(sanitizeMultiPitch(r.multiPitch) ? { multiPitch: sanitizeMultiPitch(r.multiPitch) } : {}),
    ...(sanitizeTimbreSet(r.timbreSet) ? { timbreSet: sanitizeTimbreSet(r.timbreSet) } : {}),
    settings,
  };
}
