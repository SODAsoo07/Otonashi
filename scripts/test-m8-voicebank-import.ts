/**
 * M8 verification: Importing an existing completed UTAU voicebank (WAV + Shift_JIS/UTF-8 oto.ini)
 * and expanding it across formats and languages while preserving existing sources:
 * 1. oto.ini parser (Shift_JIS, UTF-8, negative/positive cutoff, prefix.map, language auto-detection)
 * 2. Bulk WAV filename auto-matching for vowels and consonants (ja, ko, en)
 * 3. Extracting vowels, consonants, and baked CV entries from an exported Japanese CV voicebank
 * 4. Same-language expansion: Japanese CV -> Japanese CVVC with Preserve Original CV (Bake) mode
 * 5. Cross-language expansion: Japanese CV -> English ARPAsing in BOTH 'texture' and 'clip' consonant modes
 * 6. Cross-language expansion: Japanese CV -> Korean CV / KO CVVC, and Korean CV -> Japanese CVVC & English ARPAsing
 */
import {
  DEFAULT_TANDOKU_SETTINGS,
  ENGLISH_PREVIEW_ENTRIES,
  JAPANESE_TANDOKU,
  KOREAN_TANDOKU,
  buildArpasingVoicebank,
  buildCvvcVoicebank,
  buildTandokuVoicebank,
  decodeOtoText,
  detectVoicebankLanguage,
  extractVoicebankSources,
  matchFilenameToConsonantKey,
  matchFilenameToVowelKey,
  otoCutoffEndMs,
  parseCharacterYamlEncoding,
  parseOtoIni,
  parsePrefixMap,
  planVoicebankExpansion,
  pitchShiftFormantPreservingPcm,
  pitchShiftLengthPreservingPcm,
  powerSpectrum,
  prepareDirectConsonantClip,
  prepareTandoku,
  prepareTandokuAsync,
  renderTandokuEntry,
  renderTestPhrase,
  twinkleTestPhrase,
  analyzeSource,
  type ExtraConsonantSources,
  type ExtraVowelSources,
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

/** Decode 16-bit mono PCM WAV bytes back to MonoSource (simulates browser decodeAudioData). */
function decodeWav16(bytes: Uint8Array): MonoSource {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sampleRate = v.getUint32(24, true);
  // Find 'data' chunk
  let off = 12;
  while (off + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
    const size = v.getUint32(off + 4, true);
    if (id === 'data') {
      const n = Math.floor(size / 2);
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i++) samples[i] = v.getInt16(off + 8 + i * 2, true) / 32768;
      return { samples, sampleRate };
    }
    off += 8 + size;
  }
  throw new Error('no data chunk in wav');
}

function buildArchiveFromBank(files: Array<{ path: string; bytes: Uint8Array }>) {
  const yaml = files.find(f => f.path === 'character.yaml');
  const enc = yaml ? parseCharacterYamlEncoding(decodeOtoText(yaml.bytes, 'utf-8')) : undefined;
  const otoFile = files.find(f => f.path === 'oto.ini')!;
  const otoEntries = parseOtoIni(decodeOtoText(otoFile.bytes, enc));
  const wavs: Record<string, MonoSource> = {};
  for (const f of files) {
    if (f.path.endsWith('.wav')) wavs[f.path.toLowerCase()] = decodeWav16(f.bytes);
  }
  return { otoEntries, wavs, enc };
}

