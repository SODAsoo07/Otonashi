import type { TandokuSettings } from '../../packages/engine-renderer/src/voicebank/build';
import type { EasyBankFormat, EasyBankLanguage, EasyRecipe } from './recipe';

/**
 * Reusable Easy Mode recipe presets (excludes audio source file IDs so a preset tuned on one
 * material can be re-applied cleanly to any other found sound).
 */
export interface EasyRecipePreset {
  id: string;
  name: string;
  createdAt: string;
  language?: EasyBankLanguage;
  format?: EasyBankFormat;
  settings: Partial<TandokuSettings>;
}

const STORAGE_KEY = 'otonashi_easy_recipe_presets_v1';

export function extractPresetSettings(settings: TandokuSettings): Partial<TandokuSettings> {
  return {
    level: settings.level,
    material: settings.material,
    targetHz: settings.targetHz,
    vowelMs: settings.vowelMs,
    leadMs: settings.leadMs,
    tailMs: settings.tailMs,
    vowelRmsDb: settings.vowelRmsDb,
    vowelMode: settings.vowelMode,
    flattenPitch: settings.flattenPitch,
    consonantLength: settings.consonantLength,
    consonantGainDb: settings.consonantGainDb,
    consonantSourceMode: settings.consonantSourceMode,
    rawVowelDirect: settings.rawVowelDirect,
    formantScale: settings.formantScale,
    vowelTracts: settings.vowelTracts,
    koreanVowelTracts: settings.koreanVowelTracts,
    englishVowelTracts: settings.englishVowelTracts,
    includeExtras: settings.includeExtras,
  };
}

export function loadRecipePresets(): EasyRecipePreset[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is EasyRecipePreset =>
        Boolean(p && typeof p === 'object' && typeof p.id === 'string' && typeof p.name === 'string' && p.settings && typeof p.settings === 'object'),
    );
  } catch {
    return [];
  }
}

export function saveRecipePresets(presets: EasyRecipePreset[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(presets));
  } catch {
    /* ignore storage quota failures */
  }
}

export function createPresetFromRecipe(name: string, recipe: EasyRecipe): EasyRecipePreset {
  return {
    id: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim(),
    createdAt: new Date().toISOString(),
    language: recipe.language,
    format: recipe.format,
    settings: extractPresetSettings(recipe.settings),
  };
}

export function applyPresetToRecipe(recipe: EasyRecipe, preset: EasyRecipePreset): EasyRecipe {
  return {
    ...recipe,
    settings: {
      ...recipe.settings,
      ...preset.settings,
      name: recipe.settings.name,
      seed: recipe.settings.seed,
      overrides: recipe.settings.overrides,
      sourceHz: recipe.settings.sourceHz,
      vowelSourceHz: recipe.settings.vowelSourceHz,
    },
  };
}
