/**
 * M6 engine: English ARPAsing voicebank (with mandatory CC clusters) + unified Language/Format Adapters
 * + multi-vowel Source Manager integration.
 */
import {
  DEFAULT_TANDOKU_SETTINGS,
  ENGLISH_CC_CLUSTERS,
  ENGLISH_CODA_CONSONANTS,
  ENGLISH_ONSET_CONSONANTS,
  ENGLISH_PREVIEW_ENTRIES,
  ENGLISH_VOWEL_LIST,
  arpasingReclist,
  arpasingRequiredAliases,
  buildArpasingVoicebank,
  buildArpasingVoicebankAsync,
  buildVoicebankUnifiedAsync,
  detectFundamentalPitch,
  getLanguageAdapter,
  otoProblems,
  prepareTandoku,
  renderTandokuEntry,
  spectrumDistance,
  spectrumFeatures,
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

function brightSource(f0 = 330, gain = 0.05): MonoSource {
  const n = Math.round(SR * 1.3);
  const x = new Float32Array(n);
  const start = Math.round(SR * 0.15);
  for (let i = start; i < n; i++) {
    const t = (i - start) / SR;
    let v = 0;
    for (let k = 1; k <= 18; k++) v += Math.sin(2 * Math.PI * f0 * k * t) / Math.pow(k, 0.45);
    x[i] = v * gain;
  }
  return { samples: x, sampleRate: SR };
}

async function main(): Promise<void> {
  const cup = cupSource();
  const bright = brightSource(330, 0.05);
  const settings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'test-en-arpasing', level: 3 };

  console.log('english phoneme inventory and language adapters');
  {
    const ja = getLanguageAdapter('ja');
    const ko = getLanguageAdapter('ko');
    const en = getLanguageAdapter('en');
    check(ja.vowels.length === 5 && ko.vowels.length === 7 && en.vowels.length === 16, `adapter vowel counts: ja=${ja.vowels.length}, ko=${ko.vowels.length}, en=${en.vowels.length}`);
    check(en.supportedFormats.includes('arpasing') && en.defaultFormat === 'arpasing', 'English adapter supports ARPAsing');
    check(ENGLISH_ONSET_CONSONANTS.length === 25 && ENGLISH_CODA_CONSONANTS.length === 23, `English consonants: ${ENGLISH_ONSET_CONSONANTS.length} onsets, ${ENGLISH_CODA_CONSONANTS.length} codas`);
    check(ENGLISH_CC_CLUSTERS.length >= 120, `mandatory CC cluster inventory has ${ENGLISH_CC_CLUSTERS.length} clusters`);

    const st5: TandokuSettings = { ...settings, level: 5 };
    const p5 = prepareTandoku(cup, undefined, st5);
    const vowelFeat = (alias: string, fromMs: number, toMs: number) => {
      const e = ENGLISH_PREVIEW_ENTRIES.find(x => x.alias === alias)!;
      const r = renderTandokuEntry(p5, e, st5);
      const v = r.phonemes.find(ph => ph.kind === 'vowel')!;
      return spectrumFeatures(r.samples.subarray(v.start + Math.round(fromMs * 44.1), v.start + Math.round(toMs * 44.1)), 44100);
    };
    const cardinal = ['aa', 'ae', 'eh', 'iy', 'uw', 'er'];
    const feats = Object.fromEntries(cardinal.map(v => [v, vowelFeat(v, 180, 340)]));
    let closest: [string, number] = ['', Infinity];
    for (let i = 0; i < cardinal.length; i++) {
      for (let j = i + 1; j < cardinal.length; j++) {
        const d = spectrumDistance(feats[cardinal[i]], feats[cardinal[j]]);
        if (d < closest[1]) closest = [`${cardinal[i]}/${cardinal[j]}`, d];
      }
    }
    check(closest[1] > 4, `cardinal English vowels stay distinct (closest ${closest[0]} ${closest[1].toFixed(1)})`);

    // Diphthong ay glides from aa toward ih
    const ihRef = vowelFeat('ih', 180, 340);
    const ayEarly = vowelFeat('ay', 60, 140);
    const ayLate = vowelFeat('ay', 360, 440);
    check(
      spectrumDistance(ayEarly, feats.aa) < spectrumDistance(ayEarly, ihRef)
      && spectrumDistance(ayLate, ihRef) < spectrumDistance(ayLate, feats.aa),
      `diphthong ay glides aa -> ih (early ${spectrumDistance(ayEarly, feats.aa).toFixed(1)} vs ${spectrumDistance(ayEarly, ihRef).toFixed(1)}; late ${spectrumDistance(ayLate, ihRef).toFixed(1)} vs ${spectrumDistance(ayLate, feats.aa).toFixed(1)})`,
    );

    // Every preview cell renders cleanly without NaN
    const previewOk = ENGLISH_PREVIEW_ENTRIES.every(e => renderTandokuEntry(p5, e, st5).samples.every(Number.isFinite));
    check(previewOk, `all ${ENGLISH_PREVIEW_ENTRIES.length} English preview grid entries render cleanly`);
  }

  console.log('arpasing reclist and full build (including mandatory CC clusters)');
  const reclist = arpasingReclist();
  const required = arpasingRequiredAliases();
  const prepared = prepareTandoku(cup, undefined, settings);
  const t0 = Date.now();
  const bank = buildArpasingVoicebank(prepared, settings, reclist);
  const buildMs = Date.now() - t0;
  {
    const ccLines = reclist.filter(l => l.kind === 'cc');
    check(reclist.length > 80 && ccLines.length >= 20, `${reclist.length} recording lines (${ccLines.length} CC cluster lines)`);
    check(reclist.every(l => /^[a-z0-9_]+$/.test(l.name)) && new Set(reclist.map(l => l.name)).size === reclist.length, 'recording line stems are unique ASCII');
    check(buildMs < 60000, `built full ARPAsing bank in ${buildMs} ms`);

    const aliases = bank.oto.map(o => o.alias);
    const aliasSet = new Set(aliases);
    check(aliasSet.size === aliases.length, `all ${aliases.length} oto.ini aliases are unique`);
    const missing = required.filter(a => !aliasSet.has(a));
    check(missing.length === 0, `every required alias present (${required.length} required, ${missing.slice(0, 5).join(', ') || 'none missing'})`);

    const ccAliases = ENGLISH_CC_CLUSTERS.map(([a, b]) => `${a} ${b}`);
    const missingCc = ccAliases.filter(a => !aliasSet.has(a));
    check(missingCc.length === 0, `all ${ccAliases.length} mandatory CC clusters present (e.g. s t, p l, n t, r k, k t)`);

    const fileMs = new Map(bank.lines.map(l => [`${l.line.name}.wav`, (l.samples.length / 44100) * 1000]));
    const badOto = bank.oto.filter(o => otoProblems(o, fileMs.get(o.filename)!).length > 0);
    check(badOto.length === 0, `every oto entry passes otoProblems (${badOto.slice(0, 3).map(o => o.alias).join(', ') || 'none bad'})`);

    const errors = bank.check.issues.filter(i => i.severity === 'error');
    const seams = bank.check.issues.filter(i => i.code === 'seam');
    check(errors.length === 0, `음원 점검: 0 errors (${errors.slice(0, 3).map(i => `${i.alias}: ${i.message}`).join('; ') || 'clean'})`);
    check(seams.length === 0, `음원 점검: 0 seam warnings (${seams.slice(0, 5).map(i => `${i.alias}: ${i.message}`).join('; ') || 'none'})`);

    const wavs = bank.files.filter(f => f.path.endsWith('.wav'));
    const frqs = bank.files.filter(f => f.path.endsWith('.frq'));
    check(wavs.length === reclist.length && frqs.length === reclist.length, `${wavs.length} wav + ${frqs.length} frq files`);
    const yaml = new TextDecoder().decode(bank.files.find(f => f.path === 'character.yaml')!.bytes);
    check(yaml.includes('OpenUtau.Plugin.Builtin.ArpasingPhonemizer') && yaml.includes('text_file_encoding: utf-8'), 'character.yaml configures ArpasingPhonemizer + UTF-8');
    const reclistTxt = new TextDecoder().decode(bank.files.find(f => f.path === 'reclist.txt')!.bytes);
    check(reclistTxt.split('\r\n').filter(Boolean).length === reclist.length && reclistTxt.includes('arpa_cc_001\t'), 'reclist.txt includes all CV/VV/CC lines');
  }

  console.log('arpasing async build, cancellation, per-line reroll & unified adapter');
  {
    const slice = reclist.slice(0, 6);
    const signal = { cancelled: false };
    const cancelled = await buildArpasingVoicebankAsync(prepared, settings, {
      reclist: slice,
      signal,
      onProgress: () => { signal.cancelled = true; },
    });
    check(cancelled === null, 'cancelled async build returns null');

    const a = await buildArpasingVoicebankAsync(prepared, settings, { reclist: slice });
    const b = await buildArpasingVoicebankAsync(prepared, { ...settings, lineSeeds: { [slice[1].name]: 987654 } }, { reclist: slice });
    const same = (x: Float32Array, y: Float32Array) => x.length === y.length && x.every((v, i) => Math.abs(v / a!.gain - y[i] / b!.gain) < 1e-6);
    check(same(a!.lines[0].samples, b!.lines[0].samples) && !same(a!.lines[1].samples, b!.lines[1].samples), 'per-line reroll changes only the target line');

    const unified = await buildVoicebankUnifiedAsync({
      prepared,
      settings,
      language: 'en',
      format: 'arpasing',
    });
    check(!!unified && unified.check.errors === 0 && unified.lines.length === reclist.length, `unified format adapter builds ARPAsing (${unified?.lines.length} lines, ${unified?.check.errors} errors)`);
  }

  console.log('arpasing with per-vowel custom WAV sources');
  {
    const stMulti: TandokuSettings = { ...settings, level: 2 };
    const singleP = prepareTandoku(cup, undefined, stMulti);
    const multiP = prepareTandoku(cup, undefined, stMulti, { iy: bright, ae: bright });

    const iySingle = renderTandokuEntry(singleP, ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'iy')!, stMulti);
    const iyMulti = renderTandokuEntry(multiP, ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'iy')!, stMulti);
    const aaSingle = renderTandokuEntry(singleP, ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'aa')!, stMulti);
    const aaMulti = renderTandokuEntry(multiP, ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'aa')!, stMulti);
    const midOf = (r: typeof iySingle) => {
      const v = r.phonemes.find(ph => ph.kind === 'vowel')!;
      return r.samples.subarray(v.start + Math.round(0.15 * 44100), v.start + Math.round(0.38 * 44100));
    };
    check(aaSingle.samples.every((v, i) => v === aaMulti.samples[i]), 'unassigned English vowel (aa) uses default source identically');
    const c0 = spectrumFeatures(midOf(iySingle), 44100).centroidHz;
    const c1 = spectrumFeatures(midOf(iyMulti), 44100).centroidHz;
    check(c1 > c0 * 1.2, `custom iy source changes iy timbre (centroid ${c0.toFixed(0)} -> ${c1.toFixed(0)} Hz)`);
    const f0 = detectFundamentalPitch(midOf(iyMulti), 44100);
    check(f0 !== null && Math.abs(f0 - stMulti.targetHz) / stMulti.targetHz < 0.03, `custom iy source matches target pitch (${f0?.toFixed(1)} Hz)`);

    const multiBank = buildArpasingVoicebank(multiP, stMulti, reclist);
    const seams = multiBank.check.issues.filter(i => i.code === 'seam');
    check(multiBank.check.errors === 0 && seams.length === 0, `multi-vowel ARPAsing bank: ${multiBank.check.errors} errors, ${seams.length} seam warnings`);
  }

  console.log('naturalness sweep (strength 0 and 5)');
  for (const level of [0, 5]) {
    const s = { ...settings, level };
    const b = buildArpasingVoicebank(prepareTandoku(cup, undefined, s), s, reclist);
    const seams = b.check.issues.filter(i => i.code === 'seam');
    check(b.check.errors === 0 && seams.length <= 2, `strength ${level}: ${b.check.errors} errors, ${seams.length} seam warnings${seams.length ? ` (${seams.slice(0, 4).map(i => i.alias).join(', ')})` : ''}`);
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall M6 ARPAsing checks passed');
}

void main();
