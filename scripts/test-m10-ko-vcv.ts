/**
 * Korean VCV (연속음) engine test targeting OpenUtau.Plugin.Builtin.KoreanVCVPhonemizer.
 * Verifies:
 * - Reclist & required alias coverage (3,939 unique aliases)
 * - Full async build, progress reporting, UTF-8 character.yaml / oto.ini / reclist.txt
 * - Zero oto.ini errors and zero bank check errors
 * - Contextual Korean phonology on the actual built WAVs:
 *   - "- ga" / "- da" stay voiceless
 *   - "a ga" (F1 velar), "a da" / "a ba" / "a ja" / "n ga" (C) are voiced with voice bar
 *   - "l ra" is lateralized [lː] (longer than "a ra" flap)
 * - Cancellation returns null
 */
import {
  DEFAULT_TANDOKU_SETTINGS,
  KOREAN_CODA_LIST,
  KOREAN_TANDOKU,
  buildKoreanVcvVoicebankAsync,
  koreanVcvReclist,
  koreanVcvRequiredAliases,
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

const SR = 44100;
function harmonicVoiceSource(): MonoSource {
  const durationSec = 1.6;
  const n = Math.round(SR * durationSec);
  const x = new Float32Array(n);
  let seed = 42;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const f0 = 220;
  const maxH = Math.floor((SR * 0.45) / f0);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let v = 0;
    for (let h = 1; h <= maxH; h++) v += (1 / Math.pow(h, 0.85)) * Math.sin(2 * Math.PI * f0 * h * t);
    const env = Math.min(1, t / 0.04) * Math.min(1, (durationSec - t) / 0.06);
    x[i] = v * 0.14 * env + rnd() * 0.004 * env;
  }
  return { samples: x, sampleRate: SR };
}

function rmsDb(buf: Float32Array): number {
  if (buf.length === 0) return -120;
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return 10 * Math.log10(sum / buf.length + 1e-12);
}

