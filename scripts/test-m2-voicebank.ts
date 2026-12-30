/**
 * M2 engine: easy-mode pipeline from a found sound to a standalone-CV voicebank.
 * Gate parts checked here: files UTAU/OpenUtau can load as they are, and 음원 점검 errors = 0.
 */
import {
  DEFAULT_TANDOKU_SETTINGS,
  JAPANESE_TANDOKU,
  alignBakedPhonemes,
  analyzeSource,
  findBakeShift,
  buildTandokuVoicebank,
  checkVoicebank,
  detectFundamentalPitch,
  encodeShiftJis,
  prepareTandoku,
  renderTandokuEntry,
  consonantLengthFactor,
  consonantLoudnessMatchDb,
  findConsonantPreset,
  withBankConsonant,
  withoutBankConsonant,
  spectrumDistance,
  spectrumFeatures,
  type MonoSource,
  type TandokuSettings,
  JAPANESE_VOWEL_FORMANTS,
  JAPANESE_VOWEL_SHAPES,
  TRACT_VOWEL_PRESETS,
  defaultCellTract,
  isDefaultCellTract,
  tractVowelFormants,
  fromCellTract,
  toCellTract,
  sameCellTract,
  renderLiveTractVowel,
  buildCvvcVoicebank,
  cvvcReclist,
  renderCvvcLine,
  KOREAN_TANDOKU,
  KOREAN_TRACT_SET,
  KOREAN_VOWEL_FORMANTS,
  KOREAN_VOWEL_SHAPES,
  buildTandokuVoicebankAsync,
  buildCvvcVoicebankAsync,
  type CellTract,
  renderCvSynth,
  placeOfConsonant,
  prepareConsonantClip,
  prepareVowelRecording,
  customVowelFormants,
  nearestJapaneseVowel,
  sanitizeCustomVowel,
  koreanVowelFields,
  newSegment,
  powerSpectrum,
  sourceFormantRichness,
  computeVoicebankAutoFix,
  type CvSynthSettings,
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

/** A struck metal cup: 200 ms of silence, a click, then a 1 s inharmonic ring at 220 Hz that decays slowly. */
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

/** A dry click with no sustain. */
function clickSource(): MonoSource {
  const x = new Float32Array(Math.round(SR * 0.3));
  for (let i = 0; i < SR * 0.01; i++) x[i + 2000] = Math.sin(i * 0.9) * Math.exp(-i / 60);
  return { samples: x, sampleRate: SR };
}

const settings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'test-cup' };
const cup = cupSource();

console.log('source analysis');
{
  const a = analyzeSource(cup.samples, SR);
  check(Math.abs(a.start / SR - 0.2) < 0.02, `leading silence trimmed (audio starts at ${(a.start / SR).toFixed(3)} s)`);
  check(a.sustained && a.stableEnd - a.stableStart > SR * 0.3, `steady stretch found (${((a.stableEnd - a.stableStart) / SR).toFixed(2)} s)`);
  check(a.f0 !== null && Math.abs(a.f0 - 220) < 8, `pitch of the ring (${a.f0?.toFixed(1)} Hz)`);
  check(a.attackEnd >= a.start && a.stableStart >= a.attackEnd + 0.03 * SR - 1, `the steady stretch starts after the attack (attack ${(a.attackEnd / SR).toFixed(3)} s, steady from ${(a.stableStart / SR).toFixed(3)} s)`);
}

const prepared = prepareTandoku(cup, undefined, settings);
const t0 = Date.now();
const bank = buildTandokuVoicebank(prepared, settings);
const buildMs = Date.now() - t0;

console.log('voicebank files');
{
  const n = JAPANESE_TANDOKU.length;
  check(n === 145, `145 standalone entries including yōon and extended morae (${n})`);
  const requiredExtended = ['しょ', 'しぇ', 'じぇ', 'ちぇ', 'いぇ', 'でぃ', 'てぃ', 'とぅ', 'どぅ', 'ふぁ', 'ふぃ', 'ふゅ', 'ふぇ', 'ふぉ', 'うぃ', 'うぇ', 'うぉ', 'つぁ', 'すぃ', 'ずぃ', 'ヴぁ', 'ヴぃ', 'ヴ', 'ヴぇ', 'ヴぉ'];
  check(requiredExtended.every(a => JAPANESE_TANDOKU.some(e => e.alias === a)), 'all common yōon and extended special morae are present');
  const sjisDecoder = new TextDecoder('shift_jis');
  check(
    JAPANESE_TANDOKU.every(e => sjisDecoder.decode(encodeShiftJis(e.alias)) === e.alias),
    'every Japanese alias round-trips cleanly through Shift_JIS (incl. ヴ)',
  );
  check(bank.files.length === n * 2 + 4, `wav + frq per entry plus oto.ini, character.txt, character.yaml, readme (${bank.files.length} files, built in ${buildMs} ms)`);
  const wavs = bank.files.filter(f => f.path.endsWith('.wav'));
  const headersOk = wavs.every(f => {
    const v = new DataView(f.bytes.buffer, f.bytes.byteOffset, f.bytes.byteLength);
    return String.fromCharCode(...f.bytes.subarray(0, 4)) === 'RIFF' && v.getUint16(22, true) === 1 && v.getUint32(24, true) === 44100 && v.getUint16(34, true) === 16;
  });
  check(headersOk, 'every wav is 44.1 kHz mono 16-bit');
  check(new Set(bank.files.map(f => f.path)).size === bank.files.length, 'file names are unique');
  check(wavs.every(f => /^[a-z]+\.wav$/.test(f.path)), 'wav names are plain romaji (safe on every OS and in ZIPs)');

  const oto = bank.files.find(f => f.path === 'oto.ini')!.bytes;
  const lines = Array.from(oto).reduce((c, b) => c + (b === 0x0a ? 1 : 0), 0);
  check(lines === n, `oto.ini has one line per entry (${lines})`);
  const firstLine = Array.from(oto.subarray(0, 8));
  check(firstLine.join(',') === [0x61, 0x2e, 0x77, 0x61, 0x76, 0x3d, 0x82, 0xa0].join(','), 'oto.ini is Shift_JIS ("a.wav=" then あ = 82 A0)');
  check(Array.from(encodeShiftJis('かん')).join(',') === '130,169,130,241', 'Shift_JIS encoder: か = 82 A9, ん = 82 F1');
  const yaml = new TextDecoder().decode(bank.files.find(f => f.path === 'character.yaml')!.bytes);
  check(yaml.includes('text_file_encoding: shift_jis'), 'character.yaml tells OpenUtau to read the text files as Shift_JIS');
}

console.log('음원 점검');
{
  for (const issue of bank.check.issues) console.log(`    ${issue.severity} ${issue.code} ${issue.alias ?? ''} ${issue.message}`);
  check(bank.check.errors === 0, `no errors (${bank.check.errors} errors, ${bank.check.warnings} warnings)`);
  const click = prepareTandoku(clickSource(), undefined, settings);
  const clickBank = buildTandokuVoicebank(click, settings, JAPANESE_TANDOKU.slice(0, 6));
  check(clickBank.check.issues.some(i => i.code === 'source-not-sustained'), 'a click with no sustain is flagged');
  const ka = bank.entries.find(e => e.entry.alias === 'か')!;
  const clipped = ka.samples.slice();
  clipped[clipped.length >> 1] = 1;
  const forced = checkVoicebank([{ alias: 'か', samples: clipped, sampleRate: 44100, phonemes: ka.phonemes, family: 'voiceless-stop', oto: ka.oto }], bank.analysis);
  check(forced.issues.some(i => i.code === 'clipped' && i.severity === 'error'), 'a full-scale sample is an error');
  const badOto = checkVoicebank([{ alias: 'か', samples: ka.samples, sampleRate: 44100, phonemes: ka.phonemes, family: 'voiceless-stop', oto: { ...ka.oto, overlapMs: ka.oto.preutterMs + 5 } }], bank.analysis);
  check(badOto.issues.some(i => i.code === 'oto-invalid'), 'overlap after the preutterance is an error');
}

console.log('timing and oto');
{
  const ka = bank.entries.find(e => e.entry.alias === 'か')!;
  const cons = ka.phonemes.find(p => p.kind === 'consonant')!;
  const vowel = ka.phonemes.find(p => p.kind === 'vowel')!;
  check(Math.abs(cons.start / 44100 - 0.15) < 0.001, `consonant starts after the 150 ms lead-in (${(cons.start / 44.1).toFixed(1)} ms)`);
  check(vowel.start === cons.end, 'vowel boundary follows the consonant');
  check(Math.abs(ka.oto.offsetMs - 140) < 0.2 && Math.abs(ka.oto.preutterMs - (vowel.start / 44.1 - 140)) < 0.2, `か oto: offset ${ka.oto.offsetMs} ms, preutterance ${ka.oto.preutterMs} ms at the vowel onset`);
  const a = bank.entries.find(e => e.entry.alias === 'あ')!;
  check(a.oto.preutterMs <= 10.1 && a.oto.overlapMs <= a.oto.preutterMs, `あ oto: preutterance ${a.oto.preutterMs} ms, overlap ${a.oto.overlapMs} ms`);
  const nn = bank.entries.find(e => e.entry.alias === 'ん')!;
  check(nn.phonemes.some(p => p.kind === 'moraic-nasal'), 'ん renders as a sustained nasal');
  const shi = bank.entries.find(e => e.entry.alias === 'し')!;
  check(shi.phonemes.find(p => p.kind === 'consonant')?.label === 'sh', 'し uses the sh allophone');
}

console.log('level slider and pitch');
{
  const renderVowelOf = (alias: string, level: number) => {
    const r = renderTandokuEntry(prepared, JAPANESE_TANDOKU.find(e => e.alias === alias)!, { ...settings, level });
    const v = r.phonemes.find(p => p.kind === 'vowel')!;
    return r.samples.subarray(v.start + 4410, v.end - 4410);
  };
  const render = (level: number) => renderVowelOf('い', level);
  /** Power in [lo, hi): absolute, since every vowel is normalized to the same RMS. */
  const bandPower = (x: Float32Array, lo: number, hi: number) => {
    let p = 0;
    for (let hz = lo; hz < hi; hz += 25) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < x.length; i++) {
        re += x[i] * Math.cos((2 * Math.PI * hz * i) / 44100);
        im -= x[i] * Math.sin((2 * Math.PI * hz * i) / 44100);
      }
      p += re * re + im * im;
    }
    return p;
  };
  const band = (x: Float32Array, lo: number, hi: number) => {
    let inBand = 0;
    let total = 0;
    for (let hz = 100; hz < 8000; hz += 25) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < x.length; i++) {
        re += x[i] * Math.cos((2 * Math.PI * hz * i) / 44100);
        im -= x[i] * Math.sin((2 * Math.PI * hz * i) / 44100);
      }
      const p = re * re + im * im;
      total += p;
      if (hz >= lo && hz < hi) inBand += p;
    }
    return inBand / total;
  };
  const rmsDb = (x: Float32Array) => 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length);
  const l0 = render(0);
  const l5 = render(5);
  // Vowel identity comes from the formants: at level 0 い and う are the same source; at level 5 い
  // carries its F2 (~2.3 kHz) and う does not (う's F3 at 2.5 kHz stays outside the band).
    const power = (alias: string, level: number) => bandPower(renderVowelOf(alias, level).subarray(0, 8192), 2200, 2400);
  const i0 = power('い', 0), u0 = power('う', 0), i5 = power('い', 5), u5 = power('う', 5);
  check(Math.abs(10 * Math.log10(i0 / u0)) < 6, `level 0: い and う are the same source in the F2 band (${(10 * Math.log10(i0 / u0)).toFixed(1)} dB apart)`);
  check(10 * Math.log10(i5 / u5) > 10, `level 5: い has ${(10 * Math.log10(i5 / u5)).toFixed(1)} dB more energy than う around its F2 (2.2-2.4 kHz)`);
  check(i5 > i0 * 10, `level 5 brings out い's F2 even from a sparse source (+${(10 * Math.log10(i5 / i0)).toFixed(1)} dB in 2.2-2.4 kHz)`);
  check(Math.abs(rmsDb(l0) - rmsDb(l5)) < 1, `the slider changes timbre, not loudness (${rmsDb(l0).toFixed(1)} vs ${rmsDb(l5).toFixed(1)} dBFS)`);
  const f0 = detectFundamentalPitch(l0, 44100);
  check(f0 !== null && Math.abs(f0 / settings.targetHz - 1) < 0.03, `level 0 keeps the source but pitches it to the target (${f0?.toFixed(1)} Hz for ${settings.targetHz} Hz)`);
}

