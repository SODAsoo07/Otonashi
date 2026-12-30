/**
 * M10 checks:
 * - Extras (br1, br2, vf, decaying {v} - endings) + unified formatAdapter integration
 * - presamp.ini generation & Japanese CVVC inclusion
 * - Test phrase presets, custom lyrics (KO/JA/EN), and C+V choppy preview mode
 * - Importing/extracting vowels and isolated consonants from Korean & English C+V banks
 */
import {
  DEFAULT_TANDOKU_SETTINGS,
  UTAU_SAMPLE_RATE,
  buildCvvcVoicebank,
  buildEnglishCpvVoicebank,
  buildExtraParts,
  buildJapanesePresampIni,
  buildKoreanCpvVoicebank,
  buildVoicebankUnifiedAsync,
  decodeOtoText,
  detectVoicebankLanguage,
  extractVoicebankSources,
  otoProblems,
  parseOtoIni,
  prepareTandoku,
  renderTestPhrase,
  selectNeededWavPaths,
  selectTestPhrase,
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
  const src = brightSource(330, 0.05);
  const settings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, level: 3 };
  const prepared = prepareTandoku(src, undefined, settings);

  console.log('extras (breath, vocal fry, decaying endings)');
  {
    const existing = new Set(['aa R']); // simulate pre-existing ending alias
    const koParts = buildExtraParts(prepared, settings, 'ko', new Set(), 1);
    const enParts = buildExtraParts(prepared, settings, 'en', existing, 1);
    const jaParts = buildExtraParts(prepared, settings, 'ja', new Set(), 1);

    check(koParts.some(p => p.alias === 'br1') && koParts.some(p => p.alias === 'br2') && koParts.some(p => p.alias === 'vf'), 'Korean extras include br1, br2, vf');
    check(koParts.filter(p => p.alias.endsWith(' R')).length === 7, 'Korean extras include 7 ending breaths');
    check(koParts.filter(p => p.alias.startsWith('vf ')).length === 7, 'Korean extras include 7 vowel-attached vocal fry parts (vf {v})');
    check(jaParts.filter(p => p.alias.endsWith(' R')).length === 5, 'Japanese extras include 5 ending breaths');
    check(jaParts.filter(p => p.alias.startsWith('vf ')).length === 5, 'Japanese extras include 5 vowel-attached vocal fry parts (vf {v})');
    check(enParts.filter(p => p.alias.startsWith('vf ')).length === 16, 'English extras include 16 vowel-attached vocal fry parts (vf {v})');
    const koEndA = koParts.find(p => p.alias === 'a R')!;
    const rmsOf = (buf: Float32Array, fromMs: number, toMs: number) => {
      const a = Math.max(0, Math.round((UTAU_SAMPLE_RATE * fromMs) / 1000));
      const b = Math.min(buf.length, Math.round((UTAU_SAMPLE_RATE * toMs) / 1000));
      let s = 0;
      for (let i = a; i < b; i++) s += buf[i] * buf[i];
      return Math.sqrt(s / Math.max(1, b - a));
    };
    // Mid-decay blend (~400-460 ms) must be audible and smoothly decay to near-zero by the end (~620-660 ms).
    const midRms = rmsOf(koEndA.samples, 400, 460);
    const tailRms = rmsOf(koEndA.samples, 620, 660);
    check(midRms > 1e-3 && tailRms < midRms * 0.45, `ending breath "a R" decays smoothly with vowel (midRms=${midRms.toFixed(4)} -> tailRms=${tailRms.toFixed(4)})`);
    check(!enParts.some(p => p.alias === 'aa R') && enParts.filter(p => p.alias.endsWith(' R')).length === 15, 'English extras skip already-existing "aa R" alias');
    check(
      [...koParts, ...enParts, ...jaParts].every(p => p.samples.every(Number.isFinite) && otoProblems(p.oto, (p.samples.length / UTAU_SAMPLE_RATE) * 1000).length === 0),
      'all extra parts have finite samples and valid oto entries',
    );

    const unified = await buildVoicebankUnifiedAsync({
      prepared,
      settings: { ...settings, includeExtras: true },
      language: 'en',
      format: 'en-cpv',
    });
    const files = unified ? await unified.files() : null;
    check(Boolean(files?.some(f => f.path === 'extra_br1.wav') && files?.some(f => f.path === 'extra_vf.wav')), 'unified build appends extra WAV files when includeExtras=true');
    const otoFile = files?.find(f => f.path === 'oto.ini');
    const otoText = otoFile ? decodeOtoText(otoFile.bytes, 'utf-8') : '';
    check(otoText.includes('=br1,') && otoText.includes('=vf,') && otoText.includes('=aa R,'), 'oto.ini includes appended extra aliases');

    const readFrqHeader = (bytes: Uint8Array) => {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const count = dv.getInt32(36, true);
      let voiced = 0;
      for (let i = 0; i < count; i++) if (dv.getFloat64(40 + i * 16, true) > 0) voiced++;
      return { avg: dv.getFloat64(12, true), count, voiced };
    };
    const br1Frq = files?.find(f => f.path === 'extra_br1_wav.frq');
    const vfFrq = files?.find(f => f.path === 'extra_vf_wav.frq');
    const enSFrq = files?.find(f => f.path === 'en_cpv_init_s_wav.frq');
    const enAaFrq = files?.find(f => f.path === 'en_cpv_v_aa_wav.frq');
    check(Boolean(br1Frq && readFrqHeader(br1Frq.bytes).voiced === 0), 'breath extra br1 .frq has zero voiced frames');
    check(Boolean(vfFrq && readFrqHeader(vfFrq.bytes).voiced === 0), 'vocal fry extra vf .frq has zero voiced frames');
    check(Boolean(enSFrq && readFrqHeader(enSFrq.bytes).voiced === 0), 'unvoiced standalone consonant /s/ .frq has zero voiced frames');
    const aaMeta = enAaFrq ? readFrqHeader(enAaFrq.bytes) : null;
    check(
      Boolean(aaMeta && Math.abs(aaMeta.avg - settings.targetHz) < 5 && aaMeta.voiced > 0 && aaMeta.voiced < aaMeta.count),
      `vowel /aa/ .frq tracks target pitch (${aaMeta?.avg.toFixed(1)} Hz) with unvoiced rests (${aaMeta?.voiced}/${aaMeta?.count})`,
    );
  }

  console.log('presamp.ini generation');
  {
    const ini = buildJapanesePresampIni();
    check(
      ini.includes('[VERSION]') && ini.includes('[LOCALE]') && ini.includes('[VOWEL]')
      && ini.includes('[CONSONANT]') && ini.includes('[PRIORITY]') && ini.includes('[ALIAS]') && ini.includes('[ENDTYPE]'),
      'presamp.ini includes all standard sections',
    );
    const cvvc = buildCvvcVoicebank(prepared, settings);
    check(Boolean(cvvc.files.find(f => f.path === 'presamp.ini')), 'Japanese CVVC export includes presamp.ini');
  }

  console.log('custom test phrases & C+V choppy preview');
  {
    const koCustom = selectTestPhrase('ko', settings, { presetId: 'custom', customLyrics: '가나다라마' });
    const jaCustom = selectTestPhrase('ja', settings, { presetId: 'custom', customLyrics: 'きゃしゅぽあ' });
    const jaRomaji = selectTestPhrase('ja', settings, { presetId: 'custom', customLyrics: 'sakura konnichiwa' });
    const jaKunrei = selectTestPhrase('ja', settings, { presetId: 'custom', customLyrics: 'si ti tu hu zi sya' });
    const jaMixed = selectTestPhrase('ja', settings, { presetId: 'custom', customLyrics: 'あいうえお kyashupoa' });
    const enCustom = selectTestPhrase('en', settings, { presetId: 'custom', customLyrics: 'cat stop sing' });
    check(koCustom.notes.length === 5, `Korean custom lyrics parsed (${koCustom.notes.length} notes)`);
    check(jaCustom.notes.length === 4, `Japanese custom lyrics parsed yoon+vowel (${jaCustom.notes.length} notes)`);
    check(
      jaRomaji.notes.map(n => n.lyric).join('') === 'さくらこんにちわ'
      && jaRomaji.notes[4].phonemes.some(p => p.kind === 'moraic-nasal'),
      `Japanese romaji parsed with moraic-nasal ん (${jaRomaji.notes.map(n => n.lyric).join('')})`,
    );
    check(
      jaKunrei.notes.map(n => n.lyric).join('') === 'しちつふじしゃ',
      `Japanese Kunrei romaji variants parsed (${jaKunrei.notes.map(n => n.lyric).join('')})`,
    );
    check(
      jaMixed.notes.map(n => n.lyric).join('') === 'あいうえおきゃしゅぽあ',
      `Japanese mixed kana + romaji parsed (${jaMixed.notes.map(n => n.lyric).join('')})`,
    );
    check(enCustom.notes.length >= 3, `English custom lyrics parsed (${enCustom.notes.length} notes)`);

    const rSmooth = renderTestPhrase(prepared, settings, 'ko', undefined, { presetId: 'custom', customLyrics: '가나' });
    const rChoppy = renderTestPhrase(prepared, settings, 'ko', undefined, { presetId: 'custom', customLyrics: '가나', cpvStyle: true });
    check(rSmooth.samples.every(Number.isFinite) && rChoppy.samples.every(Number.isFinite), 'smooth and C+V choppy previews render finite audio');
    let maxDiff = 0;
    const len = Math.min(rSmooth.samples.length, rChoppy.samples.length);
    for (let i = 0; i < len; i++) maxDiff = Math.max(maxDiff, Math.abs(rSmooth.samples[i] - rChoppy.samples[i]));
    check(maxDiff > 0.01, `C+V choppy mode alters consonant-vowel timing (maxDiff=${maxDiff.toFixed(3)})`);
  }

  console.log('existing Korean & English C+V voicebank import');
  {
    const koBank = buildKoreanCpvVoicebank(prepared, settings);
    const koOtoFile = koBank.files.find(f => f.path === 'oto.ini')!;
    const koOtoEntries = parseOtoIni(decodeOtoText(koOtoFile.bytes, 'utf-8'));
    check(detectVoicebankLanguage(koOtoEntries) === 'ko', 'Korean C+V oto.ini detected as Korean');
    const koWavs: Record<string, MonoSource> = {};
    for (const it of koBank.items) koWavs[`${it.stem}.wav`] = { samples: it.samples, sampleRate: UTAU_SAMPLE_RATE };
    const koNeeded = selectNeededWavPaths({ otoEntries: koOtoEntries, availablePaths: Object.keys(koWavs) });
    check(koNeeded.size >= 15, `Korean C+V import requests ${koNeeded.size} WAVs`);
    const koExtracted = extractVoicebankSources({ otoEntries: koOtoEntries, wavs: koWavs, includeBakedCv: false });
    check(Object.keys(koExtracted.vowels).length >= 7, `extracted ${Object.keys(koExtracted.vowels).length}/7 Korean monophthongs from C+V bank`);
    check(Object.keys(koExtracted.consonants).length >= 16 && Boolean(koExtracted.consonants['ㄲ']) && Boolean(koExtracted.consonants['ㄸ']) && Boolean(koExtracted.consonants['ㅃ']), `extracted ${Object.keys(koExtracted.consonants).length} Korean onsets (incl. kk/tt/pp) from C+V bank`);

    const enBank = buildEnglishCpvVoicebank(prepared, settings);
    const enOtoFile = enBank.files.find(f => f.path === 'oto.ini')!;
    const enOtoEntries = parseOtoIni(decodeOtoText(enOtoFile.bytes, 'utf-8'));
    check(detectVoicebankLanguage(enOtoEntries) === 'en', 'English C+V oto.ini detected as English');
    const enWavs: Record<string, MonoSource> = {};
    for (const it of enBank.items) enWavs[`${it.stem}.wav`] = { samples: it.samples, sampleRate: UTAU_SAMPLE_RATE };
    const enNeeded = selectNeededWavPaths({ otoEntries: enOtoEntries, availablePaths: Object.keys(enWavs) });
    check(enNeeded.size >= 25, `English C+V import requests ${enNeeded.size} WAVs`);
    const enExtracted = extractVoicebankSources({ otoEntries: enOtoEntries, wavs: enWavs, includeBakedCv: false });
    check(Object.keys(enExtracted.vowels).length >= 14, `extracted ${Object.keys(enExtracted.vowels).length}/16 English vowels from C+V bank`);
    check(Object.keys(enExtracted.consonants).length >= 20 && Boolean(enExtracted.consonants['p']) && Boolean(enExtracted.consonants['sh']), `extracted ${Object.keys(enExtracted.consonants).length} English consonants from C+V bank`);
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall M10 extras/presamp/phrase/C+V-import checks passed');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
