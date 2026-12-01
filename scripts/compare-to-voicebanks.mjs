/**
 * Real recordings as a yardstick, not as values: how the current consonant presets compare with
 * standalone (単独音) UTAU voicebanks. Nothing is written or changed.
 *
 *   npm run engine:build
 *   node scripts/compare-to-voicebanks.mjs <bank dir> [<bank dir> ...]
 *
 * Every real CV mora and every preset (rendered as a CV on a synthetic vowel) go through the same
 * measurement (consonant/measure.ts). Then:
 * - identification: for each real recording, which preset is nearest (spectrum of the burst and
 *   body, length, level) -- a preset that real k's land on is a convincing k;
 * - confusions: which presets real recordings of a consonant fall on instead;
 * - reference values: real median length / level / spectral centre next to the preset's.
 */
import { E, loadReferences, parseArgs } from './voicebank-refs.mjs';

const { banks } = parseArgs(process.argv.slice(2), {});
if (banks.length === 0) {
  console.error('usage: node scripts/compare-to-voicebanks.mjs <bank dir> [<bank dir> ...]');
  process.exit(2);
}

const SR = 44100;
const VOWEL_DB = -20;
/** The preset as a CV: lead silence, consonant at the vowel level, a glottal-pulse vowel. */
function synthCv(spec, vowel) {
  const c = E.renderConsonant(spec, { sampleRate: SR, vowel: E.JAPANESE_VOWEL_FORMANTS[vowel], f0: 150, vowelRmsDb: VOWEL_DB, seed: 5 });
  const f = E.JAPANESE_VOWEL_FORMANTS[vowel];
  const n = Math.round(SR * 0.4);
  const rs = [[f.f1, f.b1], [f.f2, f.b2], [f.f3, f.b3]].map(([hz, bw]) => new E.Resonator(SR, hz, bw, 'dc'));
  const src = E.glottalSource(n, 150, SR);
  const v = new Float32Array(n);
  for (let i = 0; i < n; i++) { let x = src[i]; for (const r of rs) x = r.process(x); v[i] = x; }
  const g = Math.pow(10, VOWEL_DB / 20) / Math.sqrt(v.reduce((a, x) => a + x * x, 0) / n);
  const lead = Math.round(SR * 0.15);
  const out = new Float32Array(lead + c.samples.length + n + Math.round(SR * 0.05));
  let s = 9;
  for (let i = 0; i < out.length; i++) out[i] = (((s = (s * 16807) % 2147483647) / 2147483647) - 0.5) * 2e-4;
  for (let i = 0; i < c.samples.length; i++) out[lead + i] += c.samples[i];
  // Real vowels swell in over a few tens of ms, which moves the measured vowel start; the same
  // 30 ms rise here keeps preset and recording lengths measured alike.
  const rise = Math.round(SR * 0.03);
  for (let i = 0; i < n; i++) out[lead + c.samples.length + i] += v[i] * g * (i < rise ? 0.5 - 0.5 * Math.cos((Math.PI * i) / rise) : 1);
  return E.measureCv(out, SR, spec.family);
}

/** How far a real recording is from a preset's rendering (same vowel). */
function distance(real, synth) {
  let d = E.spectrumDistance(real.body, synth.body);
  if (real.burstSpectrum && synth.burstSpectrum) d += 0.5 * E.spectrumDistance(real.burstSpectrum, synth.burstSpectrum);
  else if (Boolean(real.burstSpectrum) !== Boolean(synth.burstSpectrum)) d += 6;
  d += 4 * Math.abs(Math.log2(Math.max(4, real.noiseMs) / Math.max(4, synth.noiseMs)));
  return d;
}

const { byConsonant, stats } = loadReferences(banks);
console.log(`${banks.length} bank(s): ${stats.used} CV recordings measured (${stats.outliers} length outliers, ${stats.failed} unusable)\n`);

const presets = E.JAPANESE_CONSONANTS.filter(c => c.id !== 'N');
const VOWELS = ['a', 'i', 'u', 'e', 'o'];
const synth = new Map();
for (const p of presets) for (const v of VOWELS) synth.set(`${p.id}|${v}`, synthCv(p, v));

const median = xs => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);
let total = 0;
let correct = 0;
const rows = [];
for (const p of presets) {
  const refs = byConsonant.get(p.id) ?? [];
  if (!refs.length) { rows.push(`${p.id.padEnd(3)}   -   no recordings`); continue; }
  const landed = new Map();
  for (const r of refs) {
    let best = null;
    let bestD = Infinity;
    for (const q of presets) {
      const d = distance(r.measurement, synth.get(`${q.id}|${r.vowel}`));
      if (d < bestD) { bestD = d; best = q.id; }
    }
    landed.set(best, (landed.get(best) ?? 0) + 1);
  }
  const hit = landed.get(p.id) ?? 0;
  total += refs.length;
  correct += hit;
  const confusions = [...landed].filter(([id]) => id !== p.id).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, n]) => `${id} ${n}`).join(', ');
  const realLen = median(refs.map(r => r.measurement.noiseMs));
  const realLvl = median(refs.map(r => r.measurement.levelDb));
  const realCen = median(refs.map(r => r.measurement.body.centroidHz));
  const s = VOWELS.map(v => synth.get(`${p.id}|${v}`));
  const synLen = median(s.map(x => x.noiseMs));
  const synLvl = median(s.map(x => x.levelDb));
  const synCen = median(s.map(x => x.body.centroidHz));
  rows.push(`${p.id.padEnd(3)} ${String(Math.round((100 * hit) / refs.length)).padStart(3)}%  (${String(hit).padStart(2)}/${String(refs.length).padEnd(2)})  ${(confusions || '-').padEnd(22)}  length ${String(Math.round(realLen)).padStart(3)} / ${String(Math.round(synLen)).padStart(3)} ms   level ${realLvl.toFixed(0).padStart(3)} / ${synLvl.toFixed(0).padStart(3)} dB   centre ${String(Math.round(realCen)).padStart(5)} / ${String(Math.round(synCen)).padStart(5)} Hz`);
}
console.log('     hit   (n)     real ones landing on       real / preset (medians)');
for (const r of rows) console.log(r);
console.log(`\nidentified as their own preset: ${correct}/${total} (${Math.round((100 * correct) / Math.max(1, total))}%; chance ~${Math.round(100 / presets.length)}%)`);