console.log('recipe: determinism and overrides');
{
  const again = buildTandokuVoicebank(prepareTandoku(cup, undefined, settings), settings);
  const same = again.files.every((f, i) => f.path === bank.files[i].path && f.bytes.length === bank.files[i].bytes.length && f.bytes.every((b, k) => b === bank.files[i].bytes[k]));
  check(same, 'the same recipe gives byte-identical files');
  const ka = JAPANESE_TANDOKU.find(e => e.alias === 'か')!;
  const sa = JAPANESE_TANDOKU.find(e => e.alias === 'さ')!;
  const reroll: TandokuSettings = { ...settings, overrides: { か: { seed: 999 } } };
  const kaA = renderTandokuEntry(prepared, ka, settings).samples;
  const kaB = renderTandokuEntry(prepared, ka, reroll).samples;
  const saA = renderTandokuEntry(prepared, sa, settings).samples;
  const saB = renderTandokuEntry(prepared, sa, reroll).samples;
  check(kaA.some((v, i) => v !== kaB[i]) && saA.every((v, i) => v === saB[i]), 're-rolling one cell changes only that cell');
  const longer = renderTandokuEntry(prepared, ka, { ...settings, overrides: { か: { vowelMs: 800 } } });
  check(longer.samples.length > kaA.length + 44100 * 0.25, 'a per-cell vowel length override applies');
  const consOf = (r: ReturnType<typeof renderTandokuEntry>) => { const c = r.phonemes.find(p => p.kind === 'consonant')!; return r.samples.subarray(c.start, c.end); };
  const dbOf = (x: Float32Array) => 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length);
  const sa0 = renderTandokuEntry(prepared, sa, settings);
  const saLong = renderTandokuEntry(prepared, sa, { ...settings, overrides: { さ: { consonantScale: 1.5 } } });
  check(Math.abs(consOf(saLong).length / consOf(sa0).length - 1.5) < 0.02, `easy edit: consonant length x1.5 (${consOf(sa0).length} -> ${consOf(saLong).length} samples)`);
  const saLoud = renderTandokuEntry(prepared, sa, { ...settings, overrides: { さ: { consonantGainDb: 6 } } });
  check(Math.abs(dbOf(consOf(saLoud)) - dbOf(consOf(sa0)) - 6) < 0.5, `easy edit: consonant +6 dB (${(dbOf(consOf(saLoud)) - dbOf(consOf(sa0))).toFixed(2)} dB)`);
  const ki = JAPANESE_TANDOKU.find(e => e.alias === 'き')!;
  const kiBright = renderTandokuEntry(prepared, ki, { ...settings, overrides: { き: { level: 5 } } }).samples;
  const kiPlain = renderTandokuEntry(prepared, ki, settings).samples;
  const keBright = renderTandokuEntry(prepared, JAPANESE_TANDOKU.find(e => e.alias === 'け')!, { ...settings, overrides: { き: { level: 5 } } }).samples;
  const kePlain = renderTandokuEntry(prepared, JAPANESE_TANDOKU.find(e => e.alias === 'け')!, settings).samples;
  check(kiBright.some((v, i) => v !== kiPlain[i]) && keBright.every((v, i) => v === kePlain[i]), 'easy edit: a per-cell voicing level changes only that cell');
  const slow = renderTandokuEntry(prepared, sa, { ...settings, overrides: { さ: { transitionScale: 2 } } }).samples;
  check(slow.some((v, i) => v !== sa0.samples[i]) && slow.length === sa0.samples.length, 'easy edit: transition speed changes the vowel onset, not the timing');
}

console.log('baking');
{
  const ka = JAPANESE_TANDOKU.find(e => e.alias === 'か')!;
  const original = renderTandokuEntry(prepared, ka, settings);
  // A hand edit: 100 ms of the lead-in trimmed, a fade-out, and 6 dB quieter.
  const cut = Math.round(0.1 * 44100);
  const edited = original.samples.slice(cut).map((v, i, arr) => v * 0.5 * Math.min(1, (arr.length - i) / 4410));
  const shift = findBakeShift(original.samples, edited, 44100);
  check(Math.abs(shift + cut) <= 221, `the trim is found (${(shift / 44.1).toFixed(1)} ms, expected -100 ms)`);
  const phonemes = alignBakedPhonemes(original.samples, edited, original.phonemes, 44100);
  const vowel0 = original.phonemes.find(p => p.kind === 'vowel')!;
  const vowel1 = phonemes.find(p => p.kind === 'vowel')!;
  check(Math.abs(vowel1.start - (vowel0.start - cut)) <= 221 && phonemes.every(p => p.end <= edited.length), 'boundaries follow the edit and stay inside the audio');

  const bakedMap = { か: { samples: edited, phonemes } };
  const bakedSettings: TandokuSettings = { ...settings, level: 0, seed: 77 };
  const bankBaked = buildTandokuVoicebank(prepared, bakedSettings, JAPANESE_TANDOKU, bakedMap);
  const kaOut = bankBaked.entries.find(e => e.entry.alias === 'か')!;
  check(kaOut.samples.length === edited.length && kaOut.samples.every((v, i) => Math.abs(v - edited[i] * bankBaked.gain) < 1e-6),
    'a baked cell is used as is (only the bank gain applied), even when the level and seed change');
  check(kaOut.oto.offsetMs < bank.entries.find(e => e.entry.alias === 'か')!.oto.offsetMs - 90, `its oto moves with the trim (offset ${kaOut.oto.offsetMs} ms)`);
  check(bankBaked.check.errors === 0, `a baked bank still checks clean (${bankBaked.check.errors} errors)`);
  check(bankBaked.entries.find(e => e.entry.alias === 'き')!.samples.some((v, i) => v !== bank.entries.find(e => e.entry.alias === 'き')!.samples[i]), 'other cells still re-render');
}

console.log('both ends of the naturalness strength');
{
  // Strength 0 keeps the material's vowel but must still tell consonants apart: the synthetic
  // burst and the CV formant transition stay. Measured over consonant + first 60 ms of vowel.
  const aliases = ['か', 'た', 'ぱ', 'さ', 'は', 'な', 'ま', 'ら', 'が', 'だ', 'ば', 'ざ'];
  const onsetDistances = (level: number) => {
    const s = { ...settings, level };
    const p = prepareTandoku(cup, undefined, s);
    const feats = aliases.map(a => {
      const r = renderTandokuEntry(p, JAPANESE_TANDOKU.find(e => e.alias === a)!, s);
      const c = r.phonemes.find(x => x.kind === 'consonant')!;
      const v = r.phonemes.find(x => x.kind === 'vowel')!;
      return spectrumFeatures(r.samples.subarray(c.start, v.start + Math.round(0.06 * 44100)), 44100);
    });
    const d: Array<[string, number]> = [];
    for (let i = 0; i < aliases.length; i++) for (let j = i + 1; j < aliases.length; j++) d.push([aliases[i] + aliases[j], spectrumDistance(feats[i], feats[j])]);
    return d.sort((a, b) => a[1] - b[1]);
  };
  const d0 = onsetDistances(0);
  check(d0[0][1] > 4, `strength 0: the most alike consonant pair is still apart (${d0[0][0]} ${d0[0][1].toFixed(1)}; な/ま ${d0.find(x => x[0] === 'なま')![1].toFixed(1)})`);

  // Strength 5 applies the vowel formants to the material, not beside it: the cup's own
  // inharmonic partial (5.4 x F0) is still there between the harmonics.
  const dft = (x: Float32Array, hz: number) => {
    let re = 0;
    let im = 0;
    for (let i = 0; i < x.length; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (x.length - 1));
      re += x[i] * w * Math.cos((2 * Math.PI * hz * i) / 44100);
      im -= x[i] * w * Math.sin((2 * Math.PI * hz * i) / 44100);
    }
    return 10 * Math.log10(re * re + im * im + 1e-20);
  };
  const peak = (x: Float32Array, hz: number) => Math.max(...Array.from({ length: 13 }, (_, k) => dft(x, hz + k - 6)));
  const s5 = { ...settings, level: 5 };
  const r5 = renderTandokuEntry(prepareTandoku(cup, undefined, s5), JAPANESE_TANDOKU.find(e => e.alias === 'あ')!, s5);
  const v5 = r5.phonemes.find(x => x.kind === 'vowel')!;
  const steady = r5.samples.subarray(v5.start + Math.round(0.15 * 44100), v5.start + Math.round(0.45 * 44100));
  const f0 = s5.targetHz;
  const material = peak(steady, 5.4 * f0) - (peak(steady, 5 * f0) + peak(steady, 6 * f0)) / 2;
  check(material > -25, `strength 5: the material's own partial is ${material.toFixed(1)} dB against the harmonics (texture kept)`);

  // Material strength, split from the vowel strength. Unset = 5 - level, the old single slider,
  // so older recipes render the same; set, it changes what the formants shape (vowel strength 5:
  // the material alone keeps more of the cup's partial than material 0) and how much of the
  // source attack the bursts carry (vowel strength 0: か's burst).
  const vowelPartial = (material: number | undefined) => {
    const st = { ...settings, level: 5, material };
    const r = renderTandokuEntry(prepareTandoku(cup, undefined, st), JAPANESE_TANDOKU.find(e => e.alias === 'あ')!, st);
    const v = r.phonemes.find(x => x.kind === 'vowel')!;
    const sd = r.samples.subarray(v.start + Math.round(0.15 * 44100), v.start + Math.round(0.45 * 44100));
    return { db: peak(sd, 5.4 * f0) - (peak(sd, 5 * f0) + peak(sd, 6 * f0)) / 2, samples: r.samples };
  };
  const m0 = vowelPartial(0);
  const m5 = vowelPartial(5);
  check(m5.db > m0.db + 10, `vowel strength 5: material 5 keeps the cup's partial at ${m5.db.toFixed(1)} dB, material 0 at ${m0.db.toFixed(1)} dB`);
  // ...but not alone: a harmonic floor keeps the vowels apart on a sparse material.
  const vowelsApart = (material: number) => {
    const st = { ...settings, level: 5, material };
    const pv = prepareTandoku(cup, undefined, st);
    const feats = ['あ', 'い', 'う', 'え', 'お'].map(alias => {
      const r = renderTandokuEntry(pv, JAPANESE_TANDOKU.find(e => e.alias === alias)!, st);
      const v = r.phonemes.find(x => x.kind === 'vowel')!;
      return spectrumFeatures(r.samples.subarray(v.start + Math.round(0.15 * 44100), v.start + Math.round(0.45 * 44100)), 44100);
    });
    let min = Infinity;
    for (let i = 0; i < feats.length; i++) for (let j = i + 1; j < feats.length; j++) min = Math.min(min, spectrumDistance(feats[i], feats[j]));
    return min;
  };
  const apart5 = vowelsApart(5);
  const apart0 = vowelsApart(0);
  check(apart5 > 0.75 * apart0, `vowel strength 5, material 5: the five vowels stay apart (closest ${apart5.toFixed(1)}, material 0: ${apart0.toFixed(1)})`);
  {
    const st = { ...settings, level: 0, material: 5 };
    const pv = prepareTandoku(cup, undefined, st);
    const r = renderTandokuEntry(pv, JAPANESE_TANDOKU.find(e => e.alias === 'あ')!, st);
    const v = r.phonemes.find(x => x.kind === 'vowel')!;
    const sd = r.samples.subarray(v.start + Math.round(0.15 * 44100), v.start + Math.round(0.45 * 44100));
    const harm = (peak(sd, 5 * f0) + peak(sd, 6 * f0)) / 2;
    check(peak(sd, 5.4 * f0) - harm > 20, `vowel strength 0: no harmonics are added (cup partial ${(peak(sd, 5.4 * f0) - harm).toFixed(1)} dB above where they would be)`);
  }
  for (const level of [0, 3, 5]) {
    const linked = { ...settings, level };
    const explicit = { ...settings, level, material: 5 - level };
    const p = prepareTandoku(cup, undefined, linked);
    const same = ['か', 'ば', 'な'].every(alias => {
      const e = JAPANESE_TANDOKU.find(x => x.alias === alias)!;
      const a = renderTandokuEntry(p, e, linked).samples;
      const b = renderTandokuEntry(p, e, explicit).samples;
      return a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < 1e-6);
    });
    check(same, `strength ${level}: unset material renders as material ${5 - level} (older recipes unchanged)`);
  }
  {
    const burstOf = (material: number) => {
      const st = { ...settings, level: 0, material };
      const r = renderTandokuEntry(prepareTandoku(cup, undefined, st), JAPANESE_TANDOKU.find(e => e.alias === 'か')!, st);
      const c = r.phonemes.find(x => x.kind === 'consonant')!;
      return r.samples.subarray(c.start, c.end);
    };
    const a = burstOf(0);
    const b = burstOf(5);
    let diff = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) diff += Math.abs(a[i] - b[i]);
    check(diff > 1e-3, `vowel strength 0: the material strength changes か's burst (source attack mixed in or not; difference ${diff.toFixed(3)})`);
  }

  // Voiced consonants at strength 0: their excitation is material plus pulses, so a nasal,
  // flap or glide stands apart from the raw-material vowel that follows it.
  const s0 = { ...settings, level: 0 };
  const p0 = prepareTandoku(cup, undefined, s0);
  for (const alias of ['な', 'ま', 'ら', 'や', 'わ']) {
    const r = renderTandokuEntry(p0, JAPANESE_TANDOKU.find(e => e.alias === alias)!, s0);
    const c = r.phonemes.find(x => x.kind === 'consonant')!;
    const v = r.phonemes.find(x => x.kind === 'vowel')!;
    const contrast = spectrumDistance(
      spectrumFeatures(r.samples.subarray(c.start, c.end), 44100),
      spectrumFeatures(r.samples.subarray(v.start + Math.round(0.15 * 44100), v.start + Math.round(0.35 * 44100)), 44100),
    );
    check(contrast > 18, `strength 0: ${alias}'s consonant stands apart from its vowel (spectrum distance ${contrast.toFixed(1)})`);
  }
}

