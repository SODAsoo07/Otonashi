/**
 * M1 gate: every consonant family can be expressed by the segment model, and each segment
 * carries the acoustic cue it exists for. Values are structural checks on the starting presets
 * (BASE_JAPANESE_CONSONANTS), not on presets fitted to recordings (M3), which may differ.
 */
import {
  BASE_JAPANESE_CONSONANTS,
  KOREAN_CODAS,
  KOREAN_ONSETS,
  JAPANESE_VOWEL_FORMANTS,
  renderConsonant,
  type ConsonantFamily,
  type ConsonantRenderContext,
  type ConsonantRenderResult,
  type ConsonantSpec,
  type JapaneseVowel,
  type SegmentKind,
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
const F0 = 150;
const ctx = (vowel: JapaneseVowel = 'a', seed = 7): ConsonantRenderContext => ({
  sampleRate: SR, vowel: JAPANESE_VOWEL_FORMANTS[vowel], f0: F0, vowelRmsDb: -14, seed,
});
const preset = (id: string): ConsonantSpec => {
  const spec = BASE_JAPANESE_CONSONANTS.find(s => s.id === id);
  if (!spec) throw new Error(`missing preset ${id}`);
  return spec;
};
const render = (id: string, vowel: JapaneseVowel = 'a', seed = 7) => renderConsonant(preset(id), ctx(vowel, seed));
const segment = (r: ConsonantRenderResult, kind: SegmentKind, nth = 0) => {
  const s = r.segments.filter(x => x.kind === kind)[nth];
  if (!s) throw new Error(`no ${kind} segment`);
  return r.samples.subarray(s.startSample, s.endSample);
};

const rmsDb = (x: Float32Array) => {
  let s = 0;
  for (const v of x) s += v * v;
  const rms = Math.sqrt(s / Math.max(1, x.length));
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
};

/** Power spectrum by direct DFT at 50 Hz steps (segments are short; speed is fine). */
function spectrum(x: Float32Array): { hz: number; p: number }[] {
  const out: { hz: number; p: number }[] = [];
  const w = x.map((v, i) => v * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (x.length - 1))));
  for (let hz = 50; hz < SR / 2; hz += 50) {
    let re = 0;
    let im = 0;
    const k = (2 * Math.PI * hz) / SR;
    for (let i = 0; i < w.length; i++) {
      re += w[i] * Math.cos(k * i);
      im -= w[i] * Math.sin(k * i);
    }
    out.push({ hz, p: re * re + im * im });
  }
  return out;
}
const centroid = (x: Float32Array) => {
  const s = spectrum(x);
  const total = s.reduce((a, b) => a + b.p, 0);
  return s.reduce((a, b) => a + b.hz * b.p, 0) / total;
};
const bandShare = (x: Float32Array, lo: number, hi: number) => {
  const s = spectrum(x);
  const total = s.reduce((a, b) => a + b.p, 0);
  return s.filter(b => b.hz >= lo && b.hz < hi).reduce((a, b) => a + b.p, 0) / total;
};
/** Normalized autocorrelation at one F0 period: near 1 for a voiced, periodic signal. */
const periodicity = (x: Float32Array, f0 = F0) => {
  const lag = Math.round(SR / f0);
  let num = 0;
  let a = 0;
  let b = 0;
  for (let i = 0; i + lag < x.length; i++) {
    num += x[i] * x[i + lag];
    a += x[i] * x[i];
    b += x[i + lag] * x[i + lag];
  }
  return num / Math.sqrt(a * b || 1);
};
/**
 * How strongly the noise envelope pulses at F0: envelope spectrum at F0 over its average at
 * off-harmonic rates. The signal is high-passed first so a voice bar does not count.
 */
