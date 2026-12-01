import { DEFAULT_TANDOKU_SETTINGS, type TandokuSettings } from '../../packages/engine-renderer/src/voicebank/build';

/**
 * The easy-mode recipe: everything needed to re-render the same voicebank. Audio is not stored
 * here; sources are file-rack ids, and the project file bundles the rack audio.
 */
export interface EasyRecipe {
  schema: 'otonashi-easy-1';
  /** Renderer the recipe was last rendered with; a mismatch means the sound may differ. */
  rendererVersion: string;
  vowelSourceId: string | null;
  consonantSourceId: string | null;
  settings: TandokuSettings;
}

/** Bump when a change to the M1/M2 renderers alters the sound of an existing recipe. */
export const EASY_RENDERER_VERSION = 'm2.1';

export const createDefaultEasyRecipe = (): EasyRecipe => ({
  schema: 'otonashi-easy-1',
  rendererVersion: EASY_RENDERER_VERSION,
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
    vowelSourceId: typeof r.vowelSourceId === 'string' ? r.vowelSourceId : null,
    consonantSourceId: typeof r.consonantSourceId === 'string' ? r.consonantSourceId : null,
    settings: { ...DEFAULT_TANDOKU_SETTINGS, ...r.settings, overrides: { ...(r.settings.overrides ?? {}) } },
  };
}