console.log('vowel length: loop or stretch');
{
  // A short tick: 15 ms click into a 180 ms ring whose brightness falls, so a loop of its
  // steady part repeats fast while stretching plays the whole ring once.
  const n = Math.round(SR * 0.5);
  const x = new Float32Array(n);
  const start = Math.round(SR * 0.1);
  for (let i = start; i < start + Math.round(SR * 0.2); i++) {
    const t = (i - start) / SR;
    x[i] = 0.4 * Math.exp(-t * 4) * (Math.sin(2 * Math.PI * 330 * t) + Math.exp(-t * 15) * 0.6 * Math.sin(2 * Math.PI * 990 * 1.003 * t));
    if (t < 0.015) x[i] += 0.3 * Math.sin(i * 1.7) * (1 - t / 0.015);
  }
  const tick: MonoSource = { samples: x, sampleRate: SR };
  const loopSettings: TandokuSettings = { ...settings, level: 0 };
  const stretchSettings: TandokuSettings = { ...settings, level: 0, vowelMode: 'stretch' };
  const pt = prepareTandoku(tick, undefined, loopSettings);
  const loopMs = (pt.vowelSource.loop.length / 44100) * 1000;
  const tailMs = (pt.vowelSource.tail.length / 44100) * 1000;
  check(tailMs >= loopMs, `the stretchable tail (${tailMs.toFixed(0)} ms) is at least the loop (${loopMs.toFixed(0)} ms)`);

  const a = JAPANESE_TANDOKU.find(e => e.alias === 'あ')!;
  const looped = renderTandokuEntry(pt, a, loopSettings);
  const stretched = renderTandokuEntry(pt, a, stretchSettings);
  const defaulted = renderTandokuEntry(pt, a, { ...loopSettings, vowelMode: undefined });
  check(defaulted.samples.length === looped.samples.length && defaulted.samples.every((v, i) => v === looped.samples[i]), 'no vowelMode renders exactly as loop (old recipes unchanged)');
  check(stretched.samples.length === looped.samples.length, 'stretch keeps the entry length');

  // Self-similarity at the loop period: a loop repeats itself there, a stretch does not.
  const vowelOf = (r: typeof looped) => {
    const v = r.phonemes.find(p => p.kind === 'vowel')!;
    return r.samples.subarray(v.start + pt.vowelSource.attack.length, v.end - Math.round(0.04 * 44100));
  };
  const repeatAt = (x: Float32Array, lag: number) => {
    let num = 0;
    let e1 = 0;
    let e2 = 0;
    for (let i = 0; i + lag < x.length; i++) { num += x[i] * x[i + lag]; e1 += x[i] * x[i]; e2 += x[i + lag] * x[i + lag]; }
    return num / Math.sqrt(e1 * e2 + 1e-20);
  };
  const lag = pt.vowelSource.loop.length - Math.min(Math.round(44100 * 0.03), Math.floor(pt.vowelSource.loop.length / 3));
  const rLoop = repeatAt(vowelOf(looped), lag);
  const rStretch = repeatAt(vowelOf(stretched), lag);
  check(rLoop > 0.9 && rStretch < rLoop - 0.1, `loop repeats every ${((lag / 44100) * 1000).toFixed(0)} ms (similarity ${rLoop.toFixed(2)}); stretch does not (${rStretch.toFixed(2)})`);

  // Stretching keeps the pitch.
  const sv = vowelOf(stretched);
  const f = detectFundamentalPitch(sv.subarray(Math.floor(sv.length / 2) - 2205, Math.floor(sv.length / 2) + 2205), 44100);
  check(f !== null && Math.abs(f - settings.targetHz) / settings.targetHz < 0.03, `stretched vowel stays at the target pitch (${f?.toFixed(1)} Hz)`);

  const bankStretch = buildTandokuVoicebank(pt, stretchSettings);
  check(bankStretch.check.errors === 0, `a stretch-mode bank checks clean (${bankStretch.check.errors} errors)`);
}

