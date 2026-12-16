/**
 * M7 extended verification:
 * 1. Per-consonant individual WAV sources across Japanese, Korean, and English ARPAsing (including sonorants)
 * 2. Per-vowel manual source pitch overrides (`settings.vowelSourceHz`)
 * 3. English Vocal Tract tab direct editing (`ENGLISH_TRACT_SET`, `englishVowelTracts`, per-cell `tract`, live loop)
 * 4. ARPAsing preview cell override propagation (consonant length/gain/spec into recording lines)
 * 5. ARPAsing zero-seam-warning check at strength 5 (including diphthongs ey/ow)
 */
import {
  DEFAULT_TANDOKU_SETTINGS,
  ENGLISH_PREVIEW_ENTRIES,
  ENGLISH_TRACT_SET,
  ENGLISH_VOWEL_FORMANTS,
  ENGLISH_VOWEL_LIST,
  ENGLISH_VOWEL_SHAPES,
  JAPANESE_TANDOKU,
  KOREAN_TANDOKU,
  TRACT_VOWEL_PRESETS,
  arpasingReclist,
  buildArpasingVoicebank,
  buildTandokuVoicebank,
  defaultCellTract,
  detectFundamentalPitch,
  getLanguageAdapter,
  listCustomConsonantSourceKeys,
  prepareTandoku,
  renderArpasingLine,
  renderLiveTractVowel,
  renderTandokuEntry,
  resolveConsonantNoise,
  resolveConsonantSourceId,
  spectrumDistance,
  spectrumFeatures,
  tractVowelFormants,
  validateExtraVowelSources,
  type CellTract,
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

/** High-frequency metallic hiss for consonant texture distinction. */
function metallicHiss(): MonoSource {
  const n = Math.round(SR * 0.6);
  const x = new Float32Array(n);
  let seed = 41;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    seed = (seed * 16807) % 2147483647;
    const white = (seed / 2147483647) * 2 - 1;
    // Differentiate to strongly emphasize highs (> 5 kHz)
    x[i] = (white - prev) * 0.25;
    prev = white;
  }
  return { samples: x, sampleRate: SR };
}

/** Unpitched filtered noise for testing manual vowelSourceHz pitch override. */
function unpitchedHiss(): MonoSource {
  const n = Math.round(SR * 1.2);
  const x = new Float32Array(n);
  let seed = 11;
  let lp = 0;
  for (let i = Math.round(SR * 0.1); i < n; i++) {
    seed = (seed * 16807) % 2147483647;
    const white = (seed / 2147483647) * 2 - 1;
    lp = lp * 0.9 + 0.1 * white;
    x[i] = lp * 0.8;
  }
  return { samples: x, sampleRate: SR };
}

