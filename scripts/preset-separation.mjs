/**
 * How distinct the consonant presets are once rendered into a found-sound bank: the guard to run
 * after changing presets (next to compare-to-voicebanks.mjs, which checks them against real
 * recordings).
 *
 *   npm run engine:build && node scripts/preset-separation.mjs
 *
 * Two test materials (a dark struck cup, a bright buzz), strengths 0 / 3 / 5. For each: the
 * spectrum distance between every pair of CV onsets (consonant + first 60 ms of vowel), its mean
 * and closest pairs, the mean consonant level against the vowel, and 음원 점검 level warnings.
 *
 * The spectrum distance cannot see timing, so voiced / voiceless stops (が/か, だ/た, ば/ぱ) look
 * close on a noisy material even when they sound apart: the 'prevoicing' figure is the level
 * and periodicity of the voiced stops' closure (5-30 ms in) against the vowel, the cue that
 * tells them apart at the start of a bank entry (the voiceless closure is silent).
 */
const E = await import(new URL('../dist-engine/packages/engine-renderer/src/index.js', import.meta.url).href);

const SR = 48000;
const sr = 44100;
const n = Math.round(SR * 1.4);
const st = Math.round(SR * 0.2);
const cup = new Float32Array(n);
for (let i = st; i < n; i++) {
  const t = (i - st) / SR;
  let v = 0;
  for (const [m, a] of [[1, 1], [2.01, 0.5], [2.98, 0.3], [4.1, 0.2], [5.4, 0.1]]) v += a * Math.sin(2 * Math.PI * 220 * m * t);
  cup[i] = v * 0.35 * Math.exp(-t * 0.6);
}
const buzz = new Float32Array(n);
let seed = 7;
for (let i = st; i < n; i++) {
  const t = (i - st) / SR;
  let v = 0;
  for (let k = 1; k < 40; k++) v += Math.sin(2 * Math.PI * 220 * k * t) / Math.sqrt(k);
  v += (((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5) * 2;
  buzz[i] = 0.05 * v;
}

const ALIASES = ['か', 'た', 'ぱ', 'さ', 'し', 'は', 'ふ', 'な', 'ま', 'ら', 'が', 'だ', 'ば', 'ざ', 'じ', 'つ', 'ち', 'や', 'わ'];
const periodicity = x => {
  let best = 0;
  for (let lag = 88; lag <= 530; lag++) {
    let a = 0, b = 0, c = 0;
    for (let i = 0; i + lag < x.length; i++) { a += x[i] * x[i + lag]; b += x[i] * x[i]; c += x[i + lag] * x[i + lag]; }
    best = Math.max(best, a / Math.sqrt(b * c + 1e-20));
  }
  return best;
};
const db = x => 10 * Math.log10(x.reduce((s, v) => s + v * v, 0) / x.length + 1e-20);

for (const [name, x] of [['cup', cup], ['buzz', buzz]]) {
  for (const level of [0, 3, 5]) {
    const settings = { ...E.DEFAULT_TANDOKU_SETTINGS, level };
    const p = E.prepareTandoku({ samples: x, sampleRate: SR }, undefined, settings);
    const feats = {};
    const levels = [];
    const prevoicing = [];
    for (const a of ALIASES) {
      const r = E.renderTandokuEntry(p, E.JAPANESE_TANDOKU.find(e => e.alias === a), settings);
      const c = r.phonemes.find(q => q.kind === 'consonant');
      const v = r.phonemes.find(q => q.kind === 'vowel');
      feats[a] = E.spectrumFeatures(r.samples.subarray(c.start, v.start + Math.round(0.06 * sr)), sr);
      const cons = r.samples.subarray(c.start, c.end);
      const audible = [];
      for (let i = 0; i + 220 <= cons.length; i += 220) { const f = cons.subarray(i, i + 220); if (db(f) > -60) audible.push(...f); }
      levels.push(db(Float32Array.from(audible)) - db(r.samples.subarray(v.start + 6615, v.start + 15435)));
      if ('がだば'.includes(a)) {
        const head = r.samples.subarray(c.start + 220, c.start + 1323);
        prevoicing.push(`${(db(head) - db(r.samples.subarray(v.start + 6615, v.start + 15435))).toFixed(0)} dB ${periodicity(head).toFixed(2)}`);
      }
    }
    const d = [];
    for (let i = 0; i < ALIASES.length; i++) for (let j = i + 1; j < ALIASES.length; j++) d.push([ALIASES[i] + ALIASES[j], E.spectrumDistance(feats[ALIASES[i]], feats[ALIASES[j]])]);
    d.sort((a, b) => a[1] - b[1]);
    const mean = d.reduce((a, b) => a + b[1], 0) / d.length;
    const warn = E.buildTandokuVoicebank(p, settings).check.issues.filter(i => i.code === 'level-ratio').length;
    console.log(`${name.padEnd(4)} strength ${level}: pair distance mean ${mean.toFixed(1)}, closest ${d.slice(0, 4).map(q => `${q[0]} ${q[1].toFixed(1)}`).join(', ')} | consonant level ${(levels.reduce((a, b) => a + b, 0) / levels.length).toFixed(1)} dB | level warnings ${warn} | prevoicing ${prevoicing.join(', ')}`);
  }
}