console.log('consonant length, level and source pitch');
{
  const lengthOf = (st: TandokuSettings, alias: string, kind: string) => {
    const p = prepareTandoku(cup, undefined, st);
    const r = renderTandokuEntry(p, JAPANESE_TANDOKU.find(e => e.alias === alias)!, st);
    const c = r.phonemes.find(x => x.kind === 'consonant')!;
    return { ms: ((c.end - c.start) / 44100) * 1000, r, c, p, kind };
  };
  const sa0 = lengthOf({ ...settings, level: 0 }, 'さ', 'frication').ms;
  const sa5 = lengthOf({ ...settings, level: 5 }, 'さ', 'frication').ms;
  const saLong = lengthOf({ ...settings, level: 5, consonantLength: 1.5 }, 'さ', 'frication').ms;
  check(Math.abs(sa5 - 120) < 1.5 && Math.abs(sa0 - 168) < 1.5, `さ's frication: ${sa5.toFixed(0)} ms at strength 5, ${sa0.toFixed(0)} ms at 0 (x1.4)`);
  check(Math.abs(saLong - 180) < 1.5, `consonant length x1.5 at strength 5: ${saLong.toFixed(0)} ms`);
  const ka0 = lengthOf({ ...settings, level: 0 }, 'か', 'aspiration').ms;
  check(Math.abs(ka0 - (40 + 10 + 35 * 1.4)) < 1.5, `か at strength 0: closure and burst keep their length, aspiration grows (${ka0.toFixed(0)} ms)`);

  // Level match: a low, tonal cup sounds quieter than a voice of the same RMS, so its consonants come down.
  const s0 = { ...settings, level: 0 };
  const p0 = prepareTandoku(cup, undefined, s0);
  const match0 = consonantLoudnessMatchDb(p0, s0, 0);
  const match5 = consonantLoudnessMatchDb(p0, { ...settings, level: 5 }, 5);
  check(match0 < -2 && match0 > -10 && Math.abs(match5) < 2, `consonants matched to the cup: ${match0.toFixed(1)} dB at strength 0, ${match5.toFixed(1)} dB at 5`);
  const fricDb = (st: TandokuSettings) => {
    const p = prepareTandoku(cup, undefined, st);
    const r = renderTandokuEntry(p, JAPANESE_TANDOKU.find(e => e.alias === 'さ')!, st);
    const c = r.phonemes.find(x => x.kind === 'consonant')!;
    const x = r.samples.subarray(c.start, c.end);
    return 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length);
  };
  const plain = fricDb(s0);
  const louder = fricDb({ ...s0, consonantGainDb: 6 });
  check(Math.abs(louder - plain - 6) < 0.3, `consonant strength +6 dB raises さ by ${(louder - plain).toFixed(2)} dB`);

  // Source pitch set by hand: an unpitched hiss gets pitched, and a known source can be re-labelled.
  const hiss = new Float32Array(Math.round(SR * 1.2));
  let seed = 11;
  let lp = 0;
  for (let i = Math.round(SR * 0.1); i < hiss.length; i++) {
    lp = lp * 0.9 + 0.1 * (((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1);
    hiss[i] = lp * 0.8;
  }
  const hissSource: MonoSource = { samples: hiss, sampleRate: SR };
  const auto = prepareTandoku(hissSource, undefined, settings);
  const autoBank = buildTandokuVoicebank(auto, settings);
  check(auto.detectedF0 === null && autoBank.check.issues.some(i => i.code === 'source-unpitched'), 'an unpitched hiss: no pitch found, and 음원 점검 says so');
  const manual = prepareTandoku(hissSource, undefined, { ...settings, sourceHz: 196 });
  const manualBank = buildTandokuVoicebank(manual, { ...settings, sourceHz: 196 });
  check(manual.detectedF0 === null && manual.analysis.f0 === 196 && !manualBank.check.issues.some(i => i.code === 'source-unpitched'), 'with the pitch set by hand (G3) the warning goes away and the detected value is still reported');
  const relabel = { ...settings, level: 0, sourceHz: 110 };
  const pr = prepareTandoku(cup, undefined, relabel);
  const ra = renderTandokuEntry(pr, JAPANESE_TANDOKU.find(e => e.alias === 'あ')!, relabel);
  const va = ra.phonemes.find(x => x.kind === 'vowel')!;
  const mid = Math.round((va.start + va.end) / 2);
  const fa = detectFundamentalPitch(ra.samples.subarray(mid - 2205, mid + 2205), 44100);
  const expected = 220 * (settings.targetHz / 110);
  check(pr.detectedF0 !== null && Math.abs(pr.detectedF0 - 220) < 8 && fa !== null && Math.abs(fa - expected) / expected < 0.04,
    `a 220 Hz cup told it is at 110 Hz is shifted as if it were (${fa?.toFixed(0)} Hz, expected ${expected.toFixed(0)})`);
}

console.log('material texture in consonants, pitch wobble, advanced hand-off');
{
  // Consonant noise takes the material's colour: a dark cup gives a darker は than a bright buzz.
  const buzz = new Float32Array(Math.round(SR * 1.4));
  let bs = 7;
  for (let i = Math.round(SR * 0.2); i < buzz.length; i++) {
    const t = (i - Math.round(SR * 0.2)) / SR;
    let v = 0;
    for (let k = 1; k < 40; k++) v += Math.sin(2 * Math.PI * 220 * k * t) / Math.sqrt(k);
    v += (((bs = (bs * 16807) % 2147483647) / 2147483647) - 0.5) * 2;
    buzz[i] = 0.05 * v;
  }
  const haCentroid = (src: MonoSource) => {
    const st = { ...settings, level: 3 };
    const p = prepareTandoku(src, undefined, st);
    const r = renderTandokuEntry(p, JAPANESE_TANDOKU.find(e => e.alias === 'は')!, st);
    const c = r.phonemes.find(x => x.kind === 'consonant')!;
    return { hz: spectrumFeatures(r.samples.subarray(c.start, c.end), 44100).centroidHz, p };
  };
  const dark = haCentroid(cup);
  const bright = haCentroid({ samples: buzz, sampleRate: SR });
  check(dark.p.materialNoise !== undefined && bright.hz > dark.hz * 1.4, `は takes the material's colour: centroid ${dark.hz.toFixed(0)} Hz on the cup, ${bright.hz.toFixed(0)} Hz on a bright buzz`);
  check(prepareTandoku(cup, cup, settings).materialNoise === undefined, 'with a consonant source, that source is used instead');

  // Voicing in stops is a timing cue, which the spectrum distance above cannot see: a bank entry
  // starts from silence, so が / だ / ば are told from か / た / ぱ by the voice bar before the
  // burst (periodic, audible), where the voiceless ones are silent. Checked on a dark and a
  // bright, noisy material, at every strength.
  const rmsDb = (x: Float32Array) => 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / Math.max(1, x.length) + 1e-20);
  const periodicity = (x: Float32Array) => {
    let best = 0;
    for (let lag = 88; lag <= 530; lag++) {
      let a = 0, b = 0, c = 0;
      for (let i = 0; i + lag < x.length; i++) { a += x[i] * x[i + lag]; b += x[i] * x[i]; c += x[i + lag] * x[i + lag]; }
      best = Math.max(best, a / Math.sqrt(b * c + 1e-20));
    }
    return best;
  };
  for (const [name, src] of [['cup', cup], ['buzz', { samples: buzz, sampleRate: SR }]] as const) {
    for (const level of [0, 3, 5]) {
      const st = { ...settings, level };
      const p = prepareTandoku(src, undefined, st);
      const onset = (alias: string) => {
        const r = renderTandokuEntry(p, JAPANESE_TANDOKU.find(e => e.alias === alias)!, st);
        const c = r.phonemes.find(x => x.kind === 'consonant')!;
        const v = r.phonemes.find(x => x.kind === 'vowel')!;
        const head = r.samples.subarray(c.start + 220, c.start + 1323); // 5-30 ms into the closure
        return { db: rmsDb(head) - rmsDb(r.samples.subarray(v.start + 6615, v.start + 15435)), per: periodicity(head) };
      };
      const voiced = ['が', 'だ', 'ば'].map(onset);
      const voiceless = ['か', 'た', 'ぱ'].map(onset);
      check(voiced.every(o => o.db > -30 && o.per > 0.5) && voiceless.every(o => o.db < -60),
        `${name}, strength ${level}: が/だ/ば start voiced (${voiced.map(o => `${o.db.toFixed(0)} dB ${o.per.toFixed(2)}`).join(', ')}), か/た/ぱ start silent`);
    }
  }

  // Pitch wobble: a 220 Hz tone with a +-50 cent, 5 Hz vibrato is evened out; a steady one is not touched.
  const vib = new Float32Array(Math.round(SR * 1.4));
  let ph = 0;
  for (let i = Math.round(SR * 0.2); i < vib.length; i++) {
    const t = (i - Math.round(SR * 0.2)) / SR;
    ph += (2 * Math.PI * 220 * Math.pow(2, (50 * Math.sin(2 * Math.PI * 5 * t)) / 1200)) / SR;
    vib[i] = 0.3 * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.3 * Math.sin(3 * ph));
  }
  const pv = prepareTandoku({ samples: vib, sampleRate: SR }, undefined, settings).vowelSource.pitchFlatten!;
  check(pv.applied && pv.spreadBefore! > 70 && pv.spreadAfter! < 20, `vibrato evened out: ${pv.spreadBefore!.toFixed(0)} -> ${pv.spreadAfter!.toFixed(0)} cents`);
  const pc = prepareTandoku(cup, undefined, settings).vowelSource.pitchFlatten!;
  check(!pc.applied, `a steady cup is left alone (${pc.spreadBefore?.toFixed(0)} cents)`);
  check(prepareTandoku({ samples: vib, sampleRate: SR }, undefined, { ...settings, flattenPitch: false }).vowelSource.pitchFlatten === undefined
    && prepareTandoku({ samples: vib, sampleRate: SR }, undefined, { ...settings, sourceHz: 220 }).vowelSource.pitchFlatten === undefined,
    'not tried when switched off or when the source pitch is set by hand');

  // Advanced hand-off: the editor gets the bank's length and level, and they come back out exactly.
  const st = { ...settings, level: 0, consonantLength: 1.3, consonantGainDb: 4 };
  const k = findConsonantPreset('k')!;
  const factor = consonantLengthFactor(st, 0);
  const shown = withBankConsonant(k, factor, -2.5);
  const back = withoutBankConsonant(shown, factor, -2.5);
  const asp = (x: typeof k) => x.segments.find(sg => sg.kind === 'aspiration')!;
  check(Math.abs(asp(shown).durationMs - 35 * factor) < 0.2 && Math.abs(asp(shown).levelDb - (asp(k).levelDb - 2.5)) < 0.05,
    `the editor shows か as the bank renders it (aspiration ${asp(shown).durationMs} ms, ${asp(shown).levelDb} dB)`);
  check(back.segments.every((sg, i) => Math.abs(sg.durationMs - k.segments[i].durationMs) < 0.2 && Math.abs(sg.levelDb - k.segments[i].levelDb) < 0.11),
    'returning it unchanged gives back the cell\'s own spec');
}

console.log('vowels edited in the tract tab (cell tract)');
{
  // The tract tab's presets are the vowels' starting shapes, calibrated to the bank's formants.
  const exact = (['a', 'i', 'u', 'e', 'o'] as const).every(v => {
    const f = tractVowelFormants(JAPANESE_VOWEL_SHAPES[v], 1, JAPANESE_VOWEL_FORMANTS[v]);
    const t = JAPANESE_VOWEL_FORMANTS[v];
    return Math.abs(f.f1 - t.f1) < 0.5 && Math.abs(f.f2 - t.f2) < 0.5 && Math.abs(f.f3 - t.f3) < 0.5;
  });
  check(exact && JAPANESE_VOWEL_SHAPES.i === TRACT_VOWEL_PRESETS.I, "each vowel at its tract-tab preset gives the bank's own F1-F3");

  const st: TandokuSettings = { ...settings, level: 5 };
  const p = prepareTandoku(cup, undefined, st);
  const ka = JAPANESE_TANDOKU.find(e => e.alias === 'か')!;
  const withTract = (tract: CellTract | undefined) => renderTandokuEntry(p, ka, { ...st, overrides: { か: { tract } } });
  const plain = withTract(undefined);
  const untouched = withTract(defaultCellTract('a'));
  let maxDiff = 0;
  for (let i = 0; i < plain.samples.length; i++) maxDiff = Math.max(maxDiff, Math.abs(plain.samples[i] - untouched.samples[i]));
  check(plain.samples.length === untouched.samples.length && maxDiff < 1e-3, `an untouched tract renders as the plain cell (largest difference ${maxDiff.toExponential(1)})`);

  // A glide from あ's shape to い's over the vowel: the start sounds like あ, the end like い.
  const I = TRACT_VOWEL_PRESETS.I;
  const glide = defaultCellTract('a');
  const keys: Array<[keyof typeof glide.tracks, number]> = [['tongueX', I.x], ['tongueY', I.y], ['lips', I.lips], ['lipLen', I.lipLen], ['throat', I.throat]];
  for (const [id, to] of keys) glide.tracks[id] = { points: [{ ms: 150, v: glide.tracks[id].points[0].v }, { ms: 300, v: to }], interpolation: 'linear' };
  const g = withTract(glide);
  const vowelFeat = (r: typeof g, fromMs: number, toMs: number) => {
    const v = r.phonemes.find(x => x.kind === 'vowel')!;
    return spectrumFeatures(r.samples.subarray(v.start + Math.round(fromMs * 44.1), v.start + Math.round(toMs * 44.1)), 44100);
  };
  const ref = (alias: string) => renderTandokuEntry(p, JAPANESE_TANDOKU.find(e => e.alias === alias)!, st);
  const aRef = vowelFeat(ref('あ'), 350, 450);
  const iRef = vowelFeat(ref('い'), 350, 450);
  const early = vowelFeat(g, 60, 140);
  const late = vowelFeat(g, 350, 450);
  check(spectrumDistance(early, aRef) < spectrumDistance(early, iRef) && spectrumDistance(late, iRef) < spectrumDistance(late, aRef),
    `か with an あ->い glide drawn in the tract tab: starts as あ (${spectrumDistance(early, aRef).toFixed(1)} vs ${spectrumDistance(early, iRef).toFixed(1)}), ends as い (${spectrumDistance(late, iRef).toFixed(1)} vs ${spectrumDistance(late, aRef).toFixed(1)})`);

  // The tract tab's timeline round trip keeps every key; an untouched vowel is recognised.
  const tracks = ['tongueX', 'tongueY', 'lips', 'lipLen', 'throat', 'nasal', 'gender', 'pitch'].map(id => ({ id, name: id, group: 'adj' as const, color: '', points: [{ t: 0, v: 0.5 }], min: 0, max: 1, interpolation: 'curve' as const }));
  const vowelStart = g.phonemes.find(x => x.kind === 'vowel')!.start / 44100;
  const dur = g.samples.length / 44100;
  const shown = fromCellTract(glide, tracks, dur, vowelStart);
  const back = toCellTract(shown, dur, vowelStart);
  const same = (['tongueX', 'lips'] as const).every(id => back.tracks[id].points.length === 2 && back.tracks[id].points.every((q: { ms: number; v: number }, k: number) => Math.abs(q.ms - glide.tracks[id].points[k].ms) < 0.05 && q.v === glide.tracks[id].points[k].v));
  check(same && shown.find(t => t.id === 'pitch')!.points[0].v === 0.5, 'tract-tab timeline round trip keeps the keys (times relative to the vowel start) and leaves other tracks alone');
  const flatBack = toCellTract(fromCellTract(defaultCellTract('e'), tracks, dur, vowelStart), dur, vowelStart);
  check(isDefaultCellTract(flatBack, 'e') && !isDefaultCellTract(glide, 'a'), 'an untouched vowel comes back as untouched (the cell keeps no tract)');
}

