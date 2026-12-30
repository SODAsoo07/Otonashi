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
  detectYinPitch,
  extractVoicebankSources,
  flattenPitch,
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
  psolaSynthesize,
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

  console.log(`2. extract existing finished Japanese CV voicebank (Shift_JIS oto.ini + ${JAPANESE_TANDOKU.length} WAVs)`);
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
    check(expandedCvvc.check.errors === 0 && expandedCvvc.oto.length === 500, `expanded ja CVVC with preserved CVs: ${expandedCvvc.oto.length} aliases, ${expandedCvvc.check.errors} errors`);
  }

  console.log('4. Japanese CV -> English ARPAsing in BOTH texture mode and clip mode');
  {
    const plan = planVoicebankExpansion(jaExtracted, 'en', 'arpasing');
    check(
      plan.canPreserveOriginalCv
      && plan.isCrossLanguageCvPreserve === true
      && Object.keys(plan.bakedCv).length >= 50
      && Boolean(plan.bakedCv['k aa'])
      && Boolean(plan.bakedCv['s aa']),
      `cross-language expansion maps ${Object.keys(plan.bakedCv).length} overlapping original CV syllables (e.g. か -> k aa, さ -> s aa)`,
    );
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

    // Step 0 Raw Direct mode (zero glottal pulse, zero TRANSITION_WET Klatt burst) + cross-language baked CV reuse
    const rawSt: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'ja-to-en-raw', level: 0, material: 5, rawVowelDirect: true, consonantSourceMode: 'clip' };
    const bankRawBaked = buildArpasingVoicebank(pClip, rawSt, undefined, plan.bakedCv);
    check(bankRawBaked.check.errors === 0 && bankRawBaked.oto.length === 1279, `ja -> en ARPAsing (Step 0 Raw Direct + cross-lang baked CV): ${bankRawBaked.oto.length} aliases, ${bankRawBaked.check.errors} errors`);

    // Diphthong ow click/pop regression check (attack->body and 2-source off-glide phase alignment, skipping cup's initial 25 ms strike click)
    const owEntry = ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'ow')!;
    const owRendered = renderTandokuEntry(pClip, owEntry, rawSt);
    const owVowel = owRendered.phonemes.find(ph => ph.kind === 'vowel')!;
    const owBodyStart = Math.min(owRendered.samples.length - 1, owVowel.start + Math.round(0.025 * 44100));
    let owMaxStep = 0;
    for (let i = owBodyStart + 1; i < owRendered.samples.length; i++) {
      owMaxStep = Math.max(owMaxStep, Math.abs(owRendered.samples[i] - owRendered.samples[i - 1]));
    }
    const owLoopMs = (pClip.vowelSources?.ow?.vowelSource.loop.length ?? 0) / 44.1;
    check(owMaxStep < 0.04 && owLoopMs > 200, `diphthong ow renders smoothly with long loop (${owLoopMs.toFixed(0)} ms) and no seam pop (max step ${owMaxStep.toFixed(4)})`);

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

    // Cross-vowel octave-outlier folding: a 2x (523 Hz) mis-detected vowel among 261.6 Hz vowels folds back to 261.6 Hz
    const mkTone = (hz: number): MonoSource => {
      const len = Math.round(44100 * 0.45);
      const buf = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const t = i / 44100;
        buf[i] = 0.25 * (Math.sin(2 * Math.PI * hz * t) + 0.5 * Math.sin(2 * Math.PI * 2 * hz * t));
      }
      return { samples: buf, sampleRate: 44100 };
    };
    const pFold = prepareTandoku(mkTone(261.63), undefined, { ...DEFAULT_TANDOKU_SETTINGS, targetHz: 261.63 }, {
      a: mkTone(261.63),
      i: mkTone(523.26), // 2x octave outlier
      u: mkTone(261.63),
      e: mkTone(261.63),
    });
    const foldedI = pFold.vowelSources?.i?.detectedF0 ?? 0;
    check(
      Math.abs(foldedI - 261.63) < 8,
      `cross-vowel octave outlier (523.3 Hz) folds back to bank median octave (${foldedI.toFixed(1)} Hz)`,
    );

    // Step 0 rawVowelDirect removes synthetic glottal pulse from voiced consonants/batchim
    const bRaw = renderTandokuEntry(pKoClip, batchimN, { ...DEFAULT_TANDOKU_SETTINGS, level: 0, material: 5, rawVowelDirect: true });
    const bStd = renderTandokuEntry(pKoClip, batchimN, { ...DEFAULT_TANDOKU_SETTINGS, level: 0, material: 5 });
    const diffBatchim = bRaw.samples.some((v, i) => Math.abs(v - (bStd.samples[i] ?? 0)) > 0.01);
    check(diffBatchim, 'Step 0 rawVowelDirect removes synthetic glottal pulses from voiced consonants & batchim');

    // Trembling-vowel regression guards:
    // (1) flattenPitch never false-triggers on steady vowels with strong 2nd/3rd harmonics
    {
      const n = Math.round(44100 * 0.5);
      const strongH3 = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / 44100;
        strongH3[i] = 0.08 * Math.sin(2 * Math.PI * 147 * t) + 0.14 * Math.sin(2 * Math.PI * 294 * t) + 0.32 * Math.sin(2 * Math.PI * 441 * t);
      }
      const fl = flattenPitch(strongH3, 44100, 147);
      check(!fl.applied, `flattenPitch leaves steady strong-H3 vowel untouched (applied=${fl.applied}, spread=${fl.spreadBefore?.toFixed(1)}c)`);
    }

    // (2) TD-PSOLA sub-sample anchor tracking eliminates cumulative phase-drift tremolo on +7 st sustain
    {
      const n = Math.round(44100 * 0.45);
      const steady330 = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / 44100;
        steady330[i] = 0.22 * (Math.sin(2 * Math.PI * 330 * t) + 0.7 * Math.sin(2 * Math.PI * 660 * t + 0.4) + 0.5 * Math.sin(2 * Math.PI * 990 * t + 0.8));
      }
      const out = psolaSynthesize(steady330, 44100, 330, Math.round(44100 * 0.7), () => 330 * Math.pow(2, 7 / 12));
      check(out !== null, 'psolaSynthesize succeeds on 330 Hz harmonic vowel');
      if (out) {
        const hop = Math.round(44100 * 0.02);
        const rmsDb: number[] = [];
        for (let i = Math.round(44100 * 0.04); i + hop < out.length - Math.round(44100 * 0.04); i += hop) {
          let sq = 0;
          for (let j = 0; j < hop; j++) sq += out[i + j] * out[i + j];
          rmsDb.push(10 * Math.log10(sq / hop + 1e-18));
        }
        const span = Math.max(...rmsDb) - Math.min(...rmsDb);
        check(span < 1.2, `psolaSynthesize +7 st steady sustain has no phase-drift tremolo (AM span=${span.toFixed(2)} dB < 1.2 dB)`);
      }
    }

    // (3) VCV multi-mora WAV slicing respects next oto entry offset (never bleeds into adjacent vowels)
    {
      const vcvWav = new Float32Array(Math.round(44100 * 0.9));
      for (let i = 0; i < vcvWav.length; i++) vcvWav[i] = 0.25 * Math.sin((2 * Math.PI * 261.63 * i) / 44100);
      const vcvExt = extractVoicebankSources({
        otoEntries: [
          { filename: 'aiu.wav', alias: '- あ', offsetMs: 10, consonantMs: 50, cutoffMs: -200, preutterMs: 20, overlapMs: 5, folder: '' },
          { filename: 'aiu.wav', alias: 'a い', offsetMs: 220, consonantMs: 60, cutoffMs: -260, preutterMs: 40, overlapMs: 15, folder: '' },
        ],
        wavs: { 'aiu.wav': { samples: vcvWav, sampleRate: 44100 } },
        sourceLanguage: 'ja',
      });
      const aLenMs = ((vcvExt.vowels.a?.samples.length ?? 0) / 44100) * 1000;
      check(aLenMs > 120 && aLenMs <= 215, `VCV multi-mora vowel slice respects next entry boundary (len=${aLenMs.toFixed(0)} ms)`);
    }

    // (4) Japanese & Korean singing preview reuse baked original CVs when provided
    {
      const jaPlan2 = planVoicebankExpansion(jaExtracted, 'ja', 'vcv');
      const jaV2: ExtraVowelSources = Object.fromEntries(Object.entries(jaPlan2.mappedVowels).map(([k, m]) => [k, m.segment]));
      const jaC2: ExtraConsonantSources = Object.fromEntries(Object.entries(jaPlan2.mappedConsonants).map(([k, m]) => [k, m.segment]));
      const pJa2 = prepareTandoku(jaPlan2.defaultVowel!, undefined, DEFAULT_TANDOKU_SETTINGS, jaV2, jaC2);
      const jaPrevPlain = renderTestPhrase(pJa2, DEFAULT_TANDOKU_SETTINGS, 'ja');
      const jaPrevBaked = renderTestPhrase(pJa2, DEFAULT_TANDOKU_SETTINGS, 'ja', jaPlan2.bakedCv);
      const jaDiff = jaPrevPlain.samples.some((v, i) => Math.abs(v - (jaPrevBaked.samples[i] ?? 0)) > 0.01);
      check(jaDiff, 'Japanese singing preview splices preserved original CVs when baked entries are provided');

      const koPrevPlain = renderTestPhrase(pKoClip, DEFAULT_TANDOKU_SETTINGS, 'ko');
      const koPrevBaked = renderTestPhrase(pKoClip, DEFAULT_TANDOKU_SETTINGS, 'ko', koPlan.bakedCv);
      const koDiff = koPrevPlain.samples.some((v, i) => Math.abs(v - (koPrevBaked.samples[i] ?? 0)) > 0.01);
      check(koDiff, 'Korean singing preview splices preserved original CVs when baked entries are provided');
    }

    // (5) Singing preview gurgle/croak regression guards:
    // (a) Phase-drifting / inharmonic partial source is rejected by TD-PSOLA strict gate (no croaking sidebands)
    {
      const n = Math.round(44100 * 0.45);
      const drift = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / 44100;
        drift[i] = 0.2 * (
          Math.sin(2 * Math.PI * 261.63 * t)
          + 0.85 * Math.sin(2 * Math.PI * (261.63 * 2.02) * t)
          + 0.45 * Math.sin(2 * Math.PI * (261.63 * 3.01) * t)
        );
      }
      const rejected = psolaSynthesize(drift, 44100, 261.63, Math.round(44100 * 0.7), () => 261.63 * Math.pow(2, 7 / 12));
      check(rejected === null, 'psolaSynthesize rejects phase-drifting inharmonic source so preview uses clean STFT fallback');
    }

    // (b) High vowel-only note ("은" +9 st) with a long source attack starts cleanly at melody pitch (no 0-st clash)
    {
      const n = Math.round(44100 * 0.5);
      const longAtk = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / 44100;
        const env = Math.min(1, t / 0.08);
        longAtk[i] = 0.18 * env * (Math.sin(2 * Math.PI * 261.63 * t) + 0.6 * Math.sin(2 * Math.PI * 523.26 * t) + 0.35 * Math.sin(2 * Math.PI * 784.89 * t));
      }
      const pAtk = prepareTandoku({ samples: longAtk, sampleRate: 44100 }, undefined, { ...DEFAULT_TANDOKU_SETTINGS, targetHz: 261.63, level: 0, rawVowelDirect: true });
      const phrase = renderTestPhrase(pAtk, { ...DEFAULT_TANDOKU_SETTINGS, targetHz: 261.63, level: 0, rawVowelDirect: true }, 'ko');
      // Beat 5 ("은", +9 st = 440 Hz) starts at 220 + 5*460 = 2520 ms; check +30 ms into the vowel
      const at = Math.round((2.52 + 0.03) * 44100);
      const seg = phrase.samples.subarray(at, at + Math.round(0.04 * 44100));
      const f = detectYinPitch(seg, 44100) ?? 0;
      check(f > 390 && f < 470, `high vowel-only note ("은" +9st) has no 0-st attack clash (onset f0=${f.toFixed(1)} Hz)`);
    }
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall M8 voicebank import & expansion checks passed');
}

void main();
