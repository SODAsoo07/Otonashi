import { UTAU_SAMPLE_RATE, gainForPeak } from '../utauPcm.js';
import {
  cellConsonantSpec, consonantLengthFactor, consonantLevelDb, consonantLevelDbByVowel, renderSliced,
  renderTandokuEntry, voicebankFilesAsync,
  type BuildOptions, type PreparedTandoku, type RenderedEntry, type TandokuSettings,
} from './build.js';
import { checkSeams, checkVoicebank, type CheckIssue, type SeamSample, type VoicebankCheck } from './check.js';
import { cvvcLineOto, cvvcLinePhonemes, moraKoreanVowel, type CvvcLine, type CvvcOto } from './cvvc.js';
import { indexBakedCvsForSequence, type BakedEntry } from './bake.js';
import { KOREAN_TANDOKU, KOREAN_ONSET_LIST, KOREAN_CODA_LIST, KOREAN_VOWEL_FORMANTS, type KoreanVowel } from './korean.js';
import type { TandokuEntry } from './japanese.js';
import { batchimOto, otoProblems, standaloneCvOto, type OtoEntry } from './oto.js';
import { renderPhonemeSequence } from './sequence.js';
import { toMaterialNoiseMap, toPreparedVowelSourceMap, validateExtraVowelSources } from './sourceManager.js';
import type { VoicebankFile } from './build.js';

const SR = UTAU_SAMPLE_RATE;
const TAILS: KoreanVowel[] = ['a', 'eo', 'o', 'u', 'eu', 'i', 'e'];
const HEADS = ['a', 'ya', 'wa'] as const;
const CC_HEADS = [{ suffix: '', vowel: 'a' }, { suffix: 'y', vowel: 'ya' }, { suffix: 'w', vowel: 'wa' }] as const;
const ONSETS = KOREAN_ONSET_LIST.filter(o => o.jamo !== 'ㅇ');
const bare = (v: KoreanVowel) => KOREAN_TANDOKU.find(e => e.alias === v)!;
const vowelEntries = KOREAN_TANDOKU.filter(e => !e.consonant && !e.coda);
const upperCoda = (roman: string) => ({ k: 'K', t: 'T', p: 'P' }[roman] ?? roman);
const phonemizerOnset = (jamo: string, fallback: string) => ({ 'ㄲ': 'kk', 'ㄸ': 'tt', 'ㅃ': 'pp' }[jamo] ?? fallback);
const onsetAlias = (onset: (typeof KOREAN_ONSET_LIST)[number], vowel: string) => `${phonemizerOnset(onset.jamo, onset.roman)}${vowel}`;
const cvFor = (onset: (typeof KOREAN_ONSET_LIST)[number], vowel: string) => KOREAN_TANDOKU.find(e => e.row === `ko-${onset.jamo}` && e.column === vowel)!;
const cvAlias = (entry: TandokuEntry) => {
  const jamo = entry.row.startsWith('ko-') ? entry.row.slice(3) : '';
  const onset = KOREAN_ONSET_LIST.find(o => o.jamo === jamo);
  return onset ? onsetAlias(onset, entry.column ?? '') : entry.alias;
};

/** Lines for every KO CVVC vowel-to-onset, vowel-to-vowel and phrase-ending alias. */
export function koreanCvvcReclist(perLine = 8): CvvcLine[] {
  const targets = [
    ...ONSETS.flatMap(o => HEADS.map(h => cvFor(o, h))),
    ...vowelEntries,
  ];
  const lines: CvvcLine[] = [];
  for (const v of TAILS) {
    const sep = bare(v);
    for (let i = 0, n = 1; i < targets.length; i += perLine, n++) {
      const morae: TandokuEntry[] = [sep];
      for (const target of targets.slice(i, i + perLine)) morae.push(target, sep);
      lines.push({ name: `ko_cvvc_${v}_${n}`, morae });
    }
  }
  return lines;
}

export interface KoreanCvvcLine {
  line: CvvcLine;
  samples: Float32Array;
  otos: Array<{ oto: OtoEntry } & Partial<Pick<CvvcOto, 'kind' | 'vowelFrom' | 'vowelTo' | 'vowel'>>>;
  /** Composed CC / nasal-vowel samples follow their source CVs and cannot be rerolled alone. */
  rerollable?: boolean;
}
export interface KoreanCvvcBuildResult {
  filesAsync: (options?: BuildOptions) => Promise<VoicebankFile[] | null>;
  cv: Array<RenderedEntry & { oto: OtoEntry }>;
  lines: KoreanCvvcLine[];
  oto: OtoEntry[];
  gain: number;
  check: VoicebankCheck;
}