console.log('bank-wide vowel shapes (CVVC / VCV lines) and the live sound');
{
  const st: TandokuSettings = { ...settings, level: 5 };
  const p = prepareTandoku(cup, undefined, st);
  const I = TRACT_VOWEL_PRESETS.I;
  const aAsI = defaultCellTract('a');
  for (const [id, v] of [['tongueX', I.x], ['tongueY', I.y], ['lips', I.lips], ['lipLen', I.lipLen], ['throat', I.throat]] as const) aAsI.tracks[id] = { points: [{ ms: 0, v }], interpolation: 'curve' };
  const shaped: TandokuSettings = { ...st, vowelTracts: { a: aAsI } };
  const steady = (samples: Float32Array, start: number) => spectrumFeatures(samples.subarray(start + Math.round(0.2 * 44100), start + Math.round(0.3 * 44100)), 44100);
  const cell = (alias: string, s2: TandokuSettings) => {
    const r = renderTandokuEntry(p, JAPANESE_TANDOKU.find(e => e.alias === alias)!, s2);
    return steady(r.samples, r.phonemes.find(x => x.kind === 'vowel')!.start);
  };
  const iRef = cell('い', st);
  const aRef = cell('あ', st);
  const ka = cell('か', shaped);
  check(spectrumDistance(ka, iRef) < spectrumDistance(ka, aRef), `a bank あ shape set to い's: か sings it (${spectrumDistance(ka, iRef).toFixed(1)} from い, ${spectrumDistance(ka, aRef).toFixed(1)} from あ)`);
  const own = cell('か', { ...shaped, overrides: { か: { tract: defaultCellTract('a') } } });
  check(spectrumDistance(own, aRef) < spectrumDistance(own, iRef), `a cell's own vowel wins over the bank's (${spectrumDistance(own, aRef).toFixed(1)} from あ)`);

  // CVVC lines sing the bank shape too: the first あ of the あ line.
  const line = cvvcReclist().find(l => l.morae[0].vowel === 'a' && !l.morae[0].consonant)!;
  const index = cvvcReclist().indexOf(line);
  const lineVowel = (s2: TandokuSettings) => {
    const r = renderCvvcLine(p, line, s2, index);
    return steady(r.samples, r.phonemes.find(x => x.kind === 'vowel')!.start);
  };
  const lineShaped = lineVowel(shaped);
  check(spectrumDistance(lineShaped, iRef) < spectrumDistance(lineShaped, aRef), `CVVC line ${line.name}: its あ follows the bank shape (${spectrumDistance(lineShaped, iRef).toFixed(1)} from い)`);
  const bank = buildCvvcVoicebank(p, shaped);
  check(bank.check.issues.filter(i => i.severity === 'error').length === 0, `a CVVC bank with an edited vowel shape checks clean (${bank.check.issues.length} issues, ${bank.check.issues.filter(i => i.severity === 'error').length} errors)`);

  // sameCellTract compares sound, not keys: one key and a flat line of two are the same.
  const flatTwo = defaultCellTract('a');
  for (const id of Object.keys(flatTwo.tracks) as Array<keyof typeof flatTwo.tracks>) {
    const v = flatTwo.tracks[id].points[0].v;
    flatTwo.tracks[id] = { points: [{ ms: -200, v }, { ms: 900, v }], interpolation: 'curve' };
  }
  check(sameCellTract(flatTwo, defaultCellTract('a')) && !sameCellTract(aAsI, defaultCellTract('a')), 'tracts are compared by what they sound like');

  // Live sound: a seamless loop that sounds like the vowel it previews.
  const loop = renderLiveTractVowel(p.vowelSource, 'i', I, 1, { level: 5, rmsDb: st.vowelRmsDb });
  const n = loop.length;
  let jump = 0, step = 0;
  for (let i = 1; i < n; i++) step = Math.max(step, Math.abs(loop[i] - loop[i - 1]));
  jump = Math.abs(loop[0] - loop[n - 1]);
  const liveFeat = spectrumFeatures(loop, 44100);
  check(n === Math.round(0.4 * 44100) && jump <= step * 1.5 && spectrumDistance(liveFeat, iRef) < spectrumDistance(liveFeat, aRef),
    `live loop for い: ${n} samples, wrap jump ${jump.toFixed(4)} (largest step ${step.toFixed(4)}), ${spectrumDistance(liveFeat, iRef).toFixed(1)} from い`);
}

console.log('Korean standalone bank (OpenUtau KO CV)');
{
  // Aliases as KO CV looks them up: romanized CV, "{vowel} {coda}" batchim.
  const aliases = KOREAN_TANDOKU.map(e => e.alias);
  const expected = ['ga', 'gga', 'ka', 'a', 'wa', 'eui', 'jja', 'ssi', 'hwi', 'a k', 'a ng', 'eo l', 'eu m', 'i p', 'e t', 'o n'];
  check(KOREAN_TANDOKU.length === 372 && new Set(aliases).size === 372 && expected.every(x => aliases.includes(x)),
    `372 unique aliases (323 CV + 49 batchim), e.g. ${expected.slice(0, 9).join(' / ')} / "a k" / "a ng"`);
  const labels = ['ga', 'gga', 'wa', 'eui'].map(x => KOREAN_TANDOKU.find(e => e.alias === x)?.label);
  check(KOREAN_TANDOKU.find(e => e.alias === 'gga')!.label === '까' && KOREAN_TANDOKU.find(e => e.alias === 'eui')!.label === '의' && KOREAN_TANDOKU.find(e => e.alias === 'a ng')!.label === '앙',
    `grid labels are the Hangul syllables (${labels.join(' ')} / 앙)`);

  for (const level of [0, 3, 5]) {
    const st: TandokuSettings = { ...settings, level, name: '테스트 음원' };
    const p = prepareTandoku(cup, undefined, st);
    const b = buildTandokuVoicebank(p, st, KOREAN_TANDOKU, {}, 'ko-cv');
    const errors = b.check.issues.filter(i => i.severity === 'error');
    check(errors.length === 0 && b.entries.length === 372, `strength ${level}: 372 entries, 음원 점검 errors ${errors.length} (${b.check.issues.length} issues)`);
    if (level !== 5) continue;
    const text = (path: string) => new TextDecoder().decode(b.files.find(f => f.path === path)!.bytes);
    const yaml = text('character.yaml');
    check(yaml.includes('default_phonemizer: OpenUtau.Plugin.Builtin.KoreanCVPhonemizer') && yaml.includes('text_file_encoding: utf-8') && text('character.txt').includes('name=테스트 음원') && text('oto.ini').includes('a_ng.wav=a ng,'),
      'files: KO CV phonemizer, UTF-8 text with the Hangul name kept, batchim wavs as a_ng.wav');

    const feat = (alias: string, fromMs: number, toMs: number) => {
      const r = b.entries.find(e => e.entry.alias === alias)!;
      const v = r.phonemes.find(x => x.kind === 'vowel')!;
      return spectrumFeatures(r.samples.subarray(v.start + Math.round(fromMs * 44.1), v.start + Math.round(toMs * 44.1)), 44100);
    };
    const vowels = ['a', 'eo', 'o', 'u', 'eu', 'i', 'e'];
    const vf = Object.fromEntries(vowels.map(v => [v, feat(v, 200, 350)]));
    let closest = ['', Infinity] as [string, number];
    for (let i = 0; i < vowels.length; i++) for (let j = i + 1; j < vowels.length; j++) {
      const d = spectrumDistance(vf[vowels[i]], vf[vowels[j]]);
      if (d < closest[1]) closest = [`${vowels[i]}/${vowels[j]}`, d];
    }
    check(closest[1] > 4, `strength 5: the seven monophthongs stay apart (closest ${closest[0]} ${closest[1].toFixed(1)})`);

    // Diphthongs glide: ya starts near i and ends on a; wa starts near u.
    const ya0 = feat('ya', 0, 40);
    const ya1 = feat('ya', 200, 350);
    check(spectrumDistance(ya0, vf.i) < spectrumDistance(ya0, vf.a) && spectrumDistance(ya1, vf.a) < spectrumDistance(ya1, vf.i),
      `ㅑ glides from i (${spectrumDistance(ya0, vf.i).toFixed(1)}) to a (${spectrumDistance(ya1, vf.a).toFixed(1)})`);

    // Lenis / tense / aspirated: three different onsets.
    const onset = (alias: string) => {
      const r = b.entries.find(e => e.entry.alias === alias)!;
      const c = r.phonemes.find(x => x.kind === 'consonant')!;
      const v = r.phonemes.find(x => x.kind === 'vowel')!;
      return { feat: spectrumFeatures(r.samples.subarray(c.start, v.start + Math.round(0.06 * 44100)), 44100), ms: (v.start - c.start) / 44.1 };
    };
    const [ga, gga, ka] = ['ga', 'gga', 'ka'].map(onset);
    check(spectrumDistance(ga.feat, gga.feat) > 3 && spectrumDistance(ga.feat, ka.feat) > 3 && spectrumDistance(gga.feat, ka.feat) > 3 && ka.ms > ga.ms,
      `ㄱ/ㄲ/ㅋ differ (${spectrumDistance(ga.feat, gga.feat).toFixed(1)} / ${spectrumDistance(ga.feat, ka.feat).toFixed(1)} / ${spectrumDistance(gga.feat, ka.feat).toFixed(1)}), ㅋ's release longer (${ka.ms.toFixed(0)} vs ${ga.ms.toFixed(0)} ms)`);

    // Batchim oto: preutterance on the vowel-to-coda boundary; a held murmur is the stretchable part.
    const ak = b.entries.find(e => e.entry.alias === 'a k')!;
    const ang = b.entries.find(e => e.entry.alias === 'a ng')!;
    const boundary = (r: typeof ak) => r.phonemes.find(x => x.kind === 'consonant')!.start / 44.1;
    const preAt = (r: typeof ak) => r.oto.offsetMs + r.oto.preutterMs;
    const endAt = (r: typeof ak) => r.oto.offsetMs - r.oto.cutoffMs;
    check(Math.abs(preAt(ak) - boundary(ak)) < 1 && Math.abs(preAt(ang) - boundary(ang)) < 1 && endAt(ang) - boundary(ang) > 250 && endAt(ak) - boundary(ak) < 80,
      `batchim oto: preutterance at the coda (a k ${preAt(ak).toFixed(0)} / ${boundary(ak).toFixed(0)} ms); ㅇ held ${(endAt(ang) - boundary(ang)).toFixed(0)} ms, ㄱ closes in ${(endAt(ak) - boundary(ak)).toFixed(0)} ms`);
  }
}

console.log('Korean vowel shapes in the tract tab');
{
  const exact = (['a', 'eo', 'o', 'u', 'eu', 'i', 'e'] as const).every(v => {
    const f = tractVowelFormants(KOREAN_VOWEL_SHAPES[v], 1, KOREAN_VOWEL_FORMANTS[v], KOREAN_TRACT_SET);
    const t = KOREAN_VOWEL_FORMANTS[v];
    return Math.abs(f.f1 - t.f1) < 0.5 && Math.abs(f.f2 - t.f2) < 0.5 && Math.abs(f.f3 - t.f3) < 0.5;
  });
  check(exact && KOREAN_VOWEL_SHAPES.eo === TRACT_VOWEL_PRESETS.EO && KOREAN_VOWEL_SHAPES.eu === TRACT_VOWEL_PRESETS.EU,
    'each Korean vowel at its tract-tab preset (ㅓ / ㅡ have their own) gives the Korean formants');

  const st: TandokuSettings = { ...settings, level: 5 };
  const p = prepareTandoku(cup, undefined, st);
  const ko = (alias: string) => KOREAN_TANDOKU.find(e => e.alias === alias)!;
  const steady = (alias: string, s2: TandokuSettings) => {
    const r = renderTandokuEntry(p, ko(alias), s2);
    const v = r.phonemes.find(x => x.kind === 'vowel')!;
    return { r, feat: spectrumFeatures(r.samples.subarray(v.start + Math.round(0.2 * 44100), v.start + Math.round(0.28 * 44100)), 44100) };
  };
  const plain = steady('ga', st);
  const untouched = steady('ga', { ...st, overrides: { ga: { tract: defaultCellTract('a', KOREAN_TRACT_SET) } } });
  let maxDiff = 0;
  for (let i = 0; i < plain.r.samples.length; i++) maxDiff = Math.max(maxDiff, Math.abs(plain.r.samples[i] - untouched.r.samples[i]));
  check(maxDiff < 1e-3, `an untouched Korean tract renders as the plain cell (largest difference ${maxDiff.toExponential(1)})`);

  const I = TRACT_VOWEL_PRESETS.I;
  const aAsI = defaultCellTract('a', KOREAN_TRACT_SET);
  for (const [id, v] of [['tongueX', I.x], ['tongueY', I.y], ['lips', I.lips], ['lipLen', I.lipLen], ['throat', I.throat]] as const) aAsI.tracks[id] = { points: [{ ms: 0, v }], interpolation: 'curve' };
  const iRef = steady('i', st).feat;
  const aRef = steady('a', st).feat;
  const shaped = { ...st, koreanVowelTracts: { a: aAsI } };
  const ga = steady('ga', shaped).feat;
  const ak = steady('a k', shaped).feat;
  check(spectrumDistance(ga, iRef) < spectrumDistance(ga, aRef) && spectrumDistance(ak, iRef) < spectrumDistance(ak, aRef),
    `a Korean bank ㅏ shape set to ㅣ's: 가 and the batchim "a k" sing it (${spectrumDistance(ga, iRef).toFixed(1)} / ${spectrumDistance(ak, iRef).toFixed(1)} from ㅣ)`);
  const jaOnly = steady('ga', { ...st, vowelTracts: { a: aAsI } }).feat;
  check(spectrumDistance(jaOnly, plain.feat) < 0.01, 'Japanese bank shapes do not reach Korean vowels');
}