async function main(): Promise<void> {
  const cup = cupSource();
  const hiss = metallicHiss();
  const rumble = unpitchedHiss();
  const settings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'test-m7', level: 3 };

  console.log('1. per-consonant individual WAV sources (ja, ko, en + sonorants)');
  {
    const mapping = { defaultVowelSourceId: 'v0', vowelSources: {}, consonantSourceId: 'c-default', consonantSources: { s: 'c-s', k: null } };
    check(resolveConsonantSourceId(mapping, 's') === 'c-s' && resolveConsonantSourceId(mapping, 'k') === 'c-default', 'resolveConsonantSourceId prefers specific over default');
    check(getLanguageAdapter('ja').consonants.length === 20 && getLanguageAdapter('ko').consonants.length === 18 && getLanguageAdapter('en').consonants.length === 26, 'all three language adapters expose consonant inventories');

    const pPlain = prepareTandoku(cup, undefined, settings);
    const pCustom = prepareTandoku(cup, undefined, settings, undefined, { s: hiss, sh: hiss, 'ㅅ': hiss, n: hiss });
    check(listCustomConsonantSourceKeys(pCustom).length === 4, 'lists assigned custom consonant keys');
    check(resolveConsonantNoise(pCustom, 's') === resolveConsonantNoise(pCustom, 'sh'), 'shared consonant WAV buffer is deduplicated');
    check(resolveConsonantNoise(pCustom, 'k') === undefined, 'unassigned consonant falls back to default (undefined)');

    const consCentroid = (p: typeof pPlain, entry: typeof JAPANESE_TANDOKU[number]) => {
      const r = renderTandokuEntry(p, entry, settings);
      const c = r.phonemes.find(ph => ph.kind === 'consonant')!;
      return { samples: r.samples, hz: spectrumFeatures(r.samples.subarray(c.start, c.end), 44100).centroidHz };
    };
    const sa = JAPANESE_TANDOKU.find(e => e.alias === 'さ')!;
    const ka = JAPANESE_TANDOKU.find(e => e.alias === 'か')!;
    const na = JAPANESE_TANDOKU.find(e => e.alias === 'な')!;
    const sa0 = consCentroid(pPlain, sa);
    const sa1 = consCentroid(pCustom, sa);
    const ka0 = consCentroid(pPlain, ka);
    const ka1 = consCentroid(pCustom, ka);
    const na0 = consCentroid(pPlain, na);
    const na1 = consCentroid(pCustom, na);
    check(sa1.samples.some((v, i) => v !== sa0.samples[i]) && sa1.hz > sa0.hz, `Japanese custom s source alters さ consonant (${sa0.hz.toFixed(0)} -> ${sa1.hz.toFixed(0)} Hz)`);
    check(ka1.samples.every((v, i) => v === ka0.samples[i]), 'unassigned Japanese consonant (か) is byte-identical');
    check(na1.samples.some((v, i) => v !== na0.samples[i]), 'custom sonorant consonant source (な) alters sonorant excitation');

    // Korean per-consonant source
    const koSa = KOREAN_TANDOKU.find(e => e.alias === 'sa')!;
    const koGa = KOREAN_TANDOKU.find(e => e.alias === 'ga')!;
    const koSa0 = renderTandokuEntry(pPlain, koSa, settings).samples;
    const koSa1 = renderTandokuEntry(pCustom, koSa, settings).samples;
    const koGa0 = renderTandokuEntry(pPlain, koGa, settings).samples;
    const koGa1 = renderTandokuEntry(pCustom, koGa, settings).samples;
    check(
      koSa1.some((v, i) => v !== koSa0[i]) && koGa1.every((v, i) => v === koGa0[i]),
      'Korean custom ㅅ source alters sa without affecting ga',
    );

    // English per-consonant source in preview & ARPAsing line
    const enSh = ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'sh aa')!;
    const enK = ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'k aa')!;
    const enSh0 = renderTandokuEntry(pPlain, enSh, settings).samples;
    const enSh1 = renderTandokuEntry(pCustom, enSh, settings).samples;
    const enK0 = renderTandokuEntry(pPlain, enK, settings).samples;
    const enK1 = renderTandokuEntry(pCustom, enK, settings).samples;
    check(
      enSh1.some((v, i) => v !== enSh0[i]) && enK1.every((v, i) => v === enK0[i]),
      'English custom sh source alters sh aa without affecting k aa',
    );
    const shLine = arpasingReclist().find(l => l.kind === 'cv-vc' && l.tokens[0].kind === 'consonant' && l.tokens[0].id === 'sh')!;
    const rLine0 = renderArpasingLine(pPlain, shLine, settings, 0);
    const rLine1 = renderArpasingLine(pCustom, shLine, settings, 0);
    check(rLine1.samples.some((v, i) => v !== rLine0.samples[i]), 'English custom sh source propagates into ARPAsing recording lines');

    const jaBank = buildTandokuVoicebank(pCustom, settings);
    check(jaBank.check.errors === 0, `bank with per-consonant sources checks clean (${jaBank.check.errors} errors)`);
  }

  console.log('2. per-vowel manual source pitch override (vowelSourceHz)');
  {
    const autoP = prepareTandoku(cup, undefined, settings, { i: rumble });
    const autoIssues = validateExtraVowelSources(autoP);
    check(autoP.vowelSources!.i.detectedF0 === null && autoIssues.some(i => i.code === 'source-unpitched' && i.message.includes('[i]')), 'unpitched custom vowel source [i] is flagged when auto');

    const manualSt: TandokuSettings = { ...settings, vowelSourceHz: { i: 196 } };
    const manualP = prepareTandoku(cup, undefined, manualSt, { i: rumble });
    const manualIssues = validateExtraVowelSources(manualP);
    check(
      manualP.vowelSources!.i.detectedF0 === null
      && manualP.vowelSources!.i.analysis.f0 === 196
      && !manualIssues.some(i => i.code === 'source-unpitched'),
      'manual vowelSourceHz[i]=196 sets analysis pitch and clears unpitched warning while preserving detectedF0=null',
    );

    // Relabeling a pitched 220 Hz cup as 110 Hz on vowel 'i' only shifts 'i' up an octave (~523 Hz), leaving 'a' at ~261.6 Hz.
    const relabelSt: TandokuSettings = { ...settings, level: 0, vowelSourceHz: { i: 110 } };
    const relabelP = prepareTandoku(cup, undefined, relabelSt, { i: cup });
    const pitchOf = (alias: string) => {
      const r = renderTandokuEntry(relabelP, JAPANESE_TANDOKU.find(e => e.alias === alias)!, relabelSt);
      const v = r.phonemes.find(ph => ph.kind === 'vowel')!;
      const mid = Math.round((v.start + v.end) / 2);
      return detectFundamentalPitch(r.samples.subarray(mid - 2205, mid + 2205), 44100);
    };
    const fA = pitchOf('あ');
    const fI = pitchOf('い');
    check(
      fA !== null && Math.abs(fA - settings.targetHz) / settings.targetHz < 0.04
      && fI !== null && Math.abs(fI - settings.targetHz * 2) / (settings.targetHz * 2) < 0.05,
      `per-vowel manual pitch relabels only i (${fA?.toFixed(0)} Hz for あ, ${fI?.toFixed(0)} Hz for い)`,
    );
  }

  console.log('3. English direct editing in the Vocal Tract tab');
  {
    const maxErr = Math.max(
      ...ENGLISH_VOWEL_LIST.map(v => {
        const f = tractVowelFormants(ENGLISH_VOWEL_SHAPES[v.id], 1, ENGLISH_VOWEL_FORMANTS[v.id], ENGLISH_TRACT_SET);
        const t = ENGLISH_VOWEL_FORMANTS[v.id];
        return Math.max(Math.abs(f.f1 - t.f1), Math.abs(f.f2 - t.f2), Math.abs(f.f3 - t.f3));
      }),
    );
    check(maxErr < 0.5, `all 16 English tract presets calibrate to exact F1-F3 (max error ${maxErr.toFixed(3)} Hz)`);

    const st5: TandokuSettings = { ...settings, level: 5 };
    const p5 = prepareTandoku(cup, undefined, st5);
    const aaEntry = ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'aa')!;
    const iyEntry = ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'iy')!;
    const paaEntry = ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'p aa')!;
    const plainAa = renderTandokuEntry(p5, aaEntry, st5);
    const untouchedAa = renderTandokuEntry(p5, aaEntry, { ...st5, englishVowelTracts: { aa: defaultCellTract('aa', ENGLISH_TRACT_SET) } });
    let maxDiff = 0;
    for (let i = 0; i < plainAa.samples.length; i++) maxDiff = Math.max(maxDiff, Math.abs(plainAa.samples[i] - untouchedAa.samples[i]));
    check(maxDiff < 1e-3, `untouched English tract renders identically to plain cell (max diff ${maxDiff.toExponential(1)})`);

    // Bank-wide English vowel tract: reshape 'aa' to 'iy's tract shape
    const IY = ENGLISH_VOWEL_SHAPES.iy;
    const aaAsIy: CellTract = defaultCellTract('aa', ENGLISH_TRACT_SET);
    for (const [id, val] of [['tongueX', IY.x], ['tongueY', IY.y], ['lips', IY.lips], ['lipLen', IY.lipLen], ['throat', IY.throat]] as const) {
      aaAsIy.tracks[id] = { points: [{ ms: 0, v: val }], interpolation: 'curve' };
    }
    const shapedSt: TandokuSettings = { ...st5, englishVowelTracts: { aa: aaAsIy } };
    const steadyFeat = (r: ReturnType<typeof renderTandokuEntry>) => {
      const v = r.phonemes.find(ph => ph.kind === 'vowel')!;
      return spectrumFeatures(r.samples.subarray(v.start + Math.round(0.18 * 44100), v.start + Math.round(0.34 * 44100)), 44100);
    };
    const aaRef = steadyFeat(plainAa);
    const iyRef = steadyFeat(renderTandokuEntry(p5, iyEntry, st5));
    const paaShaped = steadyFeat(renderTandokuEntry(p5, paaEntry, shapedSt));
    check(
      spectrumDistance(paaShaped, iyRef) < spectrumDistance(paaShaped, aaRef),
      `bank-wide englishVowelTracts.aa reshapes p aa toward iy (${spectrumDistance(paaShaped, iyRef).toFixed(1)} vs ${spectrumDistance(paaShaped, aaRef).toFixed(1)})`,
    );

    const paaOwn = steadyFeat(renderTandokuEntry(p5, paaEntry, { ...shapedSt, overrides: { 'p aa': { tract: defaultCellTract('aa', ENGLISH_TRACT_SET) } } }));
    check(
      spectrumDistance(paaOwn, aaRef) < spectrumDistance(paaOwn, iyRef),
      `per-cell tract override wins over bank-wide englishVowelTracts (${spectrumDistance(paaOwn, aaRef).toFixed(1)} from aa)`,
    );

    // Live loop in tract tab works seamlessly for English vowels
    const liveLoop = renderLiveTractVowel(p5.vowelSource, 'iy', TRACT_VOWEL_PRESETS.I, 1, { level: 5, rmsDb: st5.vowelRmsDb }, ENGLISH_TRACT_SET);
    check(liveLoop.length === Math.round(0.4 * 44100) && liveLoop.every(Number.isFinite), `renderLiveTractVowel renders clean loop for English (${liveLoop.length} samples)`);

    // ARPAsing bank with edited English vowel tract checks clean with 0 errors and 0 seam warnings
    const shapedBank = buildArpasingVoicebank(p5, shapedSt);
    const shapedSeams = shapedBank.check.issues.filter(i => i.code === 'seam');
    check(shapedBank.check.errors === 0 && shapedSeams.length === 0, `ARPAsing bank with edited englishVowelTracts: ${shapedBank.check.errors} errors, ${shapedSeams.length} seam warnings`);
  }

  console.log('4. ARPAsing override propagation & strength-5 zero-seam verification');
  {
    const st5: TandokuSettings = { ...settings, level: 5 };
    const p5 = prepareTandoku(cup, undefined, st5);
    const reclist = arpasingReclist();
    const sLine = reclist.find(l => l.kind === 'cv-vc' && l.tokens[0].kind === 'consonant' && l.tokens[0].id === 's')!;
    const baseLine = renderArpasingLine(p5, sLine, st5, 0);
    const longLine = renderArpasingLine(p5, sLine, { ...st5, overrides: { 's aa': { consonantScale: 1.6 } } }, 0);
    const firstConsLen = (r: typeof baseLine) => {
      const c = r.phonemes.find(ph => ph.kind === 'consonant')!;
      return c.end - c.start;
    };
    check(firstConsLen(longLine) > firstConsLen(baseLine) * 1.4, `English cell consonantScale override propagates to ARPAsing line (${firstConsLen(baseLine)} -> ${firstConsLen(longLine)} samples)`);

    const full5 = buildArpasingVoicebank(p5, st5, reclist);
    const seams5 = full5.check.issues.filter(i => i.code === 'seam');
    check(full5.check.errors === 0 && seams5.length === 0, `ARPAsing strength 5: ${full5.check.errors} errors, ${seams5.length} seam warnings${seams5.length ? ` (${seams5.map(i => i.alias).join(', ')})` : ''}`);
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall M7 extended checks passed');
}

void main();
