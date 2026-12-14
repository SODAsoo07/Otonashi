/**
 * M4 engine: Japanese CVVC from the same renderer. Checks the list covers every VC / VV /
 * ending alias, the oto template is valid, VC and VV transitions move the formants the right
 * way, and the seam check passes a clean bank and catches a broken join.
 * (The M4 gate itself is singing through OpenUtau's CVVC phonemizer with no seam warnings.)
 */
import {
  DEFAULT_TANDOKU_SETTINGS,
  JAPANESE_TANDOKU,
  MEASURE_BANDS,
  VC_CLASSES,
  buildCvvcVoicebank,
  buildTandokuVoicebank,
  checkSeams,
  cvvcLineOto,
  cvvcReclist,
  cvvcRequiredAliases,
  encodeShiftJis,
  otoProblems,
  prepareTandoku,
  renderCvvcLine,
  spectrumFeatures,
  vcClass,
  type MonoSource,
  type TandokuSettings,
} from '../packages/engine-renderer/src/index.js';

let failures = 0;
function check(condition: unknown, message: string): void {
  if (condition) console.log(`  ok  ${message}`);
  else {
    failures += 1;
    console.error(`  FAIL ${message}`);
  }
}

const SR = 48000;
/** The M2 test's struck cup: a click and a slowly decaying inharmonic ring at 220 Hz. */
function cupSource(): MonoSource {
  const n = Math.round(SR * 1.4);
  const x = new Float32Array(n);
  const start = Math.round(SR * 0.2);
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const partials = [[1, 1], [2.01, 0.5], [2.98, 0.3], [4.1, 0.2], [5.4, 0.1]];
  for (let i = start; i < n; i++) {
    const t = (i - start) / SR;
    let v = 0;
    for (const [mult, amp] of partials) v += amp * Math.sin(2 * Math.PI * 220 * mult * t);
    v *= 0.35 * Math.exp(-t * 0.6);
    if (t < 0.008) v += 0.5 * rnd() * (1 - t / 0.008);
    x[i] = v;
  }
  return { samples: x, sampleRate: SR };
}

const settings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'test-cvvc', level: 5 };
const prepared = prepareTandoku(cupSource(), undefined, settings);

console.log('recording list');
{
  const required = cvvcRequiredAliases();
  check(required.length === 6 * (VC_CLASSES.length + 6 + 1), `${required.length} VC / VV / ending aliases required (6 vowels x (${VC_CLASSES.length} VC + 6 VV + R))`);
  const lines = cvvcReclist();
  check(lines.length === 30, `${lines.length} recording lines`);
  check(lines.every(l => /^[a-z0-9_]+$/.test(l.name)) && new Set(lines.map(l => l.name)).size === lines.length, 'line file names are unique ASCII');
  const designed = new Set<string>();
  for (const l of lines) {
    for (let k = 0; k + 1 < l.morae.length; k++) {
      const v = l.morae[k].vowel ?? 'n';
      const cls = vcClass(l.morae[k + 1]);
      designed.add(cls ? `${v} ${cls}` : `${v} ${l.morae[k + 1].alias}`);
    }
    designed.add(`${l.morae[l.morae.length - 1].vowel ?? 'n'} R`);
  }
  check(required.every(a => designed.has(a)), `every required alias has a V→X pair in some line (${required.filter(a => !designed.has(a)).join(', ') || 'none missing'})`);
  check(vcClass(JAPANESE_TANDOKU.find(e => e.alias === 'き')!) === 'ky' && vcClass(JAPANESE_TANDOKU.find(e => e.alias === 'ふ')!) === 'f' && vcClass(JAPANESE_TANDOKU.find(e => e.alias === 'あ')!) === null, 'VC classes: き→ky, ふ→f, あ has none');
}