console.log('sliced builds (page stays responsive) and bank gender');
{
  const st: TandokuSettings = { ...settings, level: 3 };
  const p = prepareTandoku(cup, undefined, st);
  const sync = buildTandokuVoicebank(p, st, KOREAN_TANDOKU, {}, 'ko-cv');
  let yields = 0;
  const realSetTimeout = globalThis.setTimeout;
  const asyncResult = await buildTandokuVoicebankAsync(p, st, KOREAN_TANDOKU, {}, 'ko-cv', { onProgress: () => { yields++; } });
  const same = !!asyncResult && asyncResult.gain === sync.gain && asyncResult.entries.length === sync.entries.length
    && asyncResult.entries.every((e, i) => e.samples.length === sync.entries[i].samples.length && e.samples.every((v, k) => v === sync.entries[i].samples[k]))
    && asyncResult.check.issues.length === sync.check.issues.length;
  check(same && yields > 3, `the sliced Korean build matches the plain one sample for sample, yielding ${yields} times on the way`);
  check(asyncResult!.files.length === 748 && asyncResult!.files.some(f => f.path === 'oto.ini'), 'its files are made when asked for (748: wav + frq per entry, oto, character files, readme)');
  const signal = { cancelled: false };
  const pending = buildTandokuVoicebankAsync(p, st, KOREAN_TANDOKU, {}, 'ko-cv', { signal });
  realSetTimeout(() => { signal.cancelled = true; }, 0);
  check((await pending) === null, 'a change cancels a build in progress');
  const cvvcSync = buildCvvcVoicebank(p, st);
  const cvvcAsync = await buildCvvcVoicebankAsync(p, st);
  check(!!cvvcAsync && cvvcAsync.gain === cvvcSync.gain && cvvcAsync.check.issues.length === cvvcSync.check.issues.length && cvvcAsync.oto.length === cvvcSync.oto.length,
    `the sliced CVVC build matches the plain one (${cvvcAsync?.oto.length} aliases)`);

  // Gender: unset and 1 are the plain bank; lower / higher move the formants down / up.
  const a = JAPANESE_TANDOKU.find(e => e.alias === 'あ')!;
  const vowelCentroid = (scale: number | undefined) => {
    const s2 = { ...settings, level: 5, formantScale: scale };
    const r = renderTandokuEntry(prepareTandoku(cup, undefined, s2), a, s2);
    const v = r.phonemes.find(x => x.kind === 'vowel')!;
    return { r, hz: spectrumFeatures(r.samples.subarray(v.start + 8000, v.start + 14000), 44100).centroidHz };
  };
  const plain = vowelCentroid(undefined);
  const one = vowelCentroid(1);
  const low = vowelCentroid(0.8);
  const high = vowelCentroid(1.25);
  check(plain.r.samples.every((v, i) => v === one.r.samples[i]) && low.hz < plain.hz * 0.95 && high.hz > plain.hz * 1.05,
    `gender: x1 is the plain bank; x0.80 darker (${low.hz.toFixed(0)} Hz), x1.25 brighter (${high.hz.toFixed(0)} Hz) than ${plain.hz.toFixed(0)} Hz`);
  const shifted = buildCvvcVoicebank(p, { ...st, formantScale: 1.2 });
  check(shifted.check.issues.filter(i => i.severity === 'error').length === 0 && shifted.check.issues.filter(i => i.code === 'seam').length === 0,
    `a CVVC bank at gender x1.20 checks clean, seams included (${shifted.check.issues.length} issues)`);
}

console.log('batchim coda edits, files with progress');
{
  const st: TandokuSettings = { ...settings, level: 3 };
  const p = prepareTandoku(cup, undefined, st);
  // A batchim's coda edited in advanced mode (override.consonant) is the one rendered.
  const an = KOREAN_TANDOKU.find(e => e.alias === 'a n')!;
  const plain = renderTandokuEntry(p, an, st);
  const louder = { ...an.coda!.spec, segments: an.coda!.spec.segments.map(sg => ({ ...sg, levelDb: sg.levelDb + 8 })) };
  const edited = renderTandokuEntry(p, an, { ...st, overrides: { 'a n': { consonant: louder } } });
  const codaDb = (r: typeof plain) => {
    const c = r.phonemes.find(x => x.kind === 'consonant')!;
    const x = r.samples.subarray(c.start, c.end);
    return 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length + 1e-20);
  };
  check(codaDb(edited) - codaDb(plain) > 6, `an edited ㄴ batchim is rendered (${(codaDb(edited) - codaDb(plain)).toFixed(1)} dB louder)`);

  // Files made in slices (with progress) are the same files.
  const bank = buildTandokuVoicebank(p, st, KOREAN_TANDOKU.slice(0, 40), {}, 'ko-cv');
  let reported = 0;
  const sliced = await bank.filesAsync({ onProgress: () => { reported++; } });
  const direct = buildTandokuVoicebank(p, st, KOREAN_TANDOKU.slice(0, 40), {}, 'ko-cv').files;
  check(!!sliced && sliced.length === direct.length && sliced.every((f, i) => f.path === direct[i].path && f.bytes.length === direct[i].bytes.length && f.bytes.every((b, k) => b === direct[i].bytes[k])) && reported > 0,
    `files encoded in slices match the plain ones byte for byte (${sliced?.length} files, ${reported} progress reports)`);
  const cvvc = buildCvvcVoicebank(p, st);
  const cvvcSliced = await cvvc.filesAsync();
  check(!!cvvcSliced && cvvcSliced.length === buildCvvcVoicebank(p, st).files.length && cvvcSliced.some(f => f.path === 'reclist.txt'), 'CVVC files in slices include the reclist');
}

console.log('C-V synth through the engine');
{
  const base: CvSynthSettings = { consonant: findConsonantPreset('k')!, place: 'auto', vowel: 'a', level: 3, targetHz: 261.63, seed: 5, vowelMs: 400 };
  const p = prepareTandoku(cup, undefined, { ...settings, targetHz: base.targetHz });
  const ka = renderCvSynth(p, base);
  let peak = 0;
  for (const v of ka.samples) peak = Math.max(peak, Math.abs(v));
  check(Math.abs(20 * Math.log10(peak) + 1) < 0.01, `peak at -1 dBFS (${(20 * Math.log10(peak)).toFixed(2)})`);
  check(ka.phonemes.map(x => `${x.kind}:${x.label}`).join(' ').includes('consonant:k'), `phonemes: ${ka.phonemes.map(x => x.label).join(' ')}`);
  check(renderCvSynth(p, base).samples.every((v, i) => v === ka.samples[i]), 'same settings render the same samples');

  // A custom consonant set to the velar place renders exactly like k (the sound comes from the spec, the place from the setting).
  const custom = { ...findConsonantPreset('k')!, id: 'my-k' };
  check(placeOfConsonant('my-k') === 'none' && placeOfConsonant('k') === 'velar' && placeOfConsonant('m') === 'labial', 'places come from the preset table');
  const asVelar = renderCvSynth(p, { ...base, consonant: custom, place: 'velar' });
  check(asVelar.samples.length === ka.samples.length && asVelar.samples.every((v, i) => v === ka.samples[i]), 'a custom copy of k at the velar place = k');
  const noPlace = renderCvSynth(p, { ...base, consonant: custom, place: 'none' });
  const vStart = ka.phonemes.find(x => x.kind === 'vowel')!.start;
  const diff = (a: Float32Array, b: Float32Array, from: number, to: number) => { let d = 0; for (let i = from; i < to; i++) d += Math.abs(a[i] - b[i]); return d / (to - from); };
  check(diff(noPlace.samples, ka.samples, vStart, vStart + Math.round(0.03 * p.vowelSource.sampleRate)) > 1e-4, 'without a place the vowel starts without the velar transition');
  check(renderCvSynth(p, { ...base, place: 'none' }).phonemes.some(x => x.kind === 'consonant' && x.label === 'k'), 'a preset with its place switched off keeps its name');

  // Any custom segments, and the vowel alone.
  const odd = renderCvSynth(p, { ...base, consonant: { id: 'zz', family: 'sonorant', segments: [newSegment('frication'), newSegment('voicing')] }, place: 'palatal' });
  check(odd.samples.every(Number.isFinite) && odd.phonemes.some(x => x.label === 'zz'), 'a custom consonant with its own segments renders');
  const vowelOnly = renderCvSynth(p, { ...base, consonant: null });
  check(!vowelOnly.phonemes.some(x => x.kind === 'consonant'), 'no consonant: the vowel alone');
  const longer = renderCvSynth(p, { ...base, consonantLength: 2 });
  const cLen = (r: typeof ka) => { const c = r.phonemes.find(x => x.kind === 'consonant')!; return c.end - c.start; };
  check(cLen(longer) > cLen(ka), `consonant length x2 makes it longer (${cLen(ka)} -> ${cLen(longer)} samples)`);
}

console.log('C-V synth with a recorded consonant (any file)');
{
  const p = prepareTandoku(cup, undefined, { ...settings, targetHz: 261.63 });
  // 120 ms of silence, then 80 ms of noise, then silence, at 48 kHz.
  const n = Math.round(0.4 * SR);
  const raw = new Float32Array(n);
  let x = 12345;
  for (let i = Math.round(0.12 * SR); i < Math.round(0.2 * SR); i++) { x = (x * 1103515245 + 12345) >>> 0; raw[i] = ((x / 2 ** 32) - 0.5) * 0.3; }
  const clip = prepareConsonantClip({ samples: raw, sampleRate: SR }, cup);
  const clipMs = (clip.length / 44100) * 1000;
  check(clipMs > 80 && clipMs < 125, `silence trimmed (frame-wise, 5 ms margins): ${clipMs.toFixed(0)} ms left of the 400 ms file`);

  const rmsDb = (y: Float32Array) => 10 * Math.log10(y.reduce((a, v) => a + v * v, 0) / Math.max(1, y.length) + 1e-20);
  const a = analyzeSource(cup.samples, cup.sampleRate);
  const ratioIn = rmsDb(raw.subarray(Math.round(0.12 * SR), Math.round(0.2 * SR))) - rmsDb(cup.samples.subarray(a.stableStart, a.stableEnd));
  const base: CvSynthSettings = { consonant: null, consonantClip: clip, clipLabel: 'rec', place: 'alveolar', vowel: 'a', level: 3, targetHz: 261.63, seed: 5, vowelMs: 400 };
  const r = renderCvSynth(p, base);
  const c = r.phonemes.find(ph => ph.kind === 'consonant')!;
  const v = r.phonemes.find(ph => ph.kind === 'vowel')!;
  const mid = r.samples.subarray(v.start + Math.round(0.15 * 44100), v.start + Math.round(0.3 * 44100));
  const body = r.samples.subarray(c.start + Math.round(0.01 * 44100), c.end - Math.round(0.02 * 44100));
  const ratioOut = rmsDb(body) - rmsDb(mid);
  check(c.label === 'rec' && Math.abs(ratioOut - ratioIn) < 2.5, `the clip keeps its loudness against the vowel file (${ratioIn.toFixed(1)} dB in, ${ratioOut.toFixed(1)} dB out)`);
  check(r.samples.every(Number.isFinite), 'renders without NaN');

  const louder = renderCvSynth(p, { ...base, consonantGainDb: 6 });
  const cl = louder.phonemes.find(ph => ph.kind === 'consonant')!;
  check(rmsDb(louder.samples.subarray(cl.start, cl.end)) - rmsDb(louder.samples.subarray(louder.phonemes.find(ph => ph.kind === 'vowel')!.start + 6615, louder.phonemes.find(ph => ph.kind === 'vowel')!.start + 13230)) > ratioOut + 4, 'consonant level +6 dB raises the clip against the vowel');
  const longer = renderCvSynth(p, { ...base, consonantLength: 1.5 });
  const lc = longer.phonemes.find(ph => ph.kind === 'consonant')!;
  check(lc.end - lc.start > (c.end - c.start) * 1.35, `length x1.5 stretches the clip (${c.end - c.start} -> ${lc.end - lc.start} samples)`);
  const smooth = renderCvSynth(p, { ...base, joinMs: 30 });
  const sc = smooth.phonemes.find(ph => ph.kind === 'consonant')!;
  const tailRms = (y: Float32Array, end: number) => rmsDb(y.subarray(end - 220, end));
  check(tailRms(smooth.samples, sc.end - 1323) > -200 && smooth.samples.every(Number.isFinite), 'a 30 ms crossfade into the vowel renders');
  check(renderCvSynth(p, { ...base, place: 'none' }).samples.some((y, i) => y !== r.samples[i]), 'the place still shapes the vowel after a clip');
}

