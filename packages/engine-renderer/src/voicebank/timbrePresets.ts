import type { TandokuSettings } from './build.js';
import type { VowelToneOptions } from './vowel.js';

export type TransitionPresetId = 'sharp' | 'normal' | 'soft';
export type AttackSoftnessId = 'crisp' | 'normal' | 'soft';
export type VowelLengthPresetId = 'short' | 'normal' | 'long';

const TRANSITION_SCALE_BY_PRESET: Record<TransitionPresetId, number> = {
  sharp: 0.75,
  normal: 1.0,
  soft: 1.35,
};

const ATTACK_FADE_MS_BY_PRESET: Record<AttackSoftnessId, number> = {
  crisp: 2,
  normal: 5,
  soft: 28,
};

const VOWEL_LEN_MULT_BY_PRESET: Record<VowelLengthPresetId, number> = {
  short: 0.85,
  normal: 1.0,
  long: 1.2,
};

/** Partial synthesis parameter overrides that define one voice color / timbre preset. */
export interface TimbreOverrides {
  /** Vowel formant strength, 0..5. */
  level?: number;
  /** Material strength, 0..5. */
  material?: number;
  /** Gender / formant scale multiplier, 0.75..1.35. */
  formantScale?: number;
  /** Bank-wide consonant length multiplier, 0.5..2.0. */
  consonantLength?: number;
  /** Bank-wide consonant gain offset in dB, -12..12. */
  consonantGainDb?: number;
  /** Steady vowel RMS loudness in dBFS, -30..-10. */
  vowelRmsDb?: number;
  /** Raw direct (zero-glottal) mode. */
  rawVowelDirect?: boolean;
  /** Spectral tilt shelf in dB (-18..+12) at ~1.1 kHz (negative = H1-dominant falsetto/soft). */
  vowelTiltDb?: number;
  /** Airy aspiration noise mix (-1..1): + adds formant-filtered air, - suppresses existing breath/noise. */
  vowelBreathiness?: number;
  /** A-1: Nasality (0..1). */
  vowelNasality?: number;
  /** A-2: Presence / singer's formant EQ at ~3.1 kHz (-6..+6 dB). */
  vowelPresenceDb?: number;
  /** A-3a: Fixed 140 Hz high-pass filter checkbox. */
  vowelHpfEnabled?: boolean;
  /** A-3b: Fixed 4.8 kHz low-pass filter checkbox. */
  vowelLpfEnabled?: boolean;
  /** A-4: Independent H1 fundamental warmth boost (0..8 dB). */
  vowelH1BoostDb?: number;
  /** A-5: Soft saturation / glottal density drive (-1..1): + adds tanh density, - relaxes/softens edge. */
  vowelDrive?: number;
  /** B-6a: Steady-middle breath multiplier (0.1..1.2, default 0.38). */
  vowelBreathSustain?: number;
  /** B-6b: Onset/release breath peak multiplier (0.5..2.5, default 1.85). */
  vowelBreathEdge?: number;
  /** B-7a: Consonant transition speed preset toggle. */
  transitionPreset?: TransitionPresetId;
  /** B-7b: Vowel attack softness preset toggle. */
  attackSoftness?: AttackSoftnessId;
  /** B-8a: Vowel duration preset toggle. */
  vowelLengthPreset?: VowelLengthPresetId;
  /** B-8b: Pitch flattening toggle (false preserves natural micro-vibrato). */
  flattenPitch?: boolean;
}

/** One built-in or user-defined timbre / voice color variation preset. */
export interface TimbrePreset {
  id: string;
  /** Display name (e.g. '파워', '소프트', '팔세토(가성)', or custom user label). */
  name: string;
  /** OpenUtau voice color / subfolder & alias suffix (ASCII-safe recommended, e.g. 'Power', 'Soft', 'Falsetto'). */
  suffix: string;
  /** Built-in presets cannot be deleted. */
  builtIn?: boolean;
  overrides: TimbreOverrides;
}

/** Easy Mode configuration for exporting a voice color / timbre variation set. */
export interface TimbreSetConfig {
  enabled: boolean;
  /** Currently selected preset id for preview (null = base / default settings). */
  activePresetId: string | null;
  /** Preset ids included during export (in addition to the base voicebank). */
  selectedPresetIds: string[];
  /** User-created custom timbre presets edited in the Advanced tab. */
  customPresets: TimbrePreset[];
}

/**
 * The 3 built-in default timbre presets: Power, Soft, and Falsetto.
 */
