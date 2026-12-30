/**
 * M5 engine: Japanese VCV (連続音) from the same renderer and line format as CVVC.
 * Checks the list covers every "- X" / "V X" / "V R" alias, the oto template puts the
 * consonant before the preutterance, lines stay at one pitch, the line-by-line build reports
 * progress, can be cancelled and re-rolls one line alone, and the bank checks clean.
 * (The M5 gate itself is exporting the whole list and singing it through a VCV phonemizer.)
 */
import {
  DEFAULT_TANDOKU_SETTINGS,
  JAPANESE_TANDOKU,
  MEASURE_BANDS,
  bankVowelReferences,
  buildVcvVoicebank,
  checkSeams,
  detectFundamentalPitch,
  moraSpans,
  otoProblems,
  prepareTandoku,
  spectrumFeatures,
  vcvReclist,
  vcvRequiredAliases,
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
/** The M2 test's struck cup. */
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

async function main(): Promise<void> {
  const settings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'test-vcv', level: 3 };
  const prepared = prepareTandoku(cupSource(), undefined, settings);

  console.log('recording list');
  const lines = vcvReclist();
  const required = vcvRequiredAliases();
  {
    check(required.length === JAPANESE_TANDOKU.length + 6 * JAPANESE_TANDOKU.length + 6, `${required.length} aliases required (${JAPANESE_TANDOKU.length} starts + 6 x ${JAPANESE_TANDOKU.length} VCV + 6 endings)`);
    check(lines.every(l => l.morae.length >= 1 && l.morae.length <= 8), `${lines.length} lines of at most 8 morae (${lines.reduce((a, l) => a + l.morae.length, 0)} morae in all)`);
    check(new Set(lines.map(l => l.name)).size === lines.length && lines.every(l => /^vcv_\d{3}$/.test(l.name)), 'line names are unique ASCII');
    const designed = new Set<string>();
    for (const l of lines) {
      designed.add(`- ${l.morae[0].alias}`);
      for (let k = 1; k < l.morae.length; k++) designed.add(`${l.morae[k - 1].vowel ?? 'n'} ${l.morae[k].alias}`);
      designed.add(`${l.morae[l.morae.length - 1].vowel ?? 'n'} R`);
    }
    const missing = required.filter(a => !designed.has(a));
    check(missing.length === 0, `every alias occurs in some line (${missing.slice(0, 5).join(', ') || 'none missing'})`);
  }

  console.log('build');
  let progressCalls = 0;
  let lastProgress = [0, 0];
  const t0 = Date.now();
  const bank = await buildVcvVoicebank(prepared, settings, { onProgress: (done, total) => { progressCalls++; lastProgress = [done, total]; } });
  const buildMs = Date.now() - t0;
  if (!bank) throw new Error('build returned null');
  {
    check(buildMs < 60000, `built in ${buildMs} ms`);
    check(progressCalls === lines.length && lastProgress[0] === lines.length && lastProgress[1] === lines.length, `progress reported per line (${progressCalls} calls, last ${lastProgress.join('/')})`);
    const aliases = bank.oto.map(o => o.alias);
    check(new Set(aliases).size === aliases.length && aliases.length === required.length, `oto.ini has ${aliases.length} unique aliases`);
    check(required.every(a => aliases.includes(a)), 'every required alias is in oto.ini');
    const fileMs = new Map(bank.lines.map(l => [`${l.line.name}.wav`, (l.samples.length / 44100) * 1000]));
    const bad = bank.oto.filter(o => otoProblems(o, fileMs.get(o.filename)!).length > 0);
    check(bad.length === 0, `every oto entry is valid (${bad.slice(0, 5).map(o => o.alias).join(', ') || 'none bad'})`);
    check(bank.files.filter(f => f.path.endsWith('.wav')).length === lines.length && bank.files.filter(f => f.path.endsWith('.frq')).length === lines.length, `${lines.length} wav + frq`);
    const yaml = new TextDecoder().decode(bank.files.find(f => f.path === 'character.yaml')!.bytes);
    check(yaml.includes('JapaneseVCVPhonemizer') && yaml.includes('shift_jis'), 'character.yaml picks the VCV phonemizer and Shift_JIS');
    const reclist = new TextDecoder('shift_jis').decode(bank.files.find(f => f.path === 'reclist.txt')!.bytes);
    check(reclist.split('\r\n').filter(Boolean).length === lines.length && reclist.includes('vcv_001\t_'), 'reclist.txt lists every line');
    check(bank.check.errors === 0, `음원 점검: no errors (${bank.check.issues.filter(i => i.severity === 'error').slice(0, 3).map(i => `${i.alias}: ${i.message}`).join('; ') || 'clean'})`);
    const seams = bank.check.issues.filter(i => i.code === 'seam');
    check(seams.length === 0, `음원 점검: no seam warnings (${seams.slice(0, 3).map(i => i.alias).join(', ') || 'none'})`);
  }

  console.log('oto template');
  {
    // "a さ": the frication sits before the preutterance, the vowel after it.
    const o = bank.oto.find(x => x.alias === 'a さ')!;
    const line = bank.lines.find(l => `${l.line.name}.wav` === o.filename)!;
    const at = Math.round(((o.offsetMs + o.preutterMs) / 1000) * 44100);
    const band = (x: Float32Array) => spectrumFeatures(x, 44100).bandsDb[MEASURE_BANDS.findIndex(b => b[0] === 5000)];
    const before = line.samples.subarray(at - Math.round(0.06 * 44100), at - Math.round(0.01 * 44100));
    const after = line.samples.subarray(at + Math.round(0.06 * 44100), at + Math.round(0.11 * 44100));
    check(band(before) > band(after) + 6, `"a さ": 5-6.5 kHz ${band(before).toFixed(1)} dB before the preutterance vs ${band(after).toFixed(1)} dB in the vowel`);
    check(o.overlapMs < o.preutterMs && o.preutterMs > 150 && o.preutterMs < 400, `"a さ" preutterance ${o.preutterMs} ms, overlap ${o.overlapMs} ms`);
    const minStretch = Math.min(...bank.oto.filter(x => !x.alias.endsWith(' R')).map(x => -x.cutoffMs - x.consonantMs));
    check(minStretch > 150, `every note keeps at least ${minStretch.toFixed(0)} ms of vowel to stretch`);
  }

  console.log('one pitch per line');
  {
    const dry = { ...settings, level: 0 };
    const b0 = await buildVcvVoicebank(prepareTandoku(cupSource(), undefined, dry), dry, { reclist: lines.slice(0, 3) });
    const f0s: number[] = [];
    for (const l of b0!.lines) {
      for (const span of moraSpans(l.line, l.phonemes)) {
        if (!l.line.morae.find(m => m === span.entry)?.vowel) continue;
        const mid = Math.round((span.voicedStart + span.voicedEnd) / 2);
        const f = detectFundamentalPitch(l.samples.subarray(mid - 2205, mid + 2205), 44100);
        if (f) f0s.push(f);
      }
    }
    const spread = (Math.max(...f0s) / Math.min(...f0s) - 1) * 100;
    check(f0s.length >= 10 && spread < 3, `vowels in 3 lines sit at one pitch (${f0s.length} measured, ${Math.min(...f0s).toFixed(1)}-${Math.max(...f0s).toFixed(1)} Hz, spread ${spread.toFixed(1)}%)`);
  }

  console.log('cancel and per-line re-roll');
  {
    const signal = { cancelled: false };
    const cancelled = await buildVcvVoicebank(prepared, settings, { reclist: lines.slice(0, 6), signal, onProgress: done => { if (done === 2) signal.cancelled = true; } });
    check(cancelled === null, 'a cancelled build returns nothing');
    const few = lines.slice(0, 3);
    const a = await buildVcvVoicebank(prepared, settings, { reclist: few });
    const rerolled = { ...settings, lineSeeds: { [few[1].name]: 424242 } };
    const b = await buildVcvVoicebank(prepared, rerolled, { reclist: few });
    const same = (x: Float32Array, y: Float32Array) => x.length === y.length && x.every((v, i) => Math.abs(v / a!.gain - y[i] / b!.gain) < 1e-6);
    check(same(a!.lines[0].samples, b!.lines[0].samples) && same(a!.lines[2].samples, b!.lines[2].samples), 'other lines are unchanged by re-rolling one line');
    check(!same(a!.lines[1].samples, b!.lines[1].samples), 'the re-rolled line changes');
  }

  console.log('seam check');
  {
    const refs = bankVowelReferences(prepared, settings, bank.gain);
    const line = bank.lines.find(l => l.otos.some(o => o.kind === 'vcv' && o.vowel === 'a'))!;
    const o = line.otos.find(x => x.kind === 'vcv' && x.vowel === 'a')!;
    const part = line.samples.slice(o.vowelFrom, o.vowelTo);
    check(checkSeams([{ alias: o.oto.alias, part, reference: refs.a, sampleRate: 44100 }]).length === 0, `"${o.oto.alias}" leads in with the bank's own a`);
    check(checkSeams([{ alias: o.oto.alias, part, reference: refs.i, sampleRate: 44100 }]).some(i => i.code === 'seam'), 'the same part against the bank\'s i is flagged');
    check(checkSeams([{ alias: o.oto.alias, part: part.map(v => v * 0.5), reference: refs.a, sampleRate: 44100 }]).some(i => i.code === 'seam'), 'a leading vowel 6 dB quieter is flagged');
  }

  console.log('naturalness sweep');
  for (const level of [0, 5]) {
    const s = { ...settings, level };
    const b = await buildVcvVoicebank(prepareTandoku(cupSource(), undefined, s), s);
    const seams = b!.check.issues.filter(i => i.code === 'seam').length;
    check(b!.check.errors === 0 && seams === 0, `strength ${level}: ${b!.check.errors} errors, ${seams} seam warnings`);
  }
  check(JAPANESE_TANDOKU.length === 145, 'mora table includes yōon and extended morae');

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall M5 checks passed');
}

void main();
