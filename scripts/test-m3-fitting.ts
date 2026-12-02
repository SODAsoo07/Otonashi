/**
 * M3 engine: measuring recorded CVs and fitting segment-model parameters to them.
 * References here are synthetic CVs rendered from known specs, so the right answer is known:
 * the measurement must recover their timing and level, and fitting from the default presets
 * must move the spectrum toward them. (The M3 gate itself is a blind listening test.)
 */
import {
  JAPANESE_VOWEL_FORMANTS,
  MEASURE_BANDS,
  Resonator,
  fitConsonant,
  findConsonantPreset,
  glottalSource,
  measureCv,
  powerSpectrum,
  renderConsonant,
  sanitizePresetPack,
  sanitizeConsonantSpec,
  checkConsonantName,
  newSegment,
  SEGMENT_KINDS,
  spectrumDistance,
  spectrumFeatures,
  spliceOntoReference,
  type ConsonantSpec,
  type FitReference,
  type JapaneseVowel,
} from '../packages/engine-renderer/src/index.js';

let failures = 0;
function check(condition: unknown, message: string): void {
  if (condition) console.log(`  ok  ${message}`);
  else {
    failures += 1;
    console.error(`  FAIL ${message}`);
  }
}

const SR = 44100;
const F0 = 140;
const VOWEL_DB = -20;
const LEAD_MS = 200;
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const preset = (id: string): ConsonantSpec => clone(findConsonantPreset(id)!);
const rmsDb = (x: Float32Array) => 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / Math.max(1, x.length));

/** Cascade-formant vowel from a glottal source at VOWEL_DB, with a short fade-in. */
function vowel(v: JapaneseVowel, ms: number): Float32Array {
  const n = Math.round((ms / 1000) * SR);
  const f = JAPANESE_VOWEL_FORMANTS[v];
  const rs = [new Resonator(SR, f.f1, f.b1, 'dc'), new Resonator(SR, f.f2, f.b2, 'dc'), new Resonator(SR, f.f3, f.b3, 'dc')];
  const src = glottalSource(n, F0, SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let x = src[i];
    for (const r of rs) x = r.process(x);
    out[i] = x;
  }
  const g = Math.pow(10, VOWEL_DB / 20) / Math.sqrt(out.reduce((a, x) => a + x * x, 0) / n);
  const fade = Math.round(0.005 * SR);
  for (let i = 0; i < n; i++) out[i] *= g * Math.min(1, i / fade);
  return out;
}

interface Synthetic {
  samples: Float32Array;
  consonantStart: number;
  vowelStart: number;
  /** Sample where the first non-closure segment starts. */
  releaseStart: number;
}

/** Lead silence + the spec rendered at VOWEL_DB + the vowel. */
function synthCv(spec: ConsonantSpec, v: JapaneseVowel, seed = 11): Synthetic {
  const c = renderConsonant(spec, { sampleRate: SR, vowel: JAPANESE_VOWEL_FORMANTS[v], f0: F0, vowelRmsDb: VOWEL_DB, seed });
  const vw = vowel(v, 500);
  const lead = Math.round((LEAD_MS / 1000) * SR);
  const out = new Float32Array(lead + c.samples.length + vw.length + Math.round(0.1 * SR));
  // A faint noise floor like a real room.
  let s = 5;
  for (let i = 0; i < out.length; i++) out[i] = (((s = (s * 16807) % 2147483647) / 2147483647) - 0.5) * 2e-4;
  for (let i = 0; i < c.samples.length; i++) out[lead + i] += c.samples[i];
  for (let i = 0; i < vw.length; i++) out[lead + c.samples.length + i] += vw[i];
  const release = c.segments.find(x => x.kind !== 'closure')!;
  const closureSilent = spec.segments[0].kind === 'closure' && !spec.segments[0].voiceBar;
  return {
    samples: out,
    consonantStart: lead + (closureSilent ? release.startSample : 0),
    vowelStart: lead + c.samples.length,
    releaseStart: lead + release.startSample,
  };
}

const ms = (n: number) => (n / SR) * 1000;