const modulationAtF0 = (x: Float32Array) => {
  let lp = 0;
  const kHp = Math.exp((-2 * Math.PI * 1500) / SR);
  let env = 0;
  const kEnv = Math.exp(-1 / (0.0005 * SR));
  const e = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    lp = kHp * lp + (1 - kHp) * x[i];
    e[i] = env = kEnv * env + (1 - kEnv) * Math.abs(x[i] - lp);
  }
  const mean = e.reduce((a, b) => a + b, 0) / e.length;
  const mag = (hz: number) => {
    let re = 0;
    let im = 0;
    for (let i = 0; i < e.length; i++) {
      re += (e[i] - mean) * Math.cos((2 * Math.PI * hz * i) / SR);
      im -= (e[i] - mean) * Math.sin((2 * Math.PI * hz * i) / SR);
    }
    return Math.hypot(re, im);
  };
  const off = [0.55, 0.75, 1.3, 1.6, 2.45].map(r => mag(r * F0));
  return mag(F0) / (off.reduce((a, b) => a + b, 0) / off.length);
};
const fmt = (v: number) => v.toFixed(0);

console.log('every preset renders');
{
  const families = new Set<ConsonantFamily>();
  for (const spec of BASE_JAPANESE_CONSONANTS) {
    families.add(spec.family);
    const r = renderConsonant(spec, ctx());
    const again = renderConsonant(spec, ctx());
    const expected = spec.segments.reduce((a, s) => a + Math.max(1, Math.round((s.durationMs / 1000) * SR)), 0);
    const finite = r.samples.every(Number.isFinite);
    const peak = r.samples.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
    const ordered = r.segments.every((s, i) => s.kind === spec.segments[i].kind && (i === 0 || s.startSample === r.segments[i - 1].endSample));
    check(finite && r.samples.length === expected && ordered && peak < 1 && r.samples.every((v, i) => v === again.samples[i]),
      `${spec.id}: ${spec.segments.map(s => s.kind).join(' > ')} (${r.samples.length} samples, peak ${peak.toFixed(2)}, deterministic)`);
  }
  check(families.size === 6, `presets cover all six families (${[...families].join(', ')})`);
  check(['k', 't', 'p', 'g', 'd', 'b', 's', 'sh', 'h', 'ç', 'ɸ', 'z', 'j', 'ts', 'ch', 'n', 'm', 'N', 'r', 'y', 'w'].every(id => BASE_JAPANESE_CONSONANTS.some(s => s.id === id)),
    'the plan\'s Japanese consonant list is complete');
}

console.log('voiceless stops: silent closure, place-specific burst, aspiration');
{
  for (const id of ['k', 't', 'p']) check(rmsDb(segment(render(id), 'closure')) === -Infinity, `${id}: closure is silent`);
  const c = { p: centroid(segment(render('p'), 'burst')), k: centroid(segment(render('k'), 'burst')), t: centroid(segment(render('t'), 'burst')) };
  check(c.p < c.k && c.k < c.t, `burst centroid p < k < t (${fmt(c.p)} < ${fmt(c.k)} < ${fmt(c.t)} Hz)`);
  const ki = centroid(segment(render('k', 'i'), 'burst'));
  const ku = centroid(segment(render('k', 'u'), 'burst'));
  check(ki > ku + 300, `k burst follows the vowel: ki ${fmt(ki)} Hz > ku ${fmt(ku)} Hz`);
  const ka = segment(render('k', 'a'), 'aspiration');
  const kiAsp = segment(render('k', 'i'), 'aspiration');
  check(Math.abs(rmsDb(ka) - (-14 - 14)) < 0.1, `aspiration level is set relative to the vowel (${rmsDb(ka).toFixed(1)} dBFS)`);
  check(centroid(kiAsp) > centroid(ka), 'aspiration takes the following vowel\'s formants (ki brighter than ka)');
}

