/**
 * Recipe backward compatibility & sanitization checks for components/easy/recipe.ts.
 * Bundles recipe.ts in-memory with Vite's esbuild so Node can execute it directly.
 */
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { writeFileSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';

const tmpOut = resolve('dist-engine/test-recipe-bundle.mjs');
await build({
  entryPoints: [resolve('components/easy/recipe.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: tmpOut,
});

const { createDefaultEasyRecipe, sanitizeEasyRecipe, recipeSourceMapping } = await import(pathToFileURL(tmpOut).href);
try { unlinkSync(tmpOut); } catch { /* ignore */ }

let failures = 0;
function check(condition, message) {
  if (condition) console.log(`  ok  ${message}`);
  else {
    failures += 1;
    console.error(`  FAIL ${message}`);
  }
}

console.log('recipe compatibility & sanitization');

// 1. Legacy single-source recipe (pre-M4: no format, no language, no vowelSources, no consonantSources)
const legacy = {
  schema: 'otonashi-easy-1',
  rendererVersion: 'm2.0',
  vowelSourceId: 'file-cup',
  consonantSourceId: null,
  settings: {
    name: 'legacy-cup',
    level: 3,
    targetHz: 261.63,
    seed: 42,
    vowelMs: 500,
    leadMs: 150,
    tailMs: 80,
    vowelRmsDb: -18,
    overrides: {},
  },
};
const sanitizedLegacy = sanitizeEasyRecipe(legacy);
check(
  sanitizedLegacy !== null
  && sanitizedLegacy.format === 'tandoku'
  && sanitizedLegacy.language === 'ja'
  && sanitizedLegacy.vowelSourceId === 'file-cup'
  && Object.keys(sanitizedLegacy.vowelSources ?? {}).length === 0
  && Object.keys(sanitizedLegacy.consonantSources ?? {}).length === 0,
  'legacy single-source recipe loads cleanly with ja/tandoku defaults and empty per-phoneme source maps',
);

// 2. Full modern recipe: English ARPAsing + per-vowel sources + per-consonant sources + vowelSourceHz + englishVowelTracts
const modern = {
  ...createDefaultEasyRecipe(),
  language: 'en',
  format: 'arpasing',
  vowelSourceId: 'v-default',
  vowelSources: { iy: 'v-iy', ae: 'v-ae', bad: '', num: 123 },
  consonantSourceId: 'c-default',
  consonantSources: { sh: 'c-sh', s: 'c-s', empty: null },
  settings: {
    ...createDefaultEasyRecipe().settings,
    name: 'my-en-bank',
    vowelSourceHz: { iy: 330, badHz: 99999, str: 'nope' },
  },
};
const sanitizedModern = sanitizeEasyRecipe(modern);
check(
  sanitizedModern !== null
  && sanitizedModern.language === 'en'
  && sanitizedModern.format === 'arpasing'
  && sanitizedModern.vowelSources?.iy === 'v-iy'
  && sanitizedModern.vowelSources?.ae === 'v-ae'
  && !('bad' in (sanitizedModern.vowelSources ?? {}))
  && !('num' in (sanitizedModern.vowelSources ?? {}))
  && sanitizedModern.consonantSources?.sh === 'c-sh'
  && !('empty' in (sanitizedModern.consonantSources ?? {}))
  && sanitizedModern.settings.vowelSourceHz?.iy === 330
  && !('badHz' in (sanitizedModern.settings.vowelSourceHz ?? {})),
  'modern English ARPAsing + multi-vowel + multi-consonant + vowelSourceHz recipe round-trips and drops invalid entries',
);

// 3. SourceMapping projection
const mapping = recipeSourceMapping(sanitizedModern);
check(
  mapping.defaultVowelSourceId === 'v-default'
  && mapping.vowelSources.iy === 'v-iy'
  && mapping.consonantSourceId === 'c-default'
  && mapping.consonantSources?.sh === 'c-sh',
  'recipeSourceMapping exposes default + per-vowel + per-consonant ids cleanly',
);

// 4. C+V formats (ko-cpv, en-cpv) survive sanitization
const koCpv = sanitizeEasyRecipe({ ...createDefaultEasyRecipe(), language: 'ko', format: 'ko-cpv' });
const enCpv = sanitizeEasyRecipe({ ...createDefaultEasyRecipe(), language: 'en', format: 'en-cpv' });
check(
  koCpv?.language === 'ko' && koCpv?.format === 'ko-cpv' && enCpv?.language === 'en' && enCpv?.format === 'en-cpv',
  'ko-cpv and en-cpv formats round-trip cleanly through sanitizeEasyRecipe',
);

// 5. Malformed payloads safely rejected or clamped
check(sanitizeEasyRecipe(null) === null && sanitizeEasyRecipe({ schema: 'wrong' }) === null && sanitizeEasyRecipe([]) === null, 'invalid schemas return null');
const clamped = sanitizeEasyRecipe({
  schema: 'otonashi-easy-1',
  vowelSourceId: 123,
  vowelSources: ['not', 'an', 'object'],
  consonantSources: null,
  settings: { level: 999, targetHz: -50, name: '   ' },
});
check(
  clamped !== null
  && clamped.vowelSourceId === null
  && clamped.settings.level === 5
  && clamped.settings.targetHz === 40
  && clamped.settings.name === 'otonashi-tandoku',
  'corrupted numeric/string fields are safely clamped to valid bounds',
);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall recipe compatibility checks passed');