console.log('spectrum');
{
  const x = new Float32Array(4096).map((_, i) => Math.sin((2 * Math.PI * 1250 * i) / SR));
  const p = powerSpectrum(x, 1024);
  let peak = 0;
  for (let k = 1; k < p.length; k++) if (p[k] > p[peak]) peak = k;
  check(Math.abs((peak * SR) / 1024 - 1250) < SR / 1024, `FFT peak of a 1250 Hz sine at ${((peak * SR) / 1024).toFixed(0)} Hz`);
  const f = spectrumFeatures(x, SR);
  const loudest = f.bandsDb.indexOf(Math.max(...f.bandsDb));
  check(MEASURE_BANDS[loudest][0] === 1000, `its energy is in the 1000-1500 Hz band (band ${loudest})`);
  check(Math.abs(f.centroidHz - 1250) < 60, `centroid ${f.centroidHz.toFixed(0)} Hz`);
  const lo = spectrumFeatures(renderConsonant(preset('sh'), { sampleRate: SR, vowel: JAPANESE_VOWEL_FORMANTS.a, f0: F0, vowelRmsDb: -20, seed: 1 }).samples, SR);
  const hi = spectrumFeatures(renderConsonant(preset('s'), { sampleRate: SR, vowel: JAPANESE_VOWEL_FORMANTS.a, f0: F0, vowelRmsDb: -20, seed: 1 }).samples, SR);
  check(hi.centroidHz > lo.centroidHz + 500, `s is brighter than sh (centroid ${hi.centroidHz.toFixed(0)} vs ${lo.centroidHz.toFixed(0)} Hz)`);
  check(spectrumDistance(hi, hi) === 0 && spectrumDistance(hi, lo) > 3, `distance is 0 to itself and clear between s and sh (${spectrumDistance(hi, lo).toFixed(1)})`);
}

console.log('segmentation of recorded CVs');
const cases: Array<[string, JapaneseVowel]> = [['k', 'a'], ['t', 'o'], ['s', 'a'], ['sh', 'i'], ['h', 'a'], ['ts', 'u'], ['g', 'a'], ['z', 'a'], ['n', 'a'], ['m', 'o']];
for (const [id, v] of cases) {
  const spec = preset(id);
  const syn = synthCv(spec, v);
  const m = measureCv(syn.samples, SR, spec.family);
  const seg = m.segmentation;
  const expectedNoise = ms(syn.vowelStart - syn.releaseStart);
  // Voiced stops' short voicing segment is part of the vowel's periodic run, so it may merge.
  const voicing = spec.family === 'voiced-stop' ? spec.segments[2].durationMs : 0;
  check(Math.abs(ms(seg.vowelStart - syn.vowelStart)) <= 10 + voicing, `${id}${v}: vowel start ${ms(seg.vowelStart).toFixed(0)} ms (true ${ms(syn.vowelStart).toFixed(0)})`);
  check(Math.abs(m.noiseMs - expectedNoise) <= 12 + voicing, `${id}${v}: consonant length ${m.noiseMs.toFixed(0)} ms (true ${expectedNoise.toFixed(0)})`);
  if (['voiceless-stop', 'voiced-stop', 'affricate'].includes(spec.family)) {
    check(seg.burst !== null && Math.abs(ms(seg.burst - syn.releaseStart)) <= 3, `${id}${v}: burst at ${seg.burst !== null ? ms(seg.burst).toFixed(1) : '-'} ms (true ${ms(syn.releaseStart).toFixed(1)})`);
  }
  if (spec.family === 'voiced-stop') {
    check(m.closureMs !== null && Math.abs(m.closureMs - spec.segments[0].durationMs) <= 8, `${id}${v}: voiced closure ${m.closureMs?.toFixed(0)} ms (true ${spec.segments[0].durationMs})`);
  }
  check(Math.abs(m.vowelRmsDb - VOWEL_DB) < 1.5, `${id}${v}: vowel level ${m.vowelRmsDb.toFixed(1)} dBFS`);
  check(m.f0 !== null && Math.abs(m.f0 - F0) < 6, `${id}${v}: vowel pitch ${m.f0?.toFixed(1)} Hz`);
}
{
  // Fricative level relative to the vowel is a preset value the measurement must read back.
  const spec = preset('s');
  const m = measureCv(synthCv(spec, 'a').samples, SR, spec.family);
  const seg = spec.segments[0];
  check(Math.abs(m.levelDb - seg.levelDb) < 1.5, `s level ${m.levelDb.toFixed(1)} dB re vowel (preset ${seg.levelDb})`);
}

console.log('fitting');
type Target = { id: string; vowels: JapaneseVowel[]; target: ConsonantSpec; describe: string };
const targets: Target[] = [];
{
  const s = preset('s');
  const f = s.segments[0];
  if (f.kind === 'frication') { f.durationMs = 150; f.levelDb = -4; f.highpassHz = 2500; f.gains = { a2: null, a3: -12, a4: 0, a5: -6, a6: -18, ab: null }; }
  targets.push({ id: 's', vowels: ['a', 'o'], target: s, describe: 'darker, longer, louder s' });
}
{
  const k = preset('k');
  const b = k.segments[1];
  const a = k.segments[2];
  if (b.kind === 'burst') { b.shape = 'diffuse-rising'; b.peakHz = 3000; }
  a.durationMs = 60;
  a.levelDb = -10;
  targets.push({ id: 'k', vowels: ['a', 'i', 'u'], target: k, describe: 'k with a high diffuse burst and long VOT' });
}
{
  const n = preset('n');
  const v = n.segments[0];
  if (v.kind === 'voicing') { v.formants = [300, 1800, 2800]; v.durationMs = 70; v.levelDb = -9; }
  targets.push({ id: 'n', vowels: ['a', 'o'], target: n, describe: 'n with a higher murmur' });
}