console.log('VC and VV transitions');
{
  // "i p" ends toward a labial locus (F2 ~1000 Hz): the energy around i's F2 (2300 Hz) falls.
  const band = (x: Float32Array, lo: number) => spectrumFeatures(x, 44100).bandsDb[MEASURE_BANDS.findIndex(b => b[0] === lo)];
  const line = cvvcReclist().find(l => l.name.startsWith('cvvc_i_') && l.morae.some(m => m.alias === 'ぱ'))!;
  const r = renderCvvcLine(prepared, line, settings, 0);
  const otos = cvvcLineOto(`${line.name}.wav`, line, r.phonemes, 44100);
  const ip = otos.find(o => o.oto.alias === 'i p')!;
  const b = Math.round(((ip.oto.offsetMs + ip.oto.preutterMs) / 1000) * 44100);
  const steady = r.samples.subarray(b - Math.round(0.14 * 44100), b - Math.round(0.08 * 44100));
  const tail = r.samples.subarray(b - Math.round(0.03 * 44100), b);
  check(band(tail, 2000) < band(steady, 2000) - 1, `"i p": 2-3 kHz band ${band(steady, 2000).toFixed(1)} → ${band(tail, 2000).toFixed(1)} dB in the last 30 ms (F2 heads to the lips)`);

  // "a い": after the crossfade the formants glide from a to i, so 2-3 kHz energy rises.
  const lineA = cvvcReclist().find(l => l.name.startsWith('cvvc_a_') && l.morae.some(m => m.alias === 'い'))!;
  const ra = renderCvvcLine(prepared, lineA, settings, 0);
  const ai = cvvcLineOto(`${lineA.name}.wav`, lineA, ra.phonemes, 44100).find(o => o.oto.alias === 'a い')!;
  const at = Math.round(((ai.oto.offsetMs + ai.oto.preutterMs) / 1000) * 44100);
  const before = ra.samples.subarray(at - Math.round(0.12 * 44100), at - Math.round(0.06 * 44100));
  const after = ra.samples.subarray(at + Math.round(0.12 * 44100), at + Math.round(0.18 * 44100));
  check(band(after, 2000) > band(before, 2000) + 3, `"a い": 2-3 kHz band ${band(before, 2000).toFixed(1)} → ${band(after, 2000).toFixed(1)} dB across the join`);
  // No click: the join is no louder than the vowels around it.
  const rmsDb = (x: Float32Array) => 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length);
  const join = ra.samples.subarray(at - Math.round(0.04 * 44100), at);
  check(rmsDb(join) < Math.max(rmsDb(before), rmsDb(after)) + 1.5, `"a い" crossfade has no bump (${rmsDb(join).toFixed(1)} dB vs ${rmsDb(before).toFixed(1)} / ${rmsDb(after).toFixed(1)})`);
}

console.log('bank');
const t0 = Date.now();
const bank = buildCvvcVoicebank(prepared, settings);
const buildMs = Date.now() - t0;
{
  check(buildMs < 30000, `built in ${buildMs} ms`);
  const aliases = bank.oto.map(o => o.alias);
  check(new Set(aliases).size === aliases.length, `oto aliases are unique (${aliases.length})`);
  check(aliases.length === JAPANESE_TANDOKU.length * 2 + cvvcRequiredAliases().length, `${JAPANESE_TANDOKU.length} CV + ${JAPANESE_TANDOKU.length} "- CV" + ${cvvcRequiredAliases().length} VC/VV/ending = ${aliases.length}`);
  check(cvvcRequiredAliases().every(a => aliases.includes(a)), 'every VC / VV / ending alias is in oto.ini');
  const wavs = bank.files.filter(f => f.path.endsWith('.wav'));
  check(wavs.length === JAPANESE_TANDOKU.length + 30, `${wavs.length} wav files (${JAPANESE_TANDOKU.length} CV + 30 lines)`);
  check(bank.files.filter(f => f.path.endsWith('.frq')).length === wavs.length, 'an frq per wav');
  const yaml = new TextDecoder().decode(bank.files.find(f => f.path === 'character.yaml')!.bytes);
  check(yaml.includes('JapaneseCVVCPhonemizer') && yaml.includes('shift_jis'), 'character.yaml picks the CVVC phonemizer and Shift_JIS');
  const otoText = bank.oto.map(o => `${o.filename}=${o.alias}`).join('\n');
  check(encodeShiftJis(otoText).length > 0 && !/\?/.test(new TextDecoder('shift_jis').decode(bank.files.find(f => f.path === 'oto.ini')!.bytes)), 'oto.ini round-trips through Shift_JIS');
  const fileMs = new Map(bank.lines.map(l => [`${l.line.name}.wav`, (l.samples.length / 44100) * 1000]));
  const bad = bank.lines.flatMap(l => l.otos).filter(o => otoProblems(o.oto, fileMs.get(o.oto.filename)!).length > 0);
  check(bad.length === 0, `every VC / VV / ending oto entry is valid (${bad.map(o => o.oto.alias).slice(0, 5).join(', ') || 'none bad'})`);
  // VC preutterance sits on the vowel→consonant boundary; VC ends before the next vowel.
  const ak = bank.lines.flatMap(l => l.otos).find(o => o.oto.alias === 'a k')!;
  check(ak.oto.preutterMs > 50 && ak.oto.preutterMs <= 160 && ak.oto.overlapMs < ak.oto.preutterMs, `"a k" preutterance ${ak.oto.preutterMs} ms, overlap ${ak.oto.overlapMs} ms`);
  const vvMin = Math.min(...bank.lines.flatMap(l => l.otos).filter(o => o.kind === 'vv').map(o => -o.oto.cutoffMs - o.oto.consonantMs));
  check(vvMin > 150, `VV aliases keep at least ${vvMin.toFixed(0)} ms of stretchable vowel after the fixed part`);
  const errors = bank.check.issues.filter(i => i.severity === 'error');
  check(errors.length === 0, `음원 점검: no errors (${errors.slice(0, 3).map(i => `${i.alias}: ${i.message}`).join('; ') || 'clean'})`);
  const seams = bank.check.issues.filter(i => i.code === 'seam');
  check(seams.length === 0, `음원 점검: no seam warnings (${seams.slice(0, 3).map(i => `${i.alias}: ${i.message}`).join('; ') || 'none'})`);
}

