/**
 * Bakes a consonant preset pack (exported from the consonant generator's "녹음에서 맞추기"
 * panel) into the app's default presets:
 *
 *   npm run presets:bake -- path/to/otonashi-consonant-presets.json
 *
 * Every consonant must keep its starting preset's family and segment kinds (fitting never
 * changes structure); anything else is refused. Writes
 * packages/engine-renderer/src/consonant/presets-fitted.ts. Run the bank tests afterwards
 * (`npm run test:m2`, `test:m4`, `test:m5`): they render every consonant with the new presets.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { BASE_JAPANESE_CONSONANTS, sanitizePresetPack } = await import(new URL('../dist-engine/packages/engine-renderer/src/index.js', import.meta.url).href);

const file = process.argv[2];
if (!file) {
  console.error('usage: npm run presets:bake -- <otonashi-consonant-presets.json>');
  process.exit(2);
}
const pack = sanitizePresetPack(JSON.parse(readFileSync(resolve(file), 'utf8')));
if (!pack) {
  console.error(`${file} is not an otonashi-consonant-presets-1 pack`);
  process.exit(1);
}

// Custom consonants (names that are not presets) stay in the app; only presets are baked.
const customs = pack.consonants.filter(c => !BASE_JAPANESE_CONSONANTS.some(b => b.id === c.id));
if (customs.length) console.warn(`skipped ${customs.length} custom consonant(s): ${customs.map(c => c.id).join(', ')}`);
pack.consonants = pack.consonants.filter(c => !customs.includes(c));

const problems = [];
const finite = v => typeof v === 'number' && Number.isFinite(v);
for (const spec of pack.consonants) {
  const base = BASE_JAPANESE_CONSONANTS.find(b => b.id === spec.id);
  if (!base) { problems.push(`${spec.id}: not a Japanese consonant preset`); continue; }
  if (spec.family !== base.family) problems.push(`${spec.id}: family ${spec.family}, expected ${base.family}`);
  const kinds = spec.segments.map(s => s.kind).join(' > ');
  const baseKinds = base.segments.map(s => s.kind).join(' > ');
  if (kinds !== baseKinds) problems.push(`${spec.id}: segments ${kinds}, expected ${baseKinds}`);
  spec.segments.forEach((s, i) => {
    if (!finite(s.durationMs) || s.durationMs <= 0 || s.durationMs > 1000) problems.push(`${spec.id}[${i}]: durationMs ${s.durationMs}`);
    if (!finite(s.levelDb) || s.levelDb < -60 || s.levelDb > 12) problems.push(`${spec.id}[${i}]: levelDb ${s.levelDb}`);
  });
}
const ids = pack.consonants.map(c => c.id);
const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
if (dupes.length) problems.push(`duplicated: ${[...new Set(dupes)].join(', ')}`);
if (problems.length) {
  console.error(`refused, nothing written:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}

const out = `import type { ConsonantSpec } from './types.js';

/**
 * Consonant presets fitted to real recordings (M3), baked in with
 *   npm run presets:bake -- path/to/otonashi-consonant-presets.json
 * They replace the starting values in presets.ts by id. Only parameters go here, never audio.
 */
export const FITTED_PRESET_SOURCE = ${JSON.stringify(pack.source)};
export const FITTED_CONSONANTS: ConsonantSpec[] = ${JSON.stringify(pack.consonants, null, 2)};
`;
writeFileSync(resolve(root, 'packages/engine-renderer/src/consonant/presets-fitted.ts'), out);
console.log(`baked ${pack.consonants.length} consonant(s): ${ids.join(', ')}\nnext: npm run test:m2 && npm run test:m4 && npm run test:m5`);