for (const t of targets) {
  const refs: FitReference[] = t.vowels.map((v, k) => ({ vowel: v, measurement: measureCv(synthCv(t.target, v, 100 + k).samples, SR, t.target.family) }));
  const t0 = Date.now();
  const fit = fitConsonant(preset(t.id), refs, { seed: 3 });
  const took = Date.now() - t0;
  check(fit.cost < fit.initialCost * 0.6, `${t.id} (${t.describe}): cost ${fit.initialCost.toFixed(2)} -> ${fit.timedCost.toFixed(2)} (timing/levels) -> ${fit.cost.toFixed(2)} (${fit.evaluations} renders, ${took} ms)`);
  check(took < 15000, `${t.id}: fitting time ${took} ms`);

  // Timing and level of the main (last) segment come back.
  const last = (s: ConsonantSpec) => s.segments[s.segments.length - 1];
  const tol = t.target.family === 'sonorant' ? 15 : 12;
  check(Math.abs(last(fit.spec).durationMs - last(t.target).durationMs) <= tol, `${t.id}: ${last(t.target).kind} length ${last(fit.spec).durationMs} ms (target ${last(t.target).durationMs})`);
  check(Math.abs(last(fit.spec).levelDb - last(t.target).levelDb) <= 2.5, `${t.id}: ${last(t.target).kind} level ${last(fit.spec).levelDb} dB (target ${last(t.target).levelDb})`);

  // The fitted consonant, rendered on its own, is spectrally closer to the target than the preset is.
  const ctx = (v: JapaneseVowel) => ({ sampleRate: SR, vowel: JAPANESE_VOWEL_FORMANTS[v], f0: F0, vowelRmsDb: -20, seed: 77 });
  const body = (s: ConsonantSpec, v: JapaneseVowel) => {
    const r = renderConsonant(s, ctx(v));
    const seg = r.segments[r.segments.length - 1];
    return spectrumFeatures(r.samples.subarray(seg.startSample, seg.endSample), SR);
  };
  for (const v of t.vowels) {
    const before = spectrumDistance(body(preset(t.id), v), body(t.target, v));
    const after = spectrumDistance(body(fit.spec, v), body(t.target, v));
    check(after < before * 0.6 || after < 1.5, `${t.id}${v}: spectrum distance to the target ${before.toFixed(2)} -> ${after.toFixed(2)} (new seed)`);
  }
  check(fit.comparisons.length === refs.length && fit.comparisons.every(c => c.reference.bandsDb.length === MEASURE_BANDS.length), `${t.id}: overlay spectra for every reference`);
}
{
  const n = targets.find(t => t.id === 'n')!;
  const refs: FitReference[] = n.vowels.map((v, k) => ({ vowel: v, measurement: measureCv(synthCv(n.target, v, 100 + k).samples, SR, 'sonorant') }));
  const f = fitConsonant(preset('n'), refs, { seed: 3 }).spec.segments[0];
  const formants = f.kind === 'voicing' && Array.isArray(f.formants) ? f.formants : [0, 0, 0];
  check(Math.abs(formants[1] - 1800) <= 300, `n: murmur F2 ${formants[1]} Hz (target 1800, preset 1500; fitted ${formants.join("/")})`);
}
{
  // Fitting is deterministic.
  const refs: FitReference[] = [{ vowel: 'a', measurement: measureCv(synthCv(targets[0].target, 'a').samples, SR, 'voiceless-fricative') }];
  const a = fitConsonant(preset('s'), refs, { seed: 4 });
  const b = fitConsonant(preset('s'), refs, { seed: 4 });
  check(JSON.stringify(a.spec) === JSON.stringify(b.spec) && a.cost === b.cost, 'same references and seed give the same fit');
}