console.log('voiced stops: voice bar, burst, voicing');
{
  for (const id of ['g', 'd', 'b']) {
    const r = render(id);
    const bar = segment(r, 'closure');
    check(rmsDb(bar) > -40 && centroid(bar) < 600 && periodicity(bar) > 0.6,
      `${id}: closure voice bar is low (${fmt(centroid(bar))} Hz) and periodic at F0 (${periodicity(bar).toFixed(2)})`);
    // The preset voicing is 15-20 ms (two or three cycles); measure the same structure over 60 ms.
    const long = { ...preset(id), segments: preset(id).segments.map(seg => (seg.kind === 'voicing' ? { ...seg, durationMs: 60 } : seg)) };
    const p = periodicity(segment(renderConsonant(long, ctx()), 'voicing'));
    check(p > 0.6, `${id}: voicing into the vowel is periodic (${p.toFixed(2)} over 60 ms)`);
  }
}

console.log('voiceless fricatives: place by spectrum');
{
  const c = { s: centroid(segment(render('s'), 'frication')), sh: centroid(segment(render('sh'), 'frication')), h: centroid(segment(render('h'), 'aspiration')) };
  check(c.s > c.sh && c.sh > c.h, `centroid s > sh > h (${fmt(c.s)} > ${fmt(c.sh)} > ${fmt(c.h)} Hz)`);
  check(c.s > 5000, `s energy sits high (${fmt(c.s)} Hz)`);
  const low = bandShare(segment(render('s'), 'frication'), 0, 2000);
  check(low < 0.02, `s low end is cut by the 4th-order high-pass (${(low * 100).toFixed(2)}% below 2 kHz)`);
  const ç = centroid(segment(render('ç'), 'frication'));
  check(ç > c.h && ç < c.s, `ç sits between h and s (${fmt(ç)} Hz)`);
  const ɸ = segment(render('ɸ'), 'frication');
  // A flat spectrum puts about 2/22 of its power below 2 kHz.
  check(rmsDb(ɸ) < rmsDb(segment(render('s'), 'frication')) - 6 && bandShare(ɸ, 0, 2000) > 0.05,
    `ɸ is weak and spectrally flat (${(bandShare(ɸ, 0, 2000) * 100).toFixed(1)}% below 2 kHz)`);
}

console.log('voiced fricatives: modulated noise over a voice bar');
{
  for (const [voiced, voiceless] of [['z', 's'], ['j', 'sh']] as const) {
    const v = segment(render(voiced), 'frication');
    const u = segment(render(voiceless), 'frication');
    check(bandShare(v, 0, 400) > 0.01 && bandShare(u, 0, 400) < 0.001, `${voiced}: voice bar energy below 400 Hz (${(bandShare(v, 0, 400) * 100).toFixed(1)}%, ${voiceless} ${(bandShare(u, 0, 400) * 100).toFixed(3)}%)`);
    check(modulationAtF0(v) > 3 && modulationAtF0(u) < 3, `${voiced}: noise envelope pulses at F0 (${modulationAtF0(v).toFixed(1)}x vs ${voiceless} ${modulationAtF0(u).toFixed(1)}x)`);
  }
}

console.log('affricates: closure, burst, short frication');
{
  for (const [id, fric] of [['ts', 's'], ['ch', 'sh']] as const) {
    const r = render(id);
    check(rmsDb(segment(r, 'closure')) === -Infinity, `${id}: closure is silent`);
    const f = segment(r, 'frication').length;
    const full = segment(render(fric), 'frication').length;
    check(f < full, `${id}: frication shorter than ${fric} (${f} < ${full} samples)`);
    check(Math.abs(centroid(segment(r, 'frication')) - centroid(segment(render(fric), 'frication'))) < 1000, `${id}: frication has ${fric}'s spectrum`);
  }
}