console.log('naturalness sweep');
for (const level of [0, 1, 2, 3, 4]) {
  const s = { ...settings, level };
  const b = buildCvvcVoicebank(prepareTandoku(cupSource(), undefined, s), s);
  const seams = b.check.issues.filter(i => i.code === 'seam');
  check(b.check.errors === 0 && seams.length <= 2, `strength ${level}: ${b.check.errors} errors, ${seams.length} seam warnings${seams.length ? ` (${seams.map(i => i.alias).join(', ')})` : ''}`);
}

console.log('seam check');
{
  const line = bank.lines[0];
  const o = line.otos.find(x => x.kind === 'vc')!;
  const ref = bank.cv.find(r => r.entry.alias === 'あ')!;
  const voiced = ref.phonemes.find(p => p.kind === 'vowel')!;
  const reference = ref.samples.subarray(voiced.start + 4410, voiced.start + 15435);
  const part = line.samples.slice(o.vowelFrom, o.vowelTo);
  check(checkSeams([{ alias: o.oto.alias, part, reference, sampleRate: 44100 }]).length === 0, `"${o.oto.alias}" joins its CV vowel cleanly`);
  const quiet = part.map(v => v * 0.4);
  check(checkSeams([{ alias: o.oto.alias, part: quiet, reference, sampleRate: 44100 }]).some(i => i.code === 'seam'), 'a VC vowel 8 dB quieter than the CVs is flagged');
  const otherVowel = bank.cv.find(r => r.entry.alias === 'い')!;
  const iv = otherVowel.phonemes.find(p => p.kind === 'vowel')!;
  check(checkSeams([{ alias: o.oto.alias, part: otherVowel.samples.slice(iv.start + 4410, iv.start + 15435), reference, sampleRate: 44100 }]).some(i => i.code === 'seam'), 'a VC whose vowel is a different vowel is flagged');
}

console.log('standalone bank unchanged');
{
  const tandoku = buildTandokuVoicebank(prepared, settings);
  const yaml = new TextDecoder().decode(tandoku.files.find(f => f.path === 'character.yaml')!.bytes);
  check(yaml.includes('JapanesePresampPhonemizer'), 'standalone bank keeps the presamp phonemizer');
  const a = tandoku.entries.find(e => e.entry.alias === 'か')!.samples;
  const b = bank.cv.find(e => e.entry.alias === 'か')!.samples;
  const ratio = bank.gain / tandoku.gain;
  let maxDiff = 0;
  for (let i = 0; i < a.length; i++) maxDiff = Math.max(maxDiff, Math.abs(a[i] * ratio - b[i]));
  check(a.length === b.length && maxDiff < 1e-4, `CVVC's CV files are the standalone renders (gain aside; max diff ${maxDiff.toExponential(1)})`);
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall M4 checks passed');