console.log('C-V synth: Korean, custom and recorded vowels');
{
  const p = prepareTandoku(cup, undefined, { ...settings, targetHz: 261.63 });
  const base: CvSynthSettings = { consonant: findConsonantPreset('k')!, place: 'auto', vowel: 'a', level: 3, targetHz: 261.63, seed: 5, vowelMs: 400 };
  const sr = p.vowelSource.sampleRate;
  const rmsDb = (y: Float32Array) => 10 * Math.log10(y.reduce((a, v) => a + v * v, 0) / Math.max(1, y.length) + 1e-20);

  // Korean: ㅓ is its own vowel (not the nearest Japanese o), ㅑ glides from y.
  const eo = koreanVowelFields('eo')!;
  check(eo.vowel === 'o' && eo.korean === 'eo' && eo.formants.f1 === KOREAN_VOWEL_FORMANTS.eo.f1 && !eo.glide, 'ㅓ: Korean formants, nearest Japanese o for the transition');
  check(!!koreanVowelFields('ya')?.glide && koreanVowelFields('zz') === null, 'ㅑ has a glide; unknown spellings give null');
  const ko = renderCvSynth(p, { ...base, vowel: eo.vowel, vowelFormants: eo.formants, koreanVowel: eo.korean, vowelLabel: 'ㅓ' });
  const jo = renderCvSynth(p, { ...base, vowel: 'o' });
  check(ko.phonemes.some(x => x.kind === 'vowel' && x.label === 'ㅓ'), `the vowel is labelled with its own name (${ko.phonemes.map(x => x.label).join(' ')})`);
  const v0 = ko.phonemes.find(x => x.kind === 'vowel')!;
  check(ko.samples.length === jo.samples.length && ko.samples.slice(v0.start + 4410, v0.start + 8820).some((y, i) => Math.abs(y - jo.samples[v0.start + 4410 + i]) > 1e-3), 'ㅓ sounds different from Japanese o');
  const ya = koreanVowelFields('ya')!;
  const withGlide = renderCvSynth(p, { ...base, consonant: null, vowel: ya.vowel, vowelFormants: ya.formants, vowelGlide: ya.glide, koreanVowel: ya.korean });
  const plainA = renderCvSynth(p, { ...base, consonant: null, vowel: ya.vowel, vowelFormants: ya.formants, koreanVowel: ya.korean });
  const g0 = withGlide.phonemes.find(x => x.kind === 'vowel')!.start;
  check(withGlide.samples.slice(g0, g0 + 2205).some((y, i) => Math.abs(y - plainA.samples[g0 + i]) > 1e-3), 'ㅑ starts from its glide');

  // Custom vowels: formants clamped and ordered, nearest Japanese vowel picked, rendered.
  const cf = customVowelFormants({ f1: 2000, f2: 100, f3: 100 });
  check(cf.f1 === 1200 && cf.f2 > cf.f1 && cf.f3 > cf.f2 && cf.f4 > cf.f3 && cf.f5 > cf.f4, `custom formants kept in order (${cf.f1}/${cf.f2}/${cf.f3}/${cf.f4})`);
  check(nearestJapaneseVowel({ f1: 310, f2: 2250 }) === 'i' && nearestJapaneseVowel({ f1: 700, f2: 1150 }) === 'a' && nearestJapaneseVowel({ f1: 470, f2: 880 }) === 'o', 'nearest Japanese vowel');
  check(sanitizeCustomVowel({ id: ' ae ', f1: 'x', f2: 99999 })?.f2 === 3200 && sanitizeCustomVowel({ id: ' ae ' })?.id === 'ae' && sanitizeCustomVowel({ f1: 500 }) === null, 'stored custom vowels are sanitized');
  const ae = customVowelFormants({ f1: 690, f2: 1660, f3: 2490 });
  const custom = renderCvSynth(p, { ...base, vowel: nearestJapaneseVowel(ae), vowelFormants: ae, vowelLabel: 'ae' });
  check(custom.samples.every(Number.isFinite) && custom.phonemes.some(x => x.label === 'ae'), 'a custom vowel renders');

  // The vowel file as recorded, after a spec consonant and after a recorded one.
  const rec = prepareVowelRecording(cup);
  const a = analyzeSource(cup.samples, cup.sampleRate);
  check(rec.length > 0 && rec.length < cup.samples.length * (44100 / cup.sampleRate) + 10, `recorded vowel trimmed (${((rec.length / 44100) * 1000).toFixed(0)} ms)`);
  const steady = rec.subarray(Math.round(rec.length * 0.4), Math.round(rec.length * 0.6));
  check(Math.abs(rmsDb(steady) - DEFAULT_TANDOKU_SETTINGS.vowelRmsDb) < 3, `its steady part sits near the vowel level (${rmsDb(steady).toFixed(1)} dB)`);
  const asIs = renderCvSynth(p, { ...base, vowelRecording: rec, joinMs: 10 });
  const av = asIs.phonemes.find(x => x.kind === 'vowel')!;
  const ac = asIs.phonemes.find(x => x.kind === 'consonant')!;
  // Boundaries start a vowel where its join ends; the recording itself starts joinMs earlier.
  const join = Math.round(0.01 * sr);
  check(av.end - av.start === rec.length - join && av.start === ac.end && ac.label === 'k', `the vowel is the recording's length (${av.end - av.start} + ${join} join vs ${rec.length} samples), after k`);
  // Past the join the vowel is the recording itself (times the output gain).
  const recAt = av.start - join;
  check([0.1, 0.3, 0.6].every(f => { const i = Math.round(rec.length * f); return Math.abs(asIs.samples[recAt + i] - rec[i] * asIs.gain) < 1e-4; }), 'the recorded vowel is used as it is');
  const clip = prepareConsonantClip({ samples: cup.samples.subarray(a.stableStart, a.stableStart + Math.round(0.05 * cup.sampleRate)), sampleRate: cup.sampleRate }, cup);
  const both = renderCvSynth(p, { ...base, consonant: null, consonantClip: clip, clipLabel: 'c', vowelRecording: rec, vowelLabel: 'v', joinMs: 20 });
  const bc = both.phonemes.find(x => x.kind === 'consonant')!;
  const bv = both.phonemes.find(x => x.kind === 'vowel')!;
  check(bc.label === 'c' && bv.label === 'v' && bv.start === bc.end && bv.end - bv.start === rec.length - Math.round(0.02 * sr), `two recordings joined over 20 ms (vowel ${bv.end - bv.start} + 20 ms = ${rec.length} samples)`);
  check(both.samples.every(Number.isFinite), 'renders without NaN');
}