function transitionAliases(previous: TandokuEntry, next: TandokuEntry): string[] {
  // Pure-vowel targets provide the complete VV matrix once; CV targets are only there for VC.
  if (previous.consonant) return [];
  const vowel = moraKoreanVowel(previous);
  const full = `${vowel} ${(next.vowelHead ?? '') + moraKoreanVowel(next)}`;
  return next.vowelHead ? [full, `${vowel} ${next.vowelHead}`] : [full];
}

function addCcLines(
  entries: Array<RenderedEntry & { oto: OtoEntry }>,
): { wavs: Array<{ stem: string; samples: Float32Array }>; oto: OtoEntry[]; lines: Array<{ name: string; aliases: string[]; samples: Float32Array }> } {
  const byAlias = new Map(entries.map(e => [e.entry.alias, e]));
  const wavs: Array<{ stem: string; samples: Float32Array }> = [];
  const oto: OtoEntry[] = [];
  const lines: Array<{ name: string; aliases: string[]; samples: Float32Array }> = [];
  const ms = (n: number) => n * 1000 / SR;
  for (const coda of KOREAN_CODA_LIST) {
    const name = `ko_cc_${upperCoda(coda.roman)}`;
    const chunks: Float32Array[] = [];
    const aliases: string[] = [];
    let length = 0;
    for (const onset of ONSETS) for (const head of CC_HEADS) {
      const from = byAlias.get(`a ${coda.roman}`);
      const sourceCv = cvFor(onset, head.vowel);
      const to = byAlias.get(sourceCv.alias);
      if (!from || !to) throw new Error(`missing KO CVVC sample ${coda.roman} / ${onsetAlias(onset, head.vowel)}`);
      const c = from.phonemes.find(p => p.kind === 'consonant');
      const cc = to.phonemes.find(p => p.kind === 'consonant');
      const v = to.phonemes.find(p => p.kind === 'vowel');
      if (!c || !cc || !v) throw new Error(`missing consonant boundary for ${onsetAlias(onset, head.vowel)}`);
      const codaFrom = Math.max(c.start, c.end - Math.round(0.075 * SR));
      const left = from.samples.subarray(codaFrom, c.end);
      const right = to.samples.subarray(cc.start, Math.min(v.end, v.start + Math.round(0.045 * SR)));
      const chunk = new Float32Array(left.length + right.length);
      chunk.set(left);
      chunk.set(right, left.length);
      const start = length;
      chunks.push(chunk);
      length += chunk.length + Math.round(0.025 * SR);
      const alias = `${upperCoda(coda.roman)} ${phonemizerOnset(onset.jamo, onset.roman)}${head.suffix}`;
      aliases.push(alias);
      const fixed = ms(left.length + Math.min(right.length - 10, Math.round(0.035 * SR)));
      oto.push({
        filename: `${name}.wav`, alias, offsetMs: ms(start), consonantMs: fixed,
        cutoffMs: -ms(chunk.length - 5), preutterMs: ms(left.length), overlapMs: Math.min(20, ms(left.length) / 3),
      });
    }
    if (coda.roman === 'k') {
      // OpenUtau's standard phonemizer uses L for the final ㅋ alias.
      for (let i = 0; i < aliases.length; i++) {
        oto.push({ ...oto[oto.length - aliases.length + i], alias: aliases[i].replace(/^K /, 'L ') });
      }
    }
    const samples = new Float32Array(length);
    let at = 0;
    for (const chunk of chunks) { samples.set(chunk, at); at += chunk.length + Math.round(0.025 * SR); }
    wavs.push({ stem: name, samples });
    lines.push({ name, aliases, samples });
  }
  return { wavs, oto, lines };
}

