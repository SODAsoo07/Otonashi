/**
 * M9 engine: Korean C+V (`OpenUtau.Plugin.KoreanCplusV.KoreanCVPhonemizer`) and
 * English C+V (`v`, `- C`, `C`, `C -`) voicebank builders + unified adapters.
 */
import {
  DEFAULT_TANDOKU_SETTINGS,
  buildEnglishCpvVoicebank,
  buildKoreanCpvVoicebank,
  buildVoicebankUnifiedAsync,
  englishCpvFileCount,
  englishCpvRequiredAliases,
  getLanguageAdapter,
  koreanCpvFileCount,
  koreanCpvRequiredAliases,
  otoProblems,
  prepareTandoku,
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
  const baseSettings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, level: 3 };
  const prepared = prepareTandoku(src, undefined, baseSettings);
  const decoder = new TextDecoder('utf-8');

  console.log('language adapter registrations');
  {
    const ko = getLanguageAdapter('ko');
    const en = getLanguageAdapter('en');
    check(ko.supportedFormats.includes('ko-cpv') && ko.resolveFormat('ko-cpv') === 'ko-cpv', 'Korean adapter supports ko-cpv');
    check(en.supportedFormats.includes('en-cpv') && en.resolveFormat('en-cpv') === 'en-cpv', 'English adapter supports en-cpv');
    check(ko.defaultBankName('ko-cpv') === 'otonashi-ko-cpv', 'Korean C+V default bank name');
    check(en.defaultBankName('en-cpv') === 'otonashi-en-cpv', 'English C+V default bank name');
  }

  console.log('korean C+V voicebank (KO C+V)');
  {
    const settings: TandokuSettings = { ...baseSettings, name: 'test-ko-cpv' };
    const t0 = Date.now();
    const bank = buildKoreanCpvVoicebank(prepared, settings);
    const ms = Date.now() - t0;
    const required = koreanCpvRequiredAliases();
    const aliases = bank.oto.map(o => o.alias);
    const aliasSet = new Set(aliases);

    check(bank.items.length === koreanCpvFileCount(), `generated ${bank.items.length} unique WAV items (expected ${koreanCpvFileCount()})`);
    check(bank.items.every(it => /^[a-zA-Z0-9_]+$/.test(it.stem)), 'all WAV stems are ASCII-safe');
    check(new Set(bank.items.map(it => it.stem.toLowerCase())).size === bank.items.length, 'all WAV stems are unique case-insensitively (Windows safe)');
    check(aliasSet.size === aliases.length, `all ${aliases.length} oto.ini aliases are unique`);
    const missing = required.filter(a => !aliasSet.has(a));
    check(missing.length === 0, `every required Korean C+V alias present (${required.length} required, missing: ${missing.join(', ') || 'none'})`);

    // Spot-check specific KoreanCVPhonemizer conventions (including tense kk/tt/pp, not gg/dd/bb)
    check(
      aliasSet.has('- g') && aliasSet.has('- kk') && aliasSet.has('- tt') && aliasSet.has('- pp')
      && !aliasSet.has('- gg') && !aliasSet.has('- dd') && !aliasSet.has('- bb')
      && aliasSet.has('- ch') && aliasSet.has('- h'),
      'Korean initial aliases match KoreanCVPhonemizer (kk/tt/pp, "- " prefix)',
    );
    check(aliasSet.has('wo') && aliasSet.has('- wo') && aliasSet.has('ui') && aliasSet.has('- ui') && aliasSet.has('yae') && aliasSet.has('- yae'), 'Korean diphthong aliases match KoreanCVPhonemizer (wo, ui, yae)');
    check(aliasSet.has('a K') && aliasSet.has('eo T') && aliasSet.has('o NG') && aliasSet.has('e L') && aliasSet.has('eu M') && aliasSet.has('i P') && aliasSet.has('u N'), 'Korean batchim aliases use uppercase {v} {FINAL}');
    check(aliasSet.has('a R') && aliasSet.has('eo R') && aliasSet.has('e R'), 'Korean release aliases include all 7 {v} R');

    const fileMs = new Map(bank.items.map(it => [`${it.stem}.wav`, (it.samples.length / 44100) * 1000]));
    const badOto = bank.oto.filter(o => otoProblems(o, fileMs.get(o.filename)!).length > 0);
    check(badOto.length === 0, `every Korean C+V oto entry passes otoProblems (${badOto.slice(0, 3).map(o => o.alias).join(', ') || 'clean'})`);
    check(bank.check.errors === 0, `Korean C+V check has 0 errors (${bank.check.issues.filter(i => i.severity === 'error').map(i => `${i.alias}: ${i.message}`).join('; ') || 'clean'})`);
    check(bank.items.every(it => it.samples.every(Number.isFinite)), 'all Korean C+V samples are finite');

    const files = bank.files;
    const yaml = decoder.decode(files.find(f => f.path === 'character.yaml')!.bytes);
    const readme = decoder.decode(files.find(f => f.path === 'readme.txt')!.bytes);
    check(yaml.includes('text_file_encoding: utf-8'), 'character.yaml uses utf-8');
    check(yaml.includes('default_phonemizer: OpenUtau.Plugin.KoreanCplusV.KoreanCVPhonemizer'), 'character.yaml sets KoreanCVPhonemizer');
    check(readme.includes('KoreanC+VPhonemizer.dll') && readme.includes('kr-CpV-dict.yaml'), 'readme.txt documents plugin DLL and dictionary');
    check(Boolean(files.find(f => f.path === 'reclist.txt')), 'reclist.txt included');
    console.log(`  info built Korean C+V in ${ms} ms (${files.length} files)`);

    const unified = await buildVoicebankUnifiedAsync({ prepared, settings, language: 'ko', format: 'ko-cpv' });
    check(unified !== null && unified.check.errors === 0 && unified.lines.length === 0, 'unified adapter builds ko-cpv cleanly');
  }

  console.log('english C+V voicebank (EN C+V: v, - C, C, C -)');
  {
    const settings: TandokuSettings = { ...baseSettings, name: 'test-en-cpv' };
    const t0 = Date.now();
    const bank = buildEnglishCpvVoicebank(prepared, settings);
    const ms = Date.now() - t0;
    const required = englishCpvRequiredAliases();
    const aliases = bank.oto.map(o => o.alias);
    const aliasSet = new Set(aliases);

    check(bank.items.length === englishCpvFileCount(), `generated ${bank.items.length} unique WAV items (expected ${englishCpvFileCount()})`);
    check(bank.items.every(it => /^[a-z0-9_]+$/.test(it.stem)), 'all WAV stems are ASCII-safe');
    check(new Set(bank.items.map(it => it.stem.toLowerCase())).size === bank.items.length, 'all WAV stems are unique case-insensitively');
    check(aliasSet.size === aliases.length, `all ${aliases.length} oto.ini aliases are unique`);
    const missing = required.filter(a => !aliasSet.has(a));
    check(missing.length === 0, `every required English C+V alias present (${required.length} required, missing: ${missing.join(', ') || 'none'})`);

    check(aliasSet.has('aa') && aliasSet.has('er') && aliasSet.has('ay') && aliasSet.has('oy'), 'English vowels present');
    check(aliasSet.has('- p') && aliasSet.has('p') && aliasSet.has('p -'), 'English stop has - C, bare C, and C -');
    check(aliasSet.has('ng') && aliasSet.has('ng -') && !aliasSet.has('- ng'), 'English coda-only ng has ng and ng - (no - ng)');
    check(aliasSet.has('- hh') && aliasSet.has('hh') && !aliasSet.has('hh -'), 'English onset-only hh has - hh and hh (no hh -)');

    const fileMs = new Map(bank.items.map(it => [`${it.stem}.wav`, (it.samples.length / 44100) * 1000]));
    const badOto = bank.oto.filter(o => otoProblems(o, fileMs.get(o.filename)!).length > 0);
    check(badOto.length === 0, `every English C+V oto entry passes otoProblems (${badOto.slice(0, 3).map(o => o.alias).join(', ') || 'clean'})`);
    check(bank.check.errors === 0, `English C+V check has 0 errors (${bank.check.issues.filter(i => i.severity === 'error').map(i => `${i.alias}: ${i.message}`).join('; ') || 'clean'})`);
    check(bank.items.every(it => it.samples.every(Number.isFinite)), 'all English C+V samples are finite');

    const files = bank.files;
    const yaml = decoder.decode(files.find(f => f.path === 'character.yaml')!.bytes);
    check(yaml.includes('text_file_encoding: utf-8'), 'character.yaml uses utf-8');
    check(Boolean(files.find(f => f.path === 'reclist.txt')), 'reclist.txt included');
    console.log(`  info built English C+V in ${ms} ms (${files.length} files)`);

    const unified = await buildVoicebankUnifiedAsync({ prepared, settings, language: 'en', format: 'en-cpv' });
    check(unified !== null && unified.check.errors === 0 && unified.lines.length === 0, 'unified adapter builds en-cpv cleanly');
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall M9 C+V checks passed');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