async function main(): Promise<void> {
  const settings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, name: 'test-ko-vcv', level: 4, targetHz: 220 };
  const prepared = prepareTandoku(harmonicVoiceSource(), undefined, settings);

  console.log('recording list');
  const cvEntries = KOREAN_TANDOKU.filter(e => !e.coda);
  const batchimEntries = KOREAN_TANDOKU.filter(e => Boolean(e.coda));
  const required = koreanVcvRequiredAliases();
  const reclist = koreanVcvReclist();
  {
    const expectedCount = cvEntries.length + 7 * cvEntries.length + 4 * cvEntries.length + batchimEntries.length + 7 + KOREAN_CODA_LIST.length;
    check(expectedCount === 3939 && required.length === 3939, `${required.length} required aliases (323 starts + 2261 V-CV + 1292 sonorant-CV + 49 batchim + 14 R)`);
    check(new Set(required).size === required.length, 'all required aliases are unique');
    check(reclist.every(l => l.morae.length >= 1 && l.morae.length <= 8), `${reclist.length} lines (<= 8 morae/line)`);
    check(new Set(reclist.map(l => l.name)).size === reclist.length && reclist.every(l => /^ko_vcv_[a-z]+_\d{3}$/.test(l.name)), 'line names are unique ASCII');

    const designed = new Set<string>();
    for (const l of reclist) {
      if (l.kind === 'vowel') {
        designed.add(`- ${l.morae[0].alias}`);
        for (let k = 1; k < l.morae.length; k++) designed.add(`${l.morae[k - 1].korean} ${l.morae[k].alias}`);
        designed.add(`${l.morae[l.morae.length - 1].korean} R`);
      } else {
        for (const m of l.morae) designed.add(`${l.coda} ${m.alias}`);
      }
    }
    for (const b of batchimEntries) designed.add(b.alias);
    for (const c of KOREAN_CODA_LIST) designed.add(`${c.roman} R`);
    const missing = required.filter(a => !designed.has(a));
    check(missing.length === 0, `reclist covers every required alias (${missing.slice(0, 5).join(', ') || 'none missing'})`);
  }

  console.log('full build');
  let progressCalls = 0;
  let lastProgress = [0, 0];
  const t0 = Date.now();
  const bank = await buildKoreanVcvVoicebankAsync(prepared, settings, {
    onProgress: (done, total) => {
      progressCalls++;
      lastProgress = [done, total];
    },
  });
  const buildMs = Date.now() - t0;
  if (!bank) throw new Error('build returned null');
  {
    check(progressCalls > 0 && lastProgress[0] === lastProgress[1], `progress reported (${progressCalls} calls, final ${lastProgress.join('/')}, ${buildMs} ms)`);
    const aliases = bank.oto.map(o => o.alias);
    check(new Set(aliases).size === aliases.length && aliases.length === required.length, `oto.ini has ${aliases.length} unique aliases`);
    const have = new Set(aliases);
    const missing = required.filter(a => !have.has(a));
    check(missing.length === 0, `every required alias present (${missing.slice(0, 5).join(', ') || 'none missing'})`);
    check(bank.check.errors === 0, `check has 0 errors (${bank.check.issues.filter(i => i.severity === 'error').slice(0, 5).map(i => `${i.alias}: ${i.message}`).join('; ') || 'clean'})`);

    const yamlFile = bank.files.find(f => f.path === 'character.yaml')!;
    const yaml = new TextDecoder().decode(yamlFile.bytes);
    check(yaml.includes('OpenUtau.Plugin.Builtin.KoreanVCVPhonemizer') && yaml.includes('utf-8'), 'character.yaml picks KoreanVCVPhonemizer and utf-8');
    const reclistFile = bank.files.find(f => f.path === 'reclist.txt')!;
    const reclistText = new TextDecoder().decode(reclistFile.bytes);
    check(reclistText.split('\r\n').filter(Boolean).length === reclist.length, `reclist.txt lists ${reclist.length} lines`);

    const wavMap = new Map(bank.files.filter(f => f.path.endsWith('.wav')).map(f => [f.path, f.bytes]));
    const bad = bank.oto.filter(o => {
      const bytes = wavMap.get(o.filename);
      if (!bytes) return true;
      const sampleCount = (bytes.length - 44) / 2;
      return otoProblems(o, (sampleCount / SR) * 1000).length > 0;
    });
    check(bad.length === 0, `every oto entry valid against wav duration (${bad.slice(0, 5).map(o => o.alias).join(', ') || 'none bad'})`);
  }

  console.log('contextual phonology verification');
  {
    const lineByFile = new Map(bank.lines.map(l => [`${l.line.name}.wav`, l]));
    const otoByAlias = new Map(bank.oto.map(o => [o.alias, o]));
    const findConsonant = (alias: string) => {
      const o = otoByAlias.get(alias)!;
      const l = lineByFile.get(o.filename)!;
      const preAbsMs = o.offsetMs + o.preutterMs;
      const preSample = Math.round((preAbsMs / 1000) * SR);
      // Find the consonant boundary immediately ending near preSample.
      const match = l.phonemes.find(p => p.kind === 'consonant' && Math.abs(p.end - preSample) < SR * 0.025);
      if (!match) return null;
      return {
        ms: ((match.end - match.start) / SR) * 1000,
        closureDb: rmsDb(l.samples.subarray(match.start, Math.min(match.end, match.start + Math.round(0.018 * SR)))),
      };
    };

    const initGa = findConsonant('- ga')!;
    const aGa = findConsonant('a ga')!;
    const nGa = findConsonant('n ga')!;
    const initDa = findConsonant('- da')!;
    const aDa = findConsonant('a da')!;
    const aBa = findConsonant('a ba')!;
    const aJa = findConsonant('a ja')!;
    const aRa = findConsonant('a ra')!;
    const lRa = findConsonant('l ra')!;

    check(initGa.closureDb < -70, `"- ga" stays voiceless (closure ${initGa.closureDb.toFixed(1)} dBFS)`);
    check(aGa.closureDb > -50 && aGa.ms < initGa.ms, `"a ga" voiced (closure ${aGa.closureDb.toFixed(1)} dBFS, ${aGa.ms.toFixed(0)} ms vs ${initGa.ms.toFixed(0)} ms)`);
    check(nGa.closureDb > -50, `"n ga" voiced (closure ${nGa.closureDb.toFixed(1)} dBFS)`);
    check(initDa.closureDb < -70, `"- da" stays voiceless (closure ${initDa.closureDb.toFixed(1)} dBFS)`);
    check(aDa.closureDb > -35 && aDa.ms < initDa.ms, `"a da" strongly voiced (closure ${aDa.closureDb.toFixed(1)} dBFS, ${aDa.ms.toFixed(0)} ms)`);
    check(aBa.closureDb > -35, `"a ba" strongly voiced (closure ${aBa.closureDb.toFixed(1)} dBFS)`);
    check(aJa.closureDb > -35, `"a ja" strongly voiced (closure ${aJa.closureDb.toFixed(1)} dBFS)`);
    check(lRa.ms > aRa.ms + 30, `"l ra" lateralized (${lRa.ms.toFixed(0)} ms vs "a ra" flap ${aRa.ms.toFixed(0)} ms)`);
  }

  console.log('cancel');
  {
    const signal = { cancelled: false };
    const aborted = await buildKoreanVcvVoicebankAsync(prepared, settings, {
      reclist: reclist.slice(0, 4),
      signal,
      onProgress: done => {
        if (done === 1) signal.cancelled = true;
      },
    });
    check(aborted === null, 'cancelled build returns null');
  }

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log('\nAll Korean VCV checks passed!');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