function addNgVowelLine(
  entries: Array<RenderedEntry & { oto: OtoEntry }>,
): { name: string; samples: Float32Array; otos: OtoEntry[] } {
  const byAlias = new Map(entries.map(e => [e.entry.alias, e]));
  const from = byAlias.get('a ng');
  if (!from) throw new Error('missing KO CVVC sample a ng');
  const coda = from.phonemes.find(p => p.kind === 'consonant');
  if (!coda) throw new Error('missing KO CVVC coda boundary for a ng');
  const ms = (n: number) => n * 1000 / SR;
  const left = from.samples.subarray(Math.max(coda.start, coda.end - Math.round(0.075 * SR)), coda.end);
  const chunks: Float32Array[] = [];
  const otos: OtoEntry[] = [];
  const seen = new Set<string>();
  let length = 0;
  const name = 'ko_vv_ng';
  for (const target of vowelEntries) {
    const full = `${target.vowelHead ?? ''}${moraKoreanVowel(target)}`;
    const alias = `ng ${full}`;
    if (seen.has(alias)) continue;
    seen.add(alias);
    const to = byAlias.get(target.alias);
    const vowel = to?.phonemes.find(p => p.kind === 'vowel');
    if (!to || !vowel) throw new Error(`missing KO CVVC vowel sample ${target.alias}`);
    const right = to.samples.subarray(vowel.start, Math.min(vowel.end, vowel.start + Math.round(0.045 * SR)));
    const chunk = new Float32Array(left.length + right.length);
    chunk.set(left);
    chunk.set(right, left.length);
    const start = length;
    chunks.push(chunk);
    length += chunk.length + Math.round(0.025 * SR);
    otos.push({
      filename: `${name}.wav`, alias, offsetMs: ms(start),
      consonantMs: ms(left.length + Math.min(right.length - 10, Math.round(0.035 * SR))),
      cutoffMs: -ms(chunk.length - 5), preutterMs: ms(left.length), overlapMs: Math.min(20, ms(left.length) / 3),
    });
  }
  const samples = new Float32Array(length);
  let at = 0;
  for (const chunk of chunks) { samples.set(chunk, at); at += chunk.length + Math.round(0.025 * SR); }
  return { name, samples, otos };
}

function vowelReferences(prepared: PreparedTandoku, settings: TandokuSettings, gain: number): Record<KoreanVowel, Float32Array> {
  const refs = {} as Record<KoreanVowel, Float32Array>;
  const nearest: Record<KoreanVowel, 'a' | 'i' | 'u' | 'e' | 'o'> = { a: 'a', eo: 'o', o: 'o', u: 'u', eu: 'u', i: 'i', e: 'e' };
  for (const v of TAILS) {
    const r = renderPhonemeSequence([
      { kind: 'rest', ms: 50 },
      { kind: 'vowel', vowel: nearest[v], vowelKey: v, ms: 1500, formants: KOREAN_VOWEL_FORMANTS[v], korean: v },
      { kind: 'rest', ms: 50 },
    ], {
      vowelSource: prepared.vowelSource, vowelSources: toPreparedVowelSourceMap(prepared), vowelMaterialNoises: toMaterialNoiseMap(prepared), consonantNoise: prepared.consonantNoise, consonantNoises: prepared.consonantNoises, consonantClips: prepared.consonantClips, consonantSourceMode: settings.consonantSourceMode, materialNoise: prepared.materialNoise,
      level: settings.level, material: settings.material, rawVowelDirect: settings.rawVowelDirect, directVowelKeys: settings.directVowelKeys, vowelTiltDb: settings.vowelTiltDb, vowelBreathiness: settings.vowelBreathiness, vowelTone: settings.vowelTone, transitionScale: settings.transitionScale, vowelRmsDb: settings.vowelRmsDb, vowelMode: settings.vowelMode,
      vowelTracts: settings.vowelTracts, koreanVowelTracts: settings.koreanVowelTracts,
      formantScale: settings.formantScale, consonantLevelDb: consonantLevelDb(prepared, settings, settings.level), seed: settings.seed,
    });
    const p = r.phonemes[1];
    const part = r.samples.slice(p.start + Math.round(0.4 * SR), p.end - Math.round(0.06 * SR));
    for (let i = 0; i < part.length; i++) part[i] *= gain;
    refs[v] = part;
  }
  return refs;
}