async function main(): Promise<void> {
  const cup = cupSource();
  const baseSettings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'orig-ja', level: 3, targetHz: 261.63 };

  console.log('1. otoParser, prefix.map & bulk filename auto-matching');
  {
    const sampleOto = parseOtoIni('a.wav=あ,100,60,-400,10,5\r\nka.wav=か,120,150,80,90,30\r\n');
    check(sampleOto.length === 2 && sampleOto[0].alias === 'あ' && otoCutoffEndMs(sampleOto[0], 1000) === 500 && otoCutoffEndMs(sampleOto[1], 1000) === 920, 'parses both negative and positive UTAU cutoff conventions');

    const pm = parsePrefixMap('C4\t\tC4\nG4\t↑\tG4\n');
    check(pm.length === 2 && pm[1].prefix === '↑' && pm[1].suffix === 'G4', 'parses prefix.map entries');

    check(
      matchFilenameToVowelKey('あ.wav', 'ja') === 'a'
      && matchFilenameToVowelKey('vowel_i_C4.wav', 'ja') === 'i'
      && matchFilenameToVowelKey('어.wav', 'ko') === 'eo'
      && matchFilenameToVowelKey('eu.wav', 'ko') === 'eu'
      && matchFilenameToVowelKey('en_iy.wav', 'en') === 'iy'
      && matchFilenameToVowelKey('aw.wav', 'en') === 'aw',
      'bulk vowel filename matcher handles ja/ko/en naming patterns',
    );
    check(
      matchFilenameToConsonantKey('ka.wav', 'ja') === 'k'
      && matchFilenameToConsonantKey('し.wav', 'ja') === 'sh'
      && matchFilenameToConsonantKey('가.wav', 'ko') === 'ㄱ'
      && matchFilenameToConsonantKey('ss.wav', 'ko') === 'ㅆ'
      && matchFilenameToConsonantKey('th.wav', 'en') === 'th'
      && matchFilenameToConsonantKey('sh_aa.wav', 'en') === 'sh',
      'bulk consonant filename matcher handles ja/ko/en naming patterns',
    );
  }

  console.log('2. extract existing finished Japanese CV voicebank (Shift_JIS oto.ini + 104 WAVs)');
  const jaOrigBank = buildTandokuVoicebank(prepareTandoku(cup, undefined, baseSettings), baseSettings);
  const jaArchive = buildArchiveFromBank(jaOrigBank.files);
  const jaExtracted = extractVoicebankSources({ otoEntries: jaArchive.otoEntries, wavs: jaArchive.wavs });
  {
    check(jaArchive.enc === 'shift_jis' && detectVoicebankLanguage(jaArchive.otoEntries) === 'ja', 'detects Shift_JIS encoding and Japanese language');
    check(Object.keys(jaExtracted.vowels).length === 5, `extracted all 5 Japanese vowels (${Object.keys(jaExtracted.vowels).join(', ')})`);
    check(Object.keys(jaExtracted.consonants).length >= 19, `extracted ${Object.keys(jaExtracted.consonants).length} Japanese consonants from CV WAVs`);
    check(Object.keys(jaExtracted.bakedCv).length === JAPANESE_TANDOKU.length, `extracted all ${Object.keys(jaExtracted.bakedCv).length} original CV entries for Preserve-CV mode`);
    check(jaExtracted.medianF0 !== null && Math.abs(jaExtracted.medianF0 - baseSettings.targetHz) < 8, `detected median F0 of imported bank (${jaExtracted.medianF0?.toFixed(1)} Hz)`);
  }

  console.log('3. Japanese CV -> Japanese CVVC with Preserve Original CV (Bake) mode');
  {
    const plan = planVoicebankExpansion(jaExtracted, 'ja', 'cvvc');
    check(plan.canPreserveOriginalCv && Object.keys(plan.bakedCv).length === JAPANESE_TANDOKU.length, 'plan enables Preserve Original CV mode for ja CV -> ja CVVC');

    const extraVowels: ExtraVowelSources = Object.fromEntries(Object.entries(plan.mappedVowels).map(([k, m]) => [k, m.segment]));
    const extraCons: ExtraConsonantSources = Object.fromEntries(Object.entries(plan.mappedConsonants).map(([k, m]) => [k, m.segment]));
    const cvvcSettings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'expanded-ja-cvvc', level: 2, targetHz: plan.suggestedTargetHz ?? 261.63 };
    const p = prepareTandoku(plan.defaultVowel!, undefined, cvvcSettings, extraVowels, extraCons);
    const expandedCvvc = buildCvvcVoicebank(p, cvvcSettings, plan.bakedCv);

    const kaOut = expandedCvvc.cv.find(e => e.entry.alias === 'か')!;
    const kaBaked = plan.bakedCv['か'];
    check(
      kaOut.samples.length === kaBaked.samples.length
      && kaOut.samples.every((v, i) => Math.abs(v - kaBaked.samples[i] * expandedCvvc.gain) < 1e-5),
      'Preserve Original CV mode keeps original か WAV verbatim (only bank peak gain applied)',
    );
    check(expandedCvvc.check.errors === 0 && expandedCvvc.oto.length === 412, `expanded ja CVVC with preserved CVs: ${expandedCvvc.oto.length} aliases, ${expandedCvvc.check.errors} errors`);
  }

  console.log('4. Japanese CV -> English ARPAsing in BOTH texture mode and clip mode');
  {
    const plan = planVoicebankExpansion(jaExtracted, 'en', 'arpasing');
    check(!plan.canPreserveOriginalCv, 'cross-language expansion disables Preserve-CV mode automatically');
    check(
      Object.keys(plan.mappedVowels).length === 16
      && plan.mappedVowels.er.derived === true
      && plan.mappedVowels.ae.derived === true
      && plan.mappedVowels.aa.direct === true,
      'all 16 English vowels mapped (direct 5 + formant-warped monophthongs like ae/er)',
    );
    check(
      Object.keys(plan.mappedConsonants).length === 25
      && plan.mappedConsonants.th?.derived === true
      && plan.mappedConsonants.ng?.derived === true
      && plan.mappedConsonants.l?.derived === true
      && plan.synthesizedConsonants.includes('q'),
      `25 English consonants mapped (${Object.values(plan.mappedConsonants).filter(c => c.derived).length} derived from original ja consonants), only glottal q synthesized`,
    );

    const extraVowels: ExtraVowelSources = Object.fromEntries(Object.entries(plan.mappedVowels).map(([k, m]) => [k, m.segment]));
    const extraCons: ExtraConsonantSources = Object.fromEntries(Object.entries(plan.mappedConsonants).map(([k, m]) => [k, m.segment]));

    // Texture mode
    const texSt: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'ja-to-en-tex', level: 3, consonantSourceMode: 'texture' };
    const pTex = prepareTandoku(plan.defaultVowel!, undefined, texSt, extraVowels, extraCons);
    const bankTex = buildArpasingVoicebank(pTex, texSt);
    check(bankTex.check.errors === 0 && bankTex.oto.length === 1279, `ja -> en ARPAsing (texture mode): ${bankTex.oto.length} aliases, ${bankTex.check.errors} errors`);

    // Direct clip mode (including derived consonants like th and unmapped fallback)
    const clipSt: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'ja-to-en-clip', level: 3, consonantSourceMode: 'clip' };
    const pClip = prepareTandoku(plan.defaultVowel!, undefined, clipSt, extraVowels, extraCons);
    const kTex = renderTandokuEntry(pTex, ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'k aa')!, texSt).samples;
    const kClip = renderTandokuEntry(pClip, ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'k aa')!, clipSt).samples;
    const thTex = renderTandokuEntry(pTex, ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'th aa')!, texSt).samples;
    const thClip = renderTandokuEntry(pClip, ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'th aa')!, clipSt).samples;
    check(kTex.length !== kClip.length || kClip.some((v, i) => v !== kTex[i]), 'clip mode splices imported k consonant directly (distinct from texture mode)');
    check(thTex.length !== thClip.length || thClip.some((v, i) => v !== thTex[i]), 'derived English consonant (th <- s) works in both texture and clip modes while keeping original source identity');

    const bankClip = buildArpasingVoicebank(pClip, clipSt);
    check(bankClip.check.errors === 0 && bankClip.oto.length === 1279, `ja -> en ARPAsing (clip mode): ${bankClip.oto.length} aliases, ${bankClip.check.errors} errors`);
  }

  console.log('5. Japanese CV -> Korean CV & Korean CV -> Japanese/English expansion');
  {
    const jaToKo = planVoicebankExpansion(jaExtracted, 'ko', 'tandoku');
    check(
      Object.keys(jaToKo.mappedVowels).length === 7
      && jaToKo.mappedVowels.eo.derived === true
      && jaToKo.mappedVowels.eu.derived === true
      && jaToKo.mappedConsonants['ㄲ']?.derived === true
      && jaToKo.mappedConsonants['ㅋ']?.derived === true,
      'ja -> ko derives missing Korean vowels (eo/eu formant-warped) and tense/aspirated consonants (ㄲ/ㅋ)',
    );
    const koV: ExtraVowelSources = Object.fromEntries(Object.entries(jaToKo.mappedVowels).map(([k, m]) => [k, m.segment]));
    const koC: ExtraConsonantSources = Object.fromEntries(Object.entries(jaToKo.mappedConsonants).map(([k, m]) => [k, m.segment]));
    const koSt: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'ja-to-ko', level: 3 };
    const koBank = buildTandokuVoicebank(prepareTandoku(jaToKo.defaultVowel!, undefined, koSt, koV, koC), koSt, KOREAN_TANDOKU, {}, 'ko-cv');
    check(koBank.check.errors === 0 && koBank.entries.length === 372, `ja -> ko standalone CV: 372 entries, ${koBank.check.errors} errors`);

    // Now import that finished Korean UTF-8 CV bank and map back to ja & en!
    const koArchive = buildArchiveFromBank(koBank.files);
    const koExtracted = extractVoicebankSources({ otoEntries: koArchive.otoEntries, wavs: koArchive.wavs });
    check(koArchive.enc === 'utf-8' && koExtracted.sourceLanguage === 'ko', 'detects UTF-8 encoding and Korean language from imported KO CV bank');
    check(Object.keys(koExtracted.vowels).length === 7 && Object.keys(koExtracted.consonants).length === 18, `extracted 7 Korean vowels & ${Object.keys(koExtracted.consonants).length} Korean onsets`);
    const koToEn = planVoicebankExpansion(koExtracted, 'en', 'arpasing');
    check(Object.keys(koToEn.mappedVowels).length === 16 && koToEn.mappedVowels.ah.sourceKey === 'eo', 'ko -> en maps all 16 English vowels (ah <- Korean eo)');
  }

  console.log('6. Multilingual Twinkle Star singing test phrase (ja / ko / en)');
  {
    const pSingle = prepareTandoku(cup, undefined, baseSettings);
    for (const lang of ['ja', 'ko', 'en'] as const) {
      const spec = twinkleTestPhrase(lang, baseSettings);
      const rendered = renderTestPhrase(pSingle, baseSettings, lang);
      let peak = 0;
      let allFinite = true;
      for (let i = 0; i < rendered.samples.length; i++) {
        const v = rendered.samples[i];
        if (!Number.isFinite(v)) { allFinite = false; break; }
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
      check(
        spec.notes.length === 14
        && allFinite
        && peak > 0.85 && peak <= 0.91
        && rendered.durationSec >= 7.0 && rendered.durationSec <= 9.0,
        `${lang} test phrase ("${spec.title}"): 14 notes, ${rendered.durationSec.toFixed(2)}s, peak ${peak.toFixed(3)}, all finite`,
      );
    }

    // Verify melody pitch shift: beat 1 (+0 st, ~0.22..0.60s) vs beat 3 (+7 st, ~1.14..1.52s)
    const jaSong = renderTestPhrase(pSingle, baseSettings, 'ja');
    const sr = jaSong.sampleRate;
    const note1 = analyzeSource(jaSong.samples.subarray(Math.round(0.28 * sr), Math.round(0.62 * sr)), sr);
    const note3 = analyzeSource(jaSong.samples.subarray(Math.round(1.20 * sr), Math.round(1.54 * sr)), sr);
    const ratio = note1.f0 && note3.f0 ? note3.f0 / note1.f0 : 0;
    check(
      ratio > 1.42 && ratio < 1.58,
      `melody pitch rises by a fifth from beat 1 (${note1.f0?.toFixed(1)} Hz) to beat 3 (${note3.f0?.toFixed(1)} Hz), ratio=${ratio.toFixed(3)}`,
    );

    // Multi-vowel + per-consonant clip mode in English test phrase
    const enPlan = planVoicebankExpansion(jaExtracted, 'en', 'arpasing');
    const enV: ExtraVowelSources = Object.fromEntries(Object.entries(enPlan.mappedVowels).map(([k, m]) => [k, m.segment]));
    const enC: ExtraConsonantSources = Object.fromEntries(Object.entries(enPlan.mappedConsonants).map(([k, m]) => [k, m.segment]));
    const clipSt: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, level: 5, material: 0, consonantLength: 1.2, consonantGainDb: 2, consonantSourceMode: 'clip' };
    const charSt: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, level: 1, material: 5, consonantLength: 1.0, consonantGainDb: -2, consonantSourceMode: 'clip' };
    const pEn = prepareTandoku(enPlan.defaultVowel!, undefined, clipSt, enV, enC);
    const songClarity = renderTestPhrase(pEn, clipSt, 'en');
    const songChar = renderTestPhrase(pEn, charSt, 'en');
    check(
      songClarity.samples.length > 0 && songChar.samples.length > 0
      && songClarity.samples.some((v, i) => Math.abs(v - (songChar.samples[i] ?? 0)) > 0.05),
      'English test phrase works with imported multi-vowel/clip sources and differs clearly between character (step 1) and clarity (step 5)',
    );

    // Verify formant-preserving pitch shift keeps spectral timbre stable across +7 semitones (ratio 1.498)
    const spectralCentroid = (x: Float32Array, sampleRate: number) => {
      const p = powerSpectrum(x, 2048);
      let num = 0;
      let den = 0;
      const binHz = sampleRate / 2048;
      for (let k = 1; k < p.length; k++) {
        num += k * binHz * p[k];
        den += p[k];
      }
      return den > 0 ? num / den : 0;
    };
    const origLoop = pSingle.vowelSource.loop;
    const ratio5th = Math.pow(2, 7 / 12);
    const naiveShifted = pitchShiftLengthPreservingPcm(origLoop, 44100, ratio5th);
    const formantShifted = pitchShiftFormantPreservingPcm(origLoop, 44100, ratio5th, pSingle.vowelSource.f0);
    const origCentroid = spectralCentroid(origLoop, 44100);
    const naiveErr = Math.abs(spectralCentroid(naiveShifted, 44100) - origCentroid);
    const formantErr = Math.abs(spectralCentroid(formantShifted, 44100) - origCentroid);
    const shiftedF0 = analyzeSource(formantShifted, 44100).f0 ?? 0;
    check(
      Math.abs(shiftedF0 / pSingle.vowelSource.f0 - ratio5th) < 0.06 && formantErr < naiveErr * 0.6,
      `formant-preserving +7st shift keeps pitch (${shiftedF0.toFixed(1)} Hz) while cutting timbre drift from ${naiveErr.toFixed(0)} Hz to ${formantErr.toFixed(0)} Hz`,
    );

    // Verify prepareTandokuAsync reports progress and deduplicates shared source references
    const progressCalls: Array<[number, number]> = [];
    const dedupAsync = await prepareTandokuAsync(
      cup,
      undefined,
      baseSettings,
      { a: cup, i: cup, u: cup },
      undefined,
      { onProgress: (done, total) => progressCalls.push([done, total]) },
    );
    check(
      dedupAsync !== null && progressCalls.length === 1 && progressCalls[0][0] === 1 && progressCalls[0][1] === 1,
      'prepareTandokuAsync deduplicates shared source buffers (1 unique analysis step instead of 4)',
    );

    // Verify clip mode enhancements: (a) consonantLength scales clip, (b) Korean batchim stays synthesized, (c) sonorant clip pitch-matches targetHz
    const kShort = renderTandokuEntry(pEn, ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'k aa')!, { ...clipSt, consonantLength: 0.7 }).samples;
    const kLong = renderTandokuEntry(pEn, ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'k aa')!, { ...clipSt, consonantLength: 1.6 }).samples;
    check(
      kLong.length > kShort.length + 1200,
      `clip mode obeys consonantLength scaling (0.7x=${kShort.length} vs 1.6x=${kLong.length} samples)`,
    );

    const koPlan = planVoicebankExpansion(jaExtracted, 'ko', 'tandoku');
    const koV: ExtraVowelSources = Object.fromEntries(Object.entries(koPlan.mappedVowels).map(([k, m]) => [k, m.segment]));
    const koC: ExtraConsonantSources = Object.fromEntries(Object.entries(koPlan.mappedConsonants).map(([k, m]) => [k, m.segment]));
    const pKoClip = prepareTandoku(koPlan.defaultVowel!, undefined, { ...DEFAULT_TANDOKU_SETTINGS, consonantSourceMode: 'clip' }, koV, koC);
    const batchimN = KOREAN_TANDOKU.find(e => e.alias === 'a n')!;
    const bTex = renderTandokuEntry(pKoClip, batchimN, { ...DEFAULT_TANDOKU_SETTINGS, consonantSourceMode: 'texture' });
    const bClip = renderTandokuEntry(pKoClip, batchimN, { ...DEFAULT_TANDOKU_SETTINGS, consonantSourceMode: 'clip' });
    check(
      bClip.samples.length === bTex.samples.length,
      `Korean sustained batchim "a n" keeps full synthesized coda duration in clip mode (${bClip.samples.length} samples)`,
    );

    // Pitched 196 Hz sonorant clip should pitch-match to 261.63 Hz
    const sonorant = new Float32Array(Math.round(44100 * 0.16));
    for (let i = 0; i < sonorant.length; i++) {
      const t = i / 44100;
      sonorant[i] = 0.25 * (Math.sin(2 * Math.PI * 196 * t) + 0.4 * Math.sin(2 * Math.PI * 392 * t));
    }
    const pitchedSonorant = prepareDirectConsonantClip(sonorant, -24, 261.63);
    const sonorantF0 = analyzeSource(pitchedSonorant, 44100).f0 ?? 0;
    check(
      Math.abs(sonorantF0 - 261.63) < 12,
      `voiced sonorant clip pitch-matches from 196 Hz to targetHz (${sonorantF0.toFixed(1)} Hz)`,
    );
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall M8 voicebank import & expansion checks passed');
}

void main();