export const BUILT_IN_TIMBRE_PRESETS: ReadonlyArray<TimbrePreset> = [
  {
    id: 'power',
    name: '파워',
    suffix: 'Power',
    builtIn: true,
    overrides: {
      level: 4,
      material: 2,
      formantScale: 1.03,
      consonantLength: 1.05,
      consonantGainDb: 2,
      vowelRmsDb: -16,
      rawVowelDirect: false,
      vowelTiltDb: 2.5,
      vowelBreathiness: 0,
      vowelPresenceDb: 3.0,
      vowelDrive: 0.22,
      transitionPreset: 'sharp',
      attackSoftness: 'crisp',
      flattenPitch: true,
    },
  },
  {
    id: 'soft',
    name: '소프트',
    suffix: 'Soft',
    builtIn: true,
    overrides: {
      level: 2,
      material: 4,
      formantScale: 0.98,
      consonantLength: 0.9,
      consonantGainDb: -3,
      vowelRmsDb: -20,
      rawVowelDirect: false,
      vowelTiltDb: -3.5,
      vowelBreathiness: 0.08,
      vowelPresenceDb: -2.0,
      vowelLpfEnabled: true,
      transitionPreset: 'soft',
      attackSoftness: 'soft',
      flattenPitch: false,
    },
  },
  {
    id: 'falsetto',
    name: '팔세토(가성)',
    suffix: 'Falsetto',
    builtIn: true,
    overrides: {
      level: 2,
      material: 5,
      formantScale: 1.0,
      consonantLength: 0.9,
      consonantGainDb: -5,
      vowelRmsDb: -21,
      rawVowelDirect: false,
      vowelTiltDb: -10.5,
      vowelBreathiness: 0.28,
      vowelPresenceDb: -3.0,
      vowelHpfEnabled: true,
      vowelH1BoostDb: 4.0,
      vowelBreathSustain: 0.38,
      vowelBreathEdge: 1.85,
      transitionPreset: 'soft',
      attackSoftness: 'soft',
      flattenPitch: false,
    },
  },
];

export const DEFAULT_TIMBRE_SET: TimbreSetConfig = {
  enabled: false,
  activePresetId: null,
  selectedPresetIds: ['power', 'soft', 'falsetto'],
  customPresets: [],
};

export const TIMBRE_STORAGE_KEY = 'otonashi_custom_timbre_presets_v1';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Sanitizes a timbre suffix/folder name to keep ZIP paths, oto.ini aliases, and OpenUtau voice colors safe. */
export function sanitizeTimbreSuffix(raw: string, fallback = 'Custom'): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 24) : fallback;
}