export async function buildKoreanCvvcVoicebankAsync(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  includeCc: boolean,
  baked: Record<string, BakedEntry> = {},
  options: BuildOptions = {},
): Promise<KoreanCvvcBuildResult | null> {
  const reclist = koreanCvvcReclist();
  const total = KOREAN_TANDOKU.length + reclist.length + 1 + (includeCc ? KOREAN_CODA_LIST.length : 0);
  const renderedCv = await renderSliced(KOREAN_TANDOKU, e => renderTandokuEntry(prepared, e, settings, baked[e.alias]), options, 0, total);
  if (!renderedCv) return null;
  const bakedSeq = indexBakedCvsForSequence(baked, KOREAN_TANDOKU);
  const renderedLines = await renderSliced(reclist, (line, i) => {
    const r = renderPhonemeSequence(cvvcLinePhonemes(line, settings), {
      vowelSource: prepared.vowelSource, vowelSources: toPreparedVowelSourceMap(prepared), vowelMaterialNoises: toMaterialNoiseMap(prepared), consonantNoise: prepared.consonantNoise, consonantNoises: prepared.consonantNoises, consonantClips: prepared.consonantClips, bakedCvs: bakedSeq, consonantSourceMode: settings.consonantSourceMode, consonantClipScale: consonantLengthFactor(settings, settings.level), materialNoise: prepared.materialNoise,
      level: settings.level, material: settings.material, rawVowelDirect: settings.rawVowelDirect, directVowelKeys: settings.directVowelKeys, vowelTiltDb: settings.vowelTiltDb, vowelBreathiness: settings.vowelBreathiness, vowelTone: settings.vowelTone, transitionScale: settings.transitionScale, vowelRmsDb: settings.vowelRmsDb, vowelMode: settings.vowelMode,
      vowelTracts: settings.vowelTracts, koreanVowelTracts: settings.koreanVowelTracts, formantScale: settings.formantScale,
      consonantLevelDb: consonantLevelDb(prepared, settings, settings.level),
      consonantLevelDbByVowel: consonantLevelDbByVowel(prepared, settings, settings.level),
      seed: settings.lineSeeds?.[line.name] ?? ((settings.seed * 7919 + 1000 + i * 977) >>> 0),
    });
    return { line, samples: r.samples, phonemes: r.phonemes };
  }, options, renderedCv.length, total);
  if (!renderedLines) return null;

  const rules = {
    vcAlias: (_previous: TandokuEntry, next: TandokuEntry) => next.consonant
      ? `${phonemizerOnset(next.row.slice(3), next.vc ?? '')}${next.vowelHead ?? ''}`
      : null,
    vvAliases: transitionAliases,
  };

  const cv = renderedCv.map(r => {
    const oto = r.entry.coda
      ? batchimOto(`${r.entry.roman}.wav`, r.entry.alias, r.phonemes, SR, r.entry.coda.sustained)
      : standaloneCvOto(`${r.entry.roman}.wav`, r.entry.alias, r.phonemes, SR);
    return { ...r, oto };
  });
  const oto = cv.map(r => r.oto);
  for (const r of cv) if (!r.entry.coda) {
    const aliases = new Set([r.entry.alias, cvAlias(r.entry), ...(r.entry.row === 'ko-ㄹ' ? [`l${r.entry.column ?? ''}`] : [])]);
    for (const alias of aliases) {
      if (alias !== r.entry.alias) oto.push({ ...r.oto, alias });
      oto.push({ ...r.oto, alias: `- ${alias}` });
    }
  }
  // KO CVVC uses uppercase K/T/P for unreleased stop codas; retain KO CV aliases too.
  for (const r of cv) if (r.entry.coda && ['k', 't', 'p'].includes(r.entry.column ?? '')) {
    oto.push({ ...r.oto, alias: `${moraKoreanVowel(r.entry)} ${upperCoda(r.entry.column ?? '')}` });
  }
  for (const r of cv) if (r.entry.coda && r.entry.column === 'k') {
    // OpenUtau's standard phonemizer uses L for final ㅋ.
    oto.push({ ...r.oto, alias: `${moraKoreanVowel(r.entry)} L` });
  }

  const lineAliases = new Set<string>();
  const linePhonemes = new Map<string, typeof renderedLines[number]['phonemes']>();
  const lines: KoreanCvvcLine[] = renderedLines.map(r => {
    linePhonemes.set(r.line.name, r.phonemes);
    const otos = cvvcLineOto(`${r.line.name}.wav`, r.line, r.phonemes, SR, rules).filter(o => {
      if (lineAliases.has(o.oto.alias)) return false;
      lineAliases.add(o.oto.alias);
      return true;
    });
    return { line: r.line, samples: r.samples, otos };
  });
  for (const line of lines) oto.push(...line.otos.map(o => o.oto));

  const cc = includeCc ? addCcLines(cv) : { wavs: [], oto: [], lines: [] };
  oto.push(...cc.oto);
  const ngVv = addNgVowelLine(cv);
  oto.push(...ngVv.otos);
  let peak = 0;
  for (const r of [...cv.map(x => x.samples), ...lines.map(x => x.samples), ...cc.wavs.map(x => x.samples), ngVv.samples]) for (const x of r) peak = Math.max(peak, Math.abs(x));
  const gain = gainForPeak(peak, -1);
  for (const r of [...cv.map(x => x.samples), ...lines.map(x => x.samples), ...cc.wavs.map(x => x.samples), ngVv.samples]) for (let i = 0; i < r.length; i++) r[i] *= gain;

  const cvCheck = checkVoicebank(cv.map(r => ({
    alias: r.entry.alias, samples: r.samples, sampleRate: SR, phonemes: r.phonemes,
    family: cellConsonantSpec(r.entry, settings.overrides[r.entry.alias])?.family ?? r.entry.coda?.spec.family ?? null,
    oto: r.oto,
  })), prepared.analysis, { vowelMode: settings.vowelMode, tailLengthSamples: prepared.vowelSource.tail.length });
  const issues: CheckIssue[] = [...cvCheck.issues, ...validateExtraVowelSources(prepared, settings.vowelMode)];
  for (const r of [
    ...lines.flatMap(l => l.otos.map(o => ({ oto: o.oto, samples: l.samples }))),
    ...cc.oto.map(o => ({ oto: o, samples: cc.wavs.find(w => w.stem === o.filename.slice(0, -4))!.samples })),
    ...ngVv.otos.map(oto => ({ oto, samples: ngVv.samples })),
  ]) {
    for (const problem of otoProblems(r.oto, r.samples.length / SR * 1000)) issues.push({ severity: 'error', code: 'oto-invalid', alias: r.oto.alias, message: `oto.ini: ${problem}.` });
  }
  const aliases = new Set(oto.map(o => o.alias));
  const required: string[] = [];
  for (const v of TAILS) {
    required.push(`${v} R`);
    for (const onset of ONSETS) for (const head of ['', 'y', 'w']) required.push(`${v} ${phonemizerOnset(onset.jamo, onset.roman)}${head}`);
    for (const e of vowelEntries) required.push(`${v} ${(e.vowelHead ?? '') + moraKoreanVowel(e)}`);
    for (const e of vowelEntries) required.push(`ng ${(e.vowelHead ?? '') + moraKoreanVowel(e)}`);
    for (const coda of KOREAN_CODA_LIST) required.push(`${v} ${upperCoda(coda.roman)}`);
    required.push(`${v} L`);
  }
  if (includeCc) for (const c of KOREAN_CODA_LIST) for (const onset of ONSETS) for (const head of ['', 'y', 'w']) required.push(`${upperCoda(c.roman)} ${phonemizerOnset(onset.jamo, onset.roman)}${head}`);
  if (includeCc) for (const onset of ONSETS) for (const head of ['', 'y', 'w']) required.push(`L ${phonemizerOnset(onset.jamo, onset.roman)}${head}`);
  for (const alias of required) if (!aliases.has(alias)) issues.push({ severity: 'error', code: 'missing', alias, message: 'Korean CVVC alias is missing from the bank.' });

  const vowelRefs = vowelReferences(prepared, settings, gain);
  const seams: SeamSample[] = lines.flatMap(l => l.otos.filter(o => o.kind && o.kind !== 'end' && o.vowelFrom !== undefined && o.vowelTo !== undefined).map(o => ({
    alias: o.oto.alias, part: l.samples.subarray(o.vowelFrom!, o.vowelTo!), reference: vowelRefs[o.vowel as KoreanVowel] ?? null, sampleRate: SR,
  })));
  issues.push(...checkSeams(seams));
  const check: VoicebankCheck = { errors: issues.filter(i => i.severity === 'error').length, warnings: issues.filter(i => i.severity === 'warning').length, issues };
  const ccLines = cc.lines.map(l => ({
    line: { name: l.name, morae: [] as TandokuEntry[] }, samples: l.samples,
    otos: cc.oto.filter(o => o.filename === `${l.name}.wav`).map(oto => ({ oto })),
    rerollable: false,
  }));
  const allLines: KoreanCvvcLine[] = [...lines, ...ccLines, {
    line: { name: ngVv.name, morae: [] }, samples: ngVv.samples, otos: ngVv.otos.map(oto => ({ oto })), rerollable: false,
  }];
  const wavs = [
    ...cv.map(r => ({ stem: r.entry.roman, samples: r.samples, phonemes: r.phonemes })),
    ...lines.map(l => ({ stem: l.line.name, samples: l.samples, phonemes: linePhonemes.get(l.line.name) })),
    ...cc.wavs,
    { stem: ngVv.name, samples: ngVv.samples },
  ];
  options.onProgress?.(total, total);
  return {
    cv, lines: allLines, oto, gain, check,
    filesAsync: async (fileOptions?: BuildOptions) => {
      const made = await voicebankFilesAsync(settings, wavs, oto, 'ko-cvvc', fileOptions ?? options);
      if (!made) return null;
      const list = reclist.map(l => `${l.name}\t${l.morae.map(m => m.alias).join(' ')}`).join('\r\n');
      return [...made, { path: 'reclist.txt', bytes: new TextEncoder().encode(`${list}\r\n`) }];
    },
  };
}
