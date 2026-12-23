import {
  TIMBRE_STORAGE_KEY,
  sanitizeTimbrePresets,
  type TimbrePreset,
} from '../packages/engine-renderer/src/voicebank/timbrePresets';

export function loadCustomTimbrePresets(): TimbrePreset[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(TIMBRE_STORAGE_KEY);
    if (!raw) return [];
    return sanitizeTimbrePresets(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveCustomTimbrePresets(presets: ReadonlyArray<TimbrePreset>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(TIMBRE_STORAGE_KEY, JSON.stringify(sanitizeTimbrePresets(presets)));
  } catch {
    /* ignore storage quota failures */
  }
}
