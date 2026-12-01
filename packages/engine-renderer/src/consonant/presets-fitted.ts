import type { ConsonantSpec } from './types.js';

/**
 * Consonant presets fitted to real recordings (M3), baked in with
 *   npm run presets:bake -- path/to/otonashi-consonant-presets.json
 * They replace the starting values in presets.ts by id. Only parameters go here, never audio.
 * Empty until a preset pack from licensed recordings is baked in.
 */
export const FITTED_PRESET_SOURCE = '';
export const FITTED_CONSONANTS: ConsonantSpec[] = [];