console.log('A/B splice and preset packs');
{
  const syn = synthCv(preset('k'), 'a');
  const m = measureCv(syn.samples, SR, 'voiceless-stop');
  const fit = fitConsonant(preset('k'), [{ vowel: 'a', measurement: m }], { seed: 2 });
  const b = spliceOntoReference(fit.spec, m, 'a', 2);
  const lead = b.length - m.samples.length;
  let same = true;
  for (let i = m.segmentation.vowelStart; i < m.samples.length; i += 97) if (Math.abs(b[lead + i] - m.samples[i]) > 1e-6) same = false;
  check(same, 'B keeps the recorded vowel sample for sample after the vowel start');
  const consonantPart = b.subarray(lead + m.segmentation.noiseStart, lead + m.segmentation.vowelStart);
  check(Math.abs(rmsDb(consonantPart) - rmsDb(m.samples.subarray(m.segmentation.noiseStart, m.segmentation.vowelStart))) < 4, `B's consonant is about as loud as A's (${rmsDb(consonantPart).toFixed(1)} vs ${rmsDb(m.samples.subarray(m.segmentation.noiseStart, m.segmentation.vowelStart)).toFixed(1)} dB)`);

  const pack = sanitizePresetPack({ schema: 'otonashi-consonant-presets-1', source: 'test', consonants: [fit.spec, { bad: true }] });
  check(pack !== null && pack.consonants.length === 1 && pack.consonants[0].id === 'k', 'preset pack keeps valid consonants and drops broken ones');
  check(sanitizePresetPack({ schema: 'other', consonants: [] }) === null, 'a file that is not a preset pack is rejected');
}

console.log('custom consonants');
{
  // Any segments in any order render, and a pack keeps them field for field.
  const custom: ConsonantSpec = { id: 'tx', family: 'affricate', segments: [newSegment('voicing'), newSegment('closure'), newSegment('burst'), newSegment('frication'), newSegment('aspiration')] };
  const r = renderConsonant(custom, { sampleRate: 44100, vowel: JAPANESE_VOWEL_FORMANTS.a, f0: 150, vowelRmsDb: -14, seed: 1 });
  check(r.segments.map(x => x.kind).join(',') === 'voicing,closure,burst,frication,aspiration' && r.samples.every(Number.isFinite), 'a custom consonant with every segment kind, in its own order, renders');
  const pack = sanitizePresetPack({ schema: 'otonashi-consonant-presets-1', source: 'test', consonants: [custom] });
  check(JSON.stringify(pack?.consonants[0]) === JSON.stringify(custom), 'a preset pack keeps a custom consonant unchanged');
  check(SEGMENT_KINDS.every(k => JSON.stringify(sanitizeConsonantSpec({ id: 'q', family: 'sonorant', segments: [newSegment(k)] })?.segments[0]) === JSON.stringify(newSegment(k))), 'every new segment passes the sanitizer as it is');

  // Broken or hostile values are clamped or dropped, so they can't break rendering.
  const bad = sanitizeConsonantSpec({ id: ' zz ', family: 'nope', segments: [
    { kind: 'voicing', durationMs: -5, levelDb: 'loud', formants: [1, 2] },
    { kind: 'frication', durationMs: 1e9, gains: { a2: 'x', a6: 999 }, voiceBarDb: null },
    { kind: 'mystery', durationMs: 10 },
    null,
  ] });
  check(bad !== null && bad.id === 'zz' && bad.family === 'sonorant' && bad.segments.length === 2, 'a broken spec keeps its usable segments, a trimmed name and a valid family');
  const v = bad!.segments[0];
  const f = bad!.segments[1];
  check(v.kind === 'voicing' && v.durationMs === 1 && v.levelDb === newSegment('voicing').levelDb && Array.isArray(v.formants), 'bad numbers fall back or clamp (length >= 1 ms, formants from the template)');
  check(f.kind === 'frication' && f.durationMs === 1000 && f.gains.a6 === 24 && f.gains.a2 === (newSegment('frication') as typeof f).gains.a2, 'frication lengths and gains are clamped');
  check(sanitizeConsonantSpec({ id: 'e', segments: [{ kind: 'mystery' }] }) === null && sanitizeConsonantSpec({ id: '', segments: [newSegment('burst')] }) === null, 'a spec with no usable segment or no name is rejected');
  const rb = renderConsonant(bad!, { sampleRate: 44100, vowel: JAPANESE_VOWEL_FORMANTS.i, f0: 200, vowelRmsDb: -14, seed: 3 });
  check(rb.samples.every(Number.isFinite), 'the cleaned spec renders without NaN');

  const taken = (id: string) => id === 'k';
  check('id' in checkConsonantName(' kw ', taken) && (checkConsonantName(' kw ', taken) as { id: string }).id === 'kw', 'names are trimmed');
  check(['', 'k', 'a b', 'abcdefghijklm'].map(n => checkConsonantName(n, taken)).map(x => ('error' in x ? x.error : 'ok')).join(',') === 'empty,taken,space,long', 'empty, taken, spaced and long names are refused');
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall M3 checks passed');