console.log('slider 5 de-Klatt: adaptive pulses, HF air bypass, spectral tilt & gentler BW');
{
  const sr = 44100;
  const f0 = 261.63;
  const durSamples = Math.round(sr * 1.0);
  const makeRichSource = (kind: 'bright' | 'warm' | 'odd'): MonoSource => {
    const x = new Float32Array(durSamples);
    let s = 12345;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const maxHarm = Math.floor(11000 / f0);
    for (let i = 0; i < durSamples; i++) {
      const t = i / sr;
      let v = 0;
      for (let h = 1; h <= maxHarm; h++) {
        if (kind === 'odd' && h % 2 === 0) continue;
        const slope = kind === 'warm' ? 1.65 : kind === 'bright' ? 0.72 : 0.95;
        const amp = Math.pow(h, -slope);
        v += amp * Math.sin(2 * Math.PI * f0 * h * t + (h * 0.37));
      }
      // Subtle breath/air shimmer above 4.5 kHz on bright voice
      if (kind === 'bright') v += 0.14 * rnd() * (i > 0 ? 1 : 0);
      x[i] = v * 0.25;
    }
    return { samples: x, sampleRate: sr };
  };
  const makeNoiseSource = (): MonoSource => {
    const x = new Float32Array(durSamples);
    let s = 777;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let i = 0; i < durSamples; i++) x[i] = rnd() * 0.25;
    return { samples: x, sampleRate: sr };
  };

  const st5: TandokuSettings = { ...settings, targetHz: f0, level: 5, material: 0, consonantLength: 1.2, consonantGainDb: 2 };
  const st0: TandokuSettings = { ...settings, targetHz: f0, level: 0, material: 5 };
  const pBright = prepareTandoku(makeRichSource('bright'), undefined, st5);
  const pWarm = prepareTandoku(makeRichSource('warm'), undefined, st5);
  const pOdd = prepareTandoku(makeRichSource('odd'), undefined, st5);
  const pNoise = prepareTandoku(makeNoiseSource(), undefined, st5);

  const rCup = sourceFormantRichness(prepared.vowelSource);
  const rNoise = sourceFormantRichness(pNoise.vowelSource);
  const rBright = sourceFormantRichness(pBright.vowelSource);
  const rWarm = sourceFormantRichness(pWarm.vowelSource);
  const rOdd = sourceFormantRichness(pOdd.vowelSource);
  check(rCup < 0.15 && rNoise < 0.20, `sparse cup (${rCup.toFixed(2)}) and unpitched noise (${rNoise.toFixed(2)}) keep low richness for full pulse support`);
  check(rBright > 0.80 && rWarm > 0.65 && rOdd > 0.75, `rich pitched sources score high richness (bright ${rBright.toFixed(2)}, warm ${rWarm.toFixed(2)}, odd ${rOdd.toFixed(2)})`);

  const bandEnergyDb = (x: Float32Array, loHz: number, hiHz: number) => {
    const ps = powerSpectrum(x, 2048);
    const binHz = sr / 2048;
    const lo = Math.max(1, Math.floor(loHz / binHz));
    const hi = Math.min(ps.length - 1, Math.ceil(hiHz / binHz));
    let sum = 0;
    let total = 0;
    for (let k = 1; k < ps.length; k++) total += ps[k];
    for (let k = lo; k <= hi; k++) sum += ps[k];
    return 10 * Math.log10((sum + 1e-24) / (total + 1e-24));
  };
  const vowelBodyOf = (p: ReturnType<typeof prepareTandoku>, alias: string, st: TandokuSettings) => {
    const r = renderTandokuEntry(p, JAPANESE_TANDOKU.find(e => e.alias === alias)!, st);
    const v = r.phonemes.find(ph => ph.kind === 'vowel')!;
    return r.samples.subarray(v.start + Math.round(0.12 * sr), v.end - Math.round(0.06 * sr));
  };

  // 1. High-frequency air/texture bypass (> 4.5 kHz) preserved at slider 5
  const brightA0 = vowelBodyOf(pBright, 'あ', st0);
  const brightA5 = vowelBodyOf(pBright, 'あ', st5);
  const warmA5 = vowelBodyOf(pWarm, 'あ', st5);
  const airBright0 = bandEnergyDb(brightA0, 4500, 12000);
  const airBright5 = bandEnergyDb(brightA5, 4500, 12000);
  const airWarm5 = bandEnergyDb(warmA5, 4500, 12000);
  check(airBright5 > airBright0 - 6, `HF air bypass keeps >4.5 kHz sheen at step 5 (${airBright5.toFixed(1)} dB vs dry ${airBright0.toFixed(1)} dB)`);
  check(airBright5 > airWarm5 + 10, `step 5 keeps bright source's air distinct from warm source (${airBright5.toFixed(1)} vs ${airWarm5.toFixed(1)} dB)`);

  // 2. Spectral tilt preservation: bright source remains brighter than warm source across the formant band at step 5
  const tiltOf = (x: Float32Array) => bandEnergyDb(x, 1100, 3500) - bandEnergyDb(x, 150, 850);
  const tiltBright5 = tiltOf(brightA5);
  const tiltWarm5 = tiltOf(warmA5);
  check(tiltBright5 > tiltWarm5 + 3, `spectral tilt preserved at step 5: bright (${tiltBright5.toFixed(1)} dB) stays brighter than warm (${tiltWarm5.toFixed(1)} dB)`);

  // 3. Adaptive pulses: odd-harmonic source keeps strong odd-over-even harmonic ratio at step 5 (no Rosenberg buzz takeover)
  const oddEvenRatioDb = (x: Float32Array) => {
    const ps = powerSpectrum(x, 4096);
    const binHz = sr / 4096;
    let oddSum = 0;
    let evenSum = 0;
    for (let h = 1; h <= 10; h++) {
      const b = Math.round((h * f0) / binHz);
      let pk = 0;
      for (let d = -1; d <= 1; d++) if (b + d >= 1 && b + d < ps.length) pk = Math.max(pk, ps[b + d]);
      if (h % 2 === 1) oddSum += pk;
      else evenSum += pk;
    }
    return 10 * Math.log10((oddSum + 1e-24) / (evenSum + 1e-24));
  };
  const oddA5 = vowelBodyOf(pOdd, 'あ', st5);
  const oddRatio = oddEvenRatioDb(oddA5);
  check(oddRatio > 10, `adaptive pulses keep odd-harmonic timbre intact at step 5 (odd/even +${oddRatio.toFixed(1)} dB)`);
  const oddNa = renderTandokuEntry(pOdd, JAPANESE_TANDOKU.find(e => e.alias === 'な')!, st5);
  const oddNaCons = oddNa.phonemes.find(ph => ph.kind === 'consonant')!;
  const oddNaRatio = oddEvenRatioDb(oddNa.samples.subarray(oddNaCons.start, oddNaCons.end));
  check(oddNaRatio > 8, `adaptive voiced consonant excitation (な) preserves source harmonics (odd/even +${oddNaRatio.toFixed(1)} dB)`);

  // 4. Pronunciation clarity maintained at step 5 on both bright and warm rich sources
  for (const [label, p] of [['bright', pBright], ['warm', pWarm]] as const) {
    const i5 = vowelBodyOf(p, 'い', st5);
    const u5 = vowelBodyOf(p, 'う', st5);
    const f2Contrast = bandEnergyDb(i5, 2200, 2400) - bandEnergyDb(u5, 2200, 2400);
    const feats = ['あ', 'い', 'う', 'え', 'お'].map(a => spectrumFeatures(vowelBodyOf(p, a, st5), sr));
    let minDist = Infinity;
    for (let i = 0; i < feats.length; i++) for (let j = i + 1; j < feats.length; j++) minDist = Math.min(minDist, spectrumDistance(feats[i], feats[j]));
    check(f2Contrast > 12 && minDist > 5, `step 5 maintains vowel clarity on ${label} source (い/う F2 +${f2Contrast.toFixed(1)} dB, closest vowel pair ${minDist.toFixed(1)})`);
  }

  // 5. Existing voicebank expansion (dark u vowel slightly detuned by ~12 cents at level 2 & 5):
  // must score high richness, inject ZERO synthetic glottal pulses (zero beating/double-voice),
  // and shape smoothly via single-path EQ with zero parallel dry+wet phase-comb chorus.
  const darkDetunedU: MonoSource = (() => {
    const detunedF0 = f0 * Math.pow(2, -12 / 1200); // -12 cents (~1.8 Hz off targetHz, typical UTAU recording)
    const x = new Float32Array(durSamples);
    const maxH = Math.floor(6000 / detunedF0);
    for (let i = 0; i < durSamples; i++) {
      const t = i / sr;
      let v = 0;
      for (let h = 1; h <= maxH; h++) {
        const hz = h * detunedF0;
        // Realistic dark human /u/ spectral envelope: strong F1 (350 Hz), low F2 (1350 Hz), deep -36 dB valley at 1.8-3.5 kHz
        const env = hz < 550 ? 1.0 : hz < 1500 ? 0.25 : 0.025;
        v += (env / Math.pow(h, 0.35)) * Math.sin(2 * Math.PI * hz * t + h * 0.21);
      }
      x[i] = v * 0.25;
    }
    return { samples: x, sampleRate: sr };
  })();
  const st2: TandokuSettings = { ...settings, targetHz: f0, level: 2, material: 3 };
  const pDarkU = prepareTandoku(darkDetunedU, undefined, st2);
  const rDarkU = sourceFormantRichness(pDarkU.vowelSource);
  check(rDarkU >= 0.70, `dark detuned human /u/ scores high vocal richness (${rDarkU.toFixed(2)})`);
  const measureAmRippleDb = (x: Float32Array) => {
    const hop = Math.round(sr * 0.025);
    const dbs: number[] = [];
    for (let i = 0; i + hop <= x.length; i += hop) {
      let sq = 0;
      for (let j = i; j < i + hop; j++) sq += x[j] * x[j];
      dbs.push(10 * Math.log10(sq / hop + 1e-20));
    }
    return Math.max(...dbs) - Math.min(...dbs);
  };
  const darkU2 = vowelBodyOf(pDarkU, 'う', st2);
  const darkU5 = vowelBodyOf(pDarkU, 'う', st5);
  const ripple2 = measureAmRippleDb(darkU2);
  const ripple5 = measureAmRippleDb(darkU5);
  check(ripple2 < 1.2 && ripple5 < 1.2, `dark detuned /u/ has zero double-voice beating at level 2 (${ripple2.toFixed(2)} dB) & level 5 (${ripple5.toFixed(2)} dB)`);
  const oddA2 = vowelBodyOf(pOdd, 'あ', st2);
  const oddRatio2 = oddEvenRatioDb(oddA2);
  check(oddRatio2 > 40, `single-path level 2 injects zero synthetic pulses (odd/even +${oddRatio2.toFixed(1)} dB)`);
}

console.log('Easy Mode automatic warning remediation (autoFix)');
{
  const saEntry = JAPANESE_TANDOKU.find(e => e.alias === 'さ')!;
  const subset = [JAPANESE_TANDOKU.find(e => e.alias === 'あ')!, saEntry];

  // 1. level-ratio warning auto-fixed back into healthy range, unless user manually edited the cell
  const loudSaSettings: TandokuSettings = { ...settings, overrides: { さ: { consonantGainDb: 18 } } };
  const loudBank = buildTandokuVoicebank(prepared, loudSaSettings, subset);
  const ratioWarn = loudBank.check.issues.find(i => i.code === 'level-ratio' && i.alias === 'さ');
  check(Boolean(ratioWarn && ratioWarn.metrics?.ratioDb !== undefined), 'extreme consonant gain triggers level-ratio warning with structured metrics');

  const skippedManual = computeVoicebankAutoFix(loudBank.check, loudSaSettings, prepared, { consonantGainAliases: new Set(['さ']) });
  check(!skippedManual.changed, 'auto-fix respects manual cell consonantGainDb edit');

  const fixedLevel = computeVoicebankAutoFix(loudBank.check, loudSaSettings, prepared);
  check(fixedLevel.changed && fixedLevel.summary.levelRatioFixed === 1, `auto-fix adjusts さ consonantGainDb (${loudSaSettings.overrides.さ?.consonantGainDb} -> ${fixedLevel.settings.overrides.さ?.consonantGainDb ?? 0} dB)`);
  const rebuiltLevel = buildTandokuVoicebank(prepared, fixedLevel.settings, subset);
  check(!rebuiltLevel.check.issues.some(i => i.code === 'level-ratio'), `rebuilt bank has 0 level-ratio warnings (${rebuiltLevel.check.warnings} total warnings)`);

  // 2. short-vowel warning auto-fixed to safe duration (>= 260 ms)
  const shortSettings: TandokuSettings = { ...settings, vowelMs: 140 };
  const shortBank = buildTandokuVoicebank(prepared, shortSettings, subset);
  check(shortBank.check.issues.some(i => i.code === 'short-vowel'), '140 ms vowel triggers short-vowel warning');
  const fixedShort = computeVoicebankAutoFix(shortBank.check, shortSettings, prepared);
  check(fixedShort.changed && fixedShort.settings.vowelMs >= 260, `auto-fix expands short vowelMs (${shortSettings.vowelMs} -> ${fixedShort.settings.vowelMs} ms)`);
  const rebuiltShort = buildTandokuVoicebank(prepared, fixedShort.settings, subset);
  check(!rebuiltShort.check.issues.some(i => i.code === 'short-vowel'), 'rebuilt bank clears all short-vowel warnings');

  // 3. source-not-sustained: rapidly decaying sound (steady < 80 ms, audible tail >= 80 ms) switches to stretch mode and clears warning; 10 ms click does not
  const decayingSrc: MonoSource = (() => {
    const n = Math.round(SR * 0.4);
    const x = new Float32Array(n);
    for (let i = 0; i < Math.round(SR * 0.25); i++) {
      const t = i / SR;
      x[i + 2000] = Math.sin(2 * Math.PI * 220 * t) * Math.exp(-t * 32) * 0.6;
    }
    return { samples: x, sampleRate: SR };
  })();
  const pDecay = prepareTandoku(decayingSrc, undefined, settings);
  const decayBank = buildTandokuVoicebank(pDecay, settings, subset);
  check(!pDecay.analysis.sustained && decayBank.check.issues.some(i => i.code === 'source-not-sustained'), 'rapidly decaying source triggers source-not-sustained in loop mode');
  const fixedDecay = computeVoicebankAutoFix(decayBank.check, settings, pDecay);
  check(fixedDecay.changed && fixedDecay.summary.stretchEnabled && fixedDecay.settings.vowelMode === 'stretch', 'auto-fix switches stretchable decaying source to stretch mode');
  const rebuiltDecay = buildTandokuVoicebank(pDecay, fixedDecay.settings, subset);
  check(!rebuiltDecay.check.issues.some(i => i.code === 'source-not-sustained'), 'stretch mode clears source-not-sustained warning when tail >= 80 ms');

  const pClick = prepareTandoku(clickSource(), undefined, settings);
  const clickBank2 = buildTandokuVoicebank(pClick, settings, subset);
  const fixedClick = computeVoicebankAutoFix(clickBank2.check, settings, pClick);
  check(!fixedClick.summary.stretchEnabled, 'tiny 10 ms click (tail < 80 ms) is not switched to stretch mode');

  // 4. source-unpitched is never auto-guessed
  const unpitchedSrc: MonoSource = (() => {
    const x = new Float32Array(Math.round(SR * 0.6));
    let s = 42;
    for (let i = 0; i < x.length; i++) x[i] = (((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1) * 0.2;
    return { samples: x, sampleRate: SR };
  })();
  const pHiss = prepareTandoku(unpitchedSrc, undefined, settings);
  const hissBank = buildTandokuVoicebank(pHiss, settings, subset);
  const fixedHiss = computeVoicebankAutoFix(hissBank.check, settings, pHiss);
  check(hissBank.check.issues.some(i => i.code === 'source-unpitched') && fixedHiss.settings.sourceHz === settings.sourceHz, 'source-unpitched is left for the user rather than guessed');
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall M2 voicebank checks passed');