export function sanitizeTimbrePreset(raw: unknown): TimbrePreset | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Partial<TimbrePreset>;
  if (typeof r.id !== 'string' || r.id.trim().length === 0) return null;
  if (typeof r.name !== 'string' || r.name.trim().length === 0) return null;
  const ov = r.overrides && typeof r.overrides === 'object' ? r.overrides : {};
  const overrides: TimbreOverrides = {};
  if (typeof ov.level === 'number' && Number.isFinite(ov.level)) overrides.level = Math.round(clamp(ov.level, 0, 5));
  if (typeof ov.material === 'number' && Number.isFinite(ov.material)) overrides.material = Math.round(clamp(ov.material, 0, 5));
  if (typeof ov.formantScale === 'number' && Number.isFinite(ov.formantScale)) overrides.formantScale = Math.round(clamp(ov.formantScale, 0.75, 1.35) * 100) / 100;
  if (typeof ov.consonantLength === 'number' && Number.isFinite(ov.consonantLength)) overrides.consonantLength = Math.round(clamp(ov.consonantLength, 0.5, 2) * 100) / 100;
  if (typeof ov.consonantGainDb === 'number' && Number.isFinite(ov.consonantGainDb)) overrides.consonantGainDb = Math.round(clamp(ov.consonantGainDb, -12, 12) * 10) / 10;
  if (typeof ov.vowelRmsDb === 'number' && Number.isFinite(ov.vowelRmsDb)) overrides.vowelRmsDb = Math.round(clamp(ov.vowelRmsDb, -30, -10) * 10) / 10;
  if (typeof ov.rawVowelDirect === 'boolean') overrides.rawVowelDirect = ov.rawVowelDirect;
  if (typeof ov.vowelTiltDb === 'number' && Number.isFinite(ov.vowelTiltDb)) overrides.vowelTiltDb = Math.round(clamp(ov.vowelTiltDb, -18, 12) * 10) / 10;
  if (typeof ov.vowelBreathiness === 'number' && Number.isFinite(ov.vowelBreathiness)) overrides.vowelBreathiness = Math.round(clamp(ov.vowelBreathiness, -1, 1) * 100) / 100;
  if (typeof ov.vowelNasality === 'number' && Number.isFinite(ov.vowelNasality)) overrides.vowelNasality = Math.round(clamp(ov.vowelNasality, 0, 1) * 100) / 100;
  if (typeof ov.vowelPresenceDb === 'number' && Number.isFinite(ov.vowelPresenceDb)) overrides.vowelPresenceDb = Math.round(clamp(ov.vowelPresenceDb, -6, 6) * 10) / 10;
  if (typeof ov.vowelHpfEnabled === 'boolean') overrides.vowelHpfEnabled = ov.vowelHpfEnabled;
  if (typeof ov.vowelLpfEnabled === 'boolean') overrides.vowelLpfEnabled = ov.vowelLpfEnabled;
  if (typeof ov.vowelH1BoostDb === 'number' && Number.isFinite(ov.vowelH1BoostDb)) overrides.vowelH1BoostDb = Math.round(clamp(ov.vowelH1BoostDb, 0, 8) * 10) / 10;
  if (typeof ov.vowelDrive === 'number' && Number.isFinite(ov.vowelDrive)) overrides.vowelDrive = Math.round(clamp(ov.vowelDrive, -1, 1) * 100) / 100;
  if (typeof ov.vowelBreathSustain === 'number' && Number.isFinite(ov.vowelBreathSustain)) overrides.vowelBreathSustain = Math.round(clamp(ov.vowelBreathSustain, 0.1, 1.2) * 100) / 100;
  if (typeof ov.vowelBreathEdge === 'number' && Number.isFinite(ov.vowelBreathEdge)) overrides.vowelBreathEdge = Math.round(clamp(ov.vowelBreathEdge, 0.5, 2.5) * 100) / 100;
  if (ov.transitionPreset === 'sharp' || ov.transitionPreset === 'normal' || ov.transitionPreset === 'soft') overrides.transitionPreset = ov.transitionPreset;
  if (ov.attackSoftness === 'crisp' || ov.attackSoftness === 'normal' || ov.attackSoftness === 'soft') overrides.attackSoftness = ov.attackSoftness;
  if (ov.vowelLengthPreset === 'short' || ov.vowelLengthPreset === 'normal' || ov.vowelLengthPreset === 'long') overrides.vowelLengthPreset = ov.vowelLengthPreset;
  if (typeof ov.flattenPitch === 'boolean') overrides.flattenPitch = ov.flattenPitch;

  return {
    id: r.id.trim(),
    name: r.name.trim().slice(0, 32),
    suffix: sanitizeTimbreSuffix(typeof r.suffix === 'string' ? r.suffix : r.name, 'Custom'),
    builtIn: Boolean(r.builtIn),
    overrides,
  };
}

export function sanitizeTimbrePresets(raw: unknown): TimbrePreset[] {
  if (!Array.isArray(raw)) return [];
  const builtInIds = new Set(BUILT_IN_TIMBRE_PRESETS.map(p => p.id));
  const seenIds = new Set<string>();
  const out: TimbrePreset[] = [];
  for (const item of raw) {
    const clean = sanitizeTimbrePreset(item);
    if (!clean || builtInIds.has(clean.id) || seenIds.has(clean.id)) continue;
    seenIds.add(clean.id);
    out.push({ ...clean, builtIn: false });
  }
  return out;
}

export function sanitizeTimbreSet(raw: unknown): TimbreSetConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Partial<TimbreSetConfig>;
  const customPresets = sanitizeTimbrePresets(r.customPresets);
  const allIds = new Set([
    ...BUILT_IN_TIMBRE_PRESETS.map(p => p.id),
    ...customPresets.map(p => p.id),
  ]);
  const selectedPresetIds = Array.isArray(r.selectedPresetIds)
    ? Array.from(new Set(r.selectedPresetIds.filter((id): id is string => typeof id === 'string' && allIds.has(id))))
    : [];
  const activePresetId = typeof r.activePresetId === 'string' && allIds.has(r.activePresetId)
    ? r.activePresetId
    : null;
  return {
    enabled: Boolean(r.enabled) && selectedPresetIds.length > 0,
    activePresetId,
    selectedPresetIds,
    customPresets,
  };
}