console.log('sonorants: voiced murmur, flap, glides');
{
  for (const id of ['n', 'm', 'N', 'r', 'y', 'w']) {
    check(periodicity(segment(render(id), 'voicing')) > 0.5, `${id}: periodic at F0 (${periodicity(segment(render(id), 'voicing')).toFixed(2)})`);
  }
  for (const id of ['n', 'm', 'N']) {
    const share = bandShare(segment(render(id), 'voicing'), 0, 800);
    check(share > 0.8, `${id}: nasal murmur concentrated below 800 Hz (${(share * 100).toFixed(0)}%)`);
  }
  const y = segment(render('y', 'a'), 'voicing');
  const half = Math.floor(y.length / 2);
  check(bandShare(y.subarray(0, half), 1800, 2800) > bandShare(y.subarray(half), 1800, 2800), 'y glides from a high F2 toward the vowel');
  const f2w = bandShare(segment(render('w'), 'voicing'), 1500, 3000);
  const f2y = bandShare(segment(render('y'), 'voicing'), 1500, 3000);
  check(f2w < f2y, `w has less F2-region energy than y (${(f2w * 100).toFixed(1)}% vs ${(f2y * 100).toFixed(1)}%)`);
  const r = segment(render('r'), 'voicing');
  const third = Math.floor(r.length / 3);
  check(rmsDb(r.subarray(third, 2 * third)) < rmsDb(r.subarray(0, third)), 'r has its flap dip in the middle');
}

console.log('korean presets (tract tab timeline)');
{
  for (const [label, table] of [['onset', KOREAN_ONSETS], ['coda', KOREAN_CODAS]] as const) {
    for (const spec of Object.values(table)) {
      const r = renderConsonant(spec, ctx());
      check(r.samples.every(Number.isFinite) && r.samples.length > 0, `${label} ${spec.id}: ${spec.segments.map(s => s.kind).join(' > ')}`);
    }
  }
  check(['ㄱ', 'ㅋ', 'ㄴ', 'ㄷ', 'ㅌ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅍ', 'ㅅ', 'ㅈ', 'ㅊ', 'ㅎ'].every(k => KOREAN_ONSETS[k]), 'every onset on the tract tab\'s consonant track has a preset');
  check(['ㄱ', 'ㄷ', 'ㅂ', 'ㄴ', 'ㅁ', 'ㅇ', 'ㄹ'].every(k => KOREAN_CODAS[k]), 'every coda on the coda track has a preset');
  for (const [lenis, aspirated] of [['ㄱ', 'ㅋ'], ['ㄷ', 'ㅌ'], ['ㅂ', 'ㅍ']] as const) {
    const l = segment(renderConsonant(KOREAN_ONSETS[lenis], ctx()), 'aspiration');
    const a = segment(renderConsonant(KOREAN_ONSETS[aspirated], ctx()), 'aspiration');
    check(a.length > 2 * l.length && rmsDb(a) > rmsDb(l) + 5, `${aspirated} has longer, louder aspiration than ${lenis} (${a.length} vs ${l.length} samples, ${(rmsDb(a) - rmsDb(l)).toFixed(1)} dB)`);
  }
  for (const k of ['ㄱ', 'ㄷ', 'ㅂ']) check(rmsDb(renderConsonant(KOREAN_CODAS[k], ctx()).samples) === -Infinity, `coda ${k} is unreleased (closure only)`);
}

console.log('sources and seeds');
{
  const a = render('s', 'a', 1).samples;
  const b = render('s', 'a', 2).samples;
  check(a.some((v, i) => v !== b[i]), 'a new seed changes the noise');
  const found = new Float32Array(SR / 4).map((_, i) => Math.sin(i * 0.37) * Math.sin(i * 0.011));
  const withFile = renderConsonant(preset('s'), ctx(), { noise: found });
  const withFileAgain = renderConsonant(preset('s'), ctx('a', 99), { noise: found });
  check(withFile.samples.some((v, i) => v !== a[i]) && withFile.samples.every((v, i) => v === withFileAgain.samples[i]),
    'a noise source file replaces generated noise (and the seed no longer matters)');
  const hum = new Float32Array(SR).map((_, i) => Math.sin((2 * Math.PI * 110 * i) / SR));
  const nVoice = renderConsonant(preset('n'), ctx(), { voice: hum });
  check(periodicity(segment(nVoice, 'voicing'), 110) > 0.8, 'a voice source file drives voicing');
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall M1 consonant checks passed');
