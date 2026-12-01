/**
 * Fits the consonant presets to standalone (単独音) UTAU voicebanks:
 *
 *   npm run engine:build
 *   node scripts/fit-from-voicebanks.mjs --out pack.json <bank dir> [<bank dir> ...] [--max-refs 30]
 *
 * (Call node directly: npm on Windows mangles paths with spaces.)
 * Every CV mora of the banks is measured (see voicebank-refs.mjs); each consonant is fitted from
 * the starting preset to all of its recordings at once (at most --max-refs, spread over the
 * banks) and written as a preset pack for presets:bake.
 * Only parameters are written: no audio, and no voicebank or file names.
 *
 * Note (2026-12): fits pooled over several real voices came out quieter and less distinct than
 * the starting presets for found-sound vowels; prefer presets:compare, which only reports.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { E, loadReferences, parseArgs } from './voicebank-refs.mjs';

const { values, banks } = parseArgs(process.argv.slice(2), { out: null, 'max-refs': '30' });
const maxRefs = Number(values['max-refs']);
if (!values.out || banks.length === 0) {
  console.error('usage: node scripts/fit-from-voicebanks.mjs --out pack.json <bank dir> [<bank dir> ...] [--max-refs 30]');
  process.exit(2);
}

const { byConsonant, stats } = loadReferences(banks);
console.log(`oto entries ${stats.entries}: measured ${stats.used} (${stats.outliers} length outliers dropped), not a CV mora / duplicate ${stats.skipped}, unusable ${stats.failed}`);

const consonants = [];
for (const base of E.BASE_JAPANESE_CONSONANTS) {
  if (base.id === 'N') continue;
  const refs = byConsonant.get(base.id) ?? [];
  if (refs.length === 0) { console.log(`${base.id.padEnd(3)} no recordings`); continue; }
  // At most maxRefs, taken round-robin over banks so no single voice dominates.
  const byBank = new Map();
  for (const r of refs) byBank.set(r.bank, [...(byBank.get(r.bank) ?? []), r]);
  const picked = [];
  for (let k = 0; picked.length < Math.min(maxRefs, refs.length); k++) for (const list of byBank.values()) if (list[k] && picked.length < maxRefs) picked.push(list[k]);
  const t0 = Date.now();
  const fit = E.fitConsonant(base, picked.map(r => ({ measurement: r.measurement, vowel: r.vowel })), { seed: 1 });
  consonants.push(fit.spec);
  const sum = s => s.segments.map(g => `${g.kind[0]}${Math.round(g.durationMs)}/${g.levelDb}`).join(' ');
  console.log(`${base.id.padEnd(3)} refs ${String(picked.length).padStart(2)} from ${byBank.size} bank(s)  cost ${fit.initialCost.toFixed(1).padStart(5)} -> ${fit.cost.toFixed(1).padStart(5)}  ${sum(base)}  =>  ${sum(fit.spec)}  (${Date.now() - t0} ms)`);
}
// The source names no voicebank: only how many were used, so nothing identifying is baked in.
const pack = { schema: 'otonashi-consonant-presets-1', source: `fitted to ${banks.length} standalone voicebank(s) (${new Date().toISOString().slice(0, 10)})`, consonants };
writeFileSync(resolve(values.out), JSON.stringify(pack, null, 2));
console.log(`\nwrote ${consonants.length} consonant(s) to ${values.out}`);