/** Returns built-in presets followed by any user-defined custom presets. */
export function listAllTimbrePresets(customPresets: ReadonlyArray<TimbrePreset> = []): TimbrePreset[] {
  return [...BUILT_IN_TIMBRE_PRESETS, ...customPresets];
}

export function findTimbrePreset(
  presetId: string | null | undefined,
  customPresets: ReadonlyArray<TimbrePreset> = [],
): TimbrePreset | null {
  if (!presetId) return null;
  return BUILT_IN_TIMBRE_PRESETS.find(p => p.id === presetId)
    ?? customPresets.find(p => p.id === presetId)
    ?? null;
}

/** Applies a timbre preset's overrides non-destructively onto a copy of `TandokuSettings`. */
export function applyTimbreToSettings(base: TandokuSettings, preset: TimbrePreset | null): TandokuSettings {
  if (!preset) return base;
  const ov = preset.overrides;
  const tone: VowelToneOptions = { ...(base.vowelTone ?? {}) };
  let hasTone = Object.keys(tone).length > 0;
  const setTone = <K extends keyof VowelToneOptions>(k: K, v: VowelToneOptions[K] | undefined) => {
    if (v !== undefined) {
      tone[k] = v;
      hasTone = true;
    }
  };
  setTone('nasality', ov.vowelNasality);
  setTone('presenceDb', ov.vowelPresenceDb);
  setTone('hpfEnabled', ov.vowelHpfEnabled);
  setTone('lpfEnabled', ov.vowelLpfEnabled);
  setTone('h1BoostDb', ov.vowelH1BoostDb);
  setTone('drive', ov.vowelDrive);
  setTone('breathSustain', ov.vowelBreathSustain);
  setTone('breathEdge', ov.vowelBreathEdge);
  if (ov.attackSoftness) setTone('fadeInMs', ATTACK_FADE_MS_BY_PRESET[ov.attackSoftness]);

  const vowelMs = ov.vowelLengthPreset
    ? Math.max(150, Math.round(base.vowelMs * VOWEL_LEN_MULT_BY_PRESET[ov.vowelLengthPreset]))
    : base.vowelMs;
  const transitionScale = ov.transitionPreset
    ? TRANSITION_SCALE_BY_PRESET[ov.transitionPreset]
    : base.transitionScale;

  return {
    ...base,
    vowelMs,
    ...(ov.level !== undefined ? { level: ov.level } : {}),
    ...(ov.material !== undefined ? { material: ov.material } : {}),
    ...(ov.formantScale !== undefined ? { formantScale: ov.formantScale } : {}),
    ...(ov.consonantLength !== undefined ? { consonantLength: ov.consonantLength } : {}),
    ...(ov.consonantGainDb !== undefined ? { consonantGainDb: ov.consonantGainDb } : {}),
    ...(ov.vowelRmsDb !== undefined ? { vowelRmsDb: ov.vowelRmsDb } : {}),
    ...(ov.rawVowelDirect !== undefined ? { rawVowelDirect: ov.rawVowelDirect || undefined } : {}),
    ...(ov.vowelTiltDb !== undefined ? { vowelTiltDb: ov.vowelTiltDb } : {}),
    ...(ov.vowelBreathiness !== undefined ? { vowelBreathiness: ov.vowelBreathiness } : {}),
    ...(ov.flattenPitch !== undefined ? { flattenPitch: ov.flattenPitch } : {}),
    ...(transitionScale !== undefined ? { transitionScale } : {}),
    ...(hasTone ? { vowelTone: tone } : {}),
  };
}

/** OpenUtau `character.yaml` subbank entry for voice color + pitch range mapping. */
export interface SubbankEntry {
  color: string;
  prefix?: string;
  suffix: string;
  toneRanges: string[];
}

/** Renders the `subbanks:` YAML section for OpenUtau Voice Color + multi-pitch support. */
export function formatSubbanksYaml(entries: ReadonlyArray<SubbankEntry>): string {
  if (entries.length === 0) return '';
  const lines = ['subbanks:'];
  for (const e of entries) {
    lines.push(`- color: ${JSON.stringify(e.color)}`);
    lines.push(`  prefix: ${JSON.stringify(e.prefix ?? '')}`);
    lines.push(`  suffix: ${JSON.stringify(e.suffix)}`);
    lines.push('  tone_ranges:');
    for (const r of e.toneRanges) lines.push(`  - ${r}`);
  }
  return lines.join('\n');
}
