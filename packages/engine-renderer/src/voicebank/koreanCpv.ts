import type { ConsonantSpec } from '../consonant/types.js';
import { UTAU_SAMPLE_RATE, gainForPeak } from '../utauPcm.js';
import type { BakedEntry } from './bake.js';
import {
  consonantLengthFactor,
  consonantLevelDb,
  consonantLevelDbByVowel,
  nextTask,
  renderSliced,
  renderTandokuEntry,
  scaleConsonantBody,
  voicebankFiles,
  voicebankFilesAsync,
  type BuildOptions,
  type EntryOverride,
  type PreparedTandoku,
  type TandokuSettings,
  type VoicebankFile,
} from './build.js';
import { checkVoicebank, type CheckIssue, type VoicebankCheck } from './check.js';
import {
  KOREAN_CODA_LIST,
  KOREAN_ONSET_LIST,
  KOREAN_TANDOKU,
  KOREAN_VOWELS,
  KOREAN_VOWEL_FORMANTS,
  koreanVowelFields,
  type KoreanVowel,
} from './korean.js';
import { batchimOto, otoProblems, standaloneConsonantOto, standaloneCvOto, type OtoEntry } from './oto.js';
import { renderPhonemeSequence, type PhonemeBoundary } from './sequence.js';
import { toMaterialNoiseMap, toPreparedVowelSourceMap, validateExtraVowelSources } from './sourceManager.js';

/**
 * Korean C+V voicebank builder matching `OpenUtau.Plugin.KoreanCplusV.KoreanCVPhonemizer`
 * (`SODAsoo07/UTAU_C-V_Korean`):
 * - 18 onset consonants with `"- "` prefix (`- g` .. `- h`, plain `s`/`ss` with no `sh` split)
 * - 18 vowels (7 monophthongs + 11 diphthongs, `weo -> wo`, `eui -> ui`, `yae` sharing `ye`)
 *   registered with both bare `v` and `"- v"` aliases
 * - 49 batchim aliases (`{vowel} {FINAL}`, uppercase `K N T L M P NG`)
 * - 7 release aliases (`{vowel} R`)
 */

const SR = UTAU_SAMPLE_RATE;

const MONOPHTHONGS: readonly KoreanVowel[] = ['a', 'eo', 'o', 'u', 'eu', 'i', 'e'];
const FINAL_UPPER: Record<string, string> = {
  k: 'K',
  n: 'N',
  t: 'T',
  l: 'L',
  m: 'M',
  p: 'P',
  ng: 'NG',
};

const ONSETS = KOREAN_ONSET_LIST.filter(o => o.jamo !== 'ㅇ');
const BATCHIM_ENTRIES = KOREAN_TANDOKU.filter(e => Boolean(e.coda));

const cpvInitialRoman = (jamo: string, fallback: string): string => {
  if (jamo === 'ㄲ') return 'kk';
  if (jamo === 'ㄸ') return 'tt';
  if (jamo === 'ㅃ') return 'pp';
  return fallback;
};

const cpvVowelAlias = (koreanRoman: string): string => {
  if (koreanRoman === 'weo') return 'wo';
  if (koreanRoman === 'eui') return 'ui';
  return koreanRoman;
};

const isSustainedSpec = (spec: ConsonantSpec): boolean => {
  if (spec.family === 'voiceless-fricative' || spec.family === 'voiced-fricative') return true;
  if (spec.family === 'sonorant') {
    const totalMs = spec.segments.reduce((acc, s) => acc + s.durationMs, 0);
    return totalMs >= 45;
  }
  return false;
};

function applyConsonantOverride(baseSpec: ConsonantSpec, override: EntryOverride | undefined): ConsonantSpec {
  if (!override) return baseSpec;
  const spec = override.consonant ? { ...override.consonant, id: baseSpec.id } : baseSpec;
  const scale = override.consonantScale ?? 1;
  const gain = override.consonantGainDb ?? 0;
  if (scale === 1 && gain === 0) return spec;
  return {
    ...spec,
    segments: spec.segments.map(s => ({ ...s, durationMs: s.durationMs * scale, levelDb: s.levelDb + gain })),
  };
}

function findKoreanOnsetOverride(overrides: Record<string, EntryOverride>, onsetJamo: string, onsetRoman: string): EntryOverride | undefined {
  const hasConsonantEdit = (o: EntryOverride | undefined) =>
    Boolean(o && (o.consonant || o.consonantScale !== undefined || o.consonantGainDb !== undefined));
  const candidates = [`${onsetRoman}a`, `${onsetRoman}eo`, `${onsetRoman}o`];
  for (const alias of candidates) {
    if (hasConsonantEdit(overrides[alias])) return overrides[alias];
  }
  const rowEntries = KOREAN_TANDOKU.filter(e => e.row === `ko-${onsetJamo}` && !e.coda);
  for (const e of rowEntries) {
    if (hasConsonantEdit(overrides[e.alias])) return overrides[e.alias];
  }
  return undefined;
}

/** Every alias emitted by a Korean C+V voicebank. */
export function koreanCpvRequiredAliases(): string[] {
  const out: string[] = [];
  for (const o of ONSETS) out.push(`- ${cpvInitialRoman(o.jamo, o.roman)}`);
  for (const v of KOREAN_VOWELS) {
    const alias = cpvVowelAlias(v.roman);
    out.push(alias, `- ${alias}`);
    if (alias === 'ye') out.push('yae', '- yae');
  }
  for (const tail of MONOPHTHONGS) {
    for (const c of KOREAN_CODA_LIST) {
      out.push(`${tail} ${FINAL_UPPER[c.roman] ?? c.roman.toUpperCase()}`);
    }
  }
  for (const tail of MONOPHTHONGS) out.push(`${tail} R`);
  return out;
}

/** Number of unique WAV files generated for Korean C+V. */
export function koreanCpvFileCount(): number {
  return ONSETS.length + KOREAN_VOWELS.length + BATCHIM_ENTRIES.length + MONOPHTHONGS.length;
}

interface RenderedCpvItem {
  stem: string;
  label: string;
  kind: 'initial' | 'vowel' | 'batchim' | 'release';
  samples: Float32Array;
  phonemes: PhonemeBoundary[];
  aliases: string[];
  sustained?: boolean;
  batchimSustained?: boolean;
}

export interface KoreanCpvBuildResult {
  files: VoicebankFile[];
  filesAsync: (options?: BuildOptions) => Promise<VoicebankFile[] | null>;
  items: Array<RenderedCpvItem & { otos: OtoEntry[] }>;
  oto: OtoEntry[];
  gain: number;
  check: VoicebankCheck;
}

type CpvTask =
  | { kind: 'initial'; index: number; onset: (typeof ONSETS)[number] }
  | { kind: 'vowel'; index: number; vowel: (typeof KOREAN_VOWELS)[number] }
  | { kind: 'batchim'; index: number; entry: (typeof BATCHIM_ENTRIES)[number] }
  | { kind: 'release'; index: number; tail: KoreanVowel };

function makeTasks(): CpvTask[] {
  const tasks: CpvTask[] = [];
  ONSETS.forEach((onset, index) => tasks.push({ kind: 'initial', index, onset }));
  KOREAN_VOWELS.forEach((vowel, index) => tasks.push({ kind: 'vowel', index, vowel }));
  BATCHIM_ENTRIES.forEach((entry, index) => tasks.push({ kind: 'batchim', index, entry }));
  MONOPHTHONGS.forEach((tail, index) => tasks.push({ kind: 'release', index, tail }));
  return tasks;
}

function renderTask(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  task: CpvTask,
  baked: Record<string, BakedEntry>,
): RenderedCpvItem {
  const baseCtx = {
    vowelSource: prepared.vowelSource,
    vowelSources: toPreparedVowelSourceMap(prepared),
    vowelMaterialNoises: toMaterialNoiseMap(prepared),
    consonantNoise: prepared.consonantNoise,
    consonantNoises: prepared.consonantNoises,
    consonantClips: prepared.consonantClips,
    consonantSourceMode: settings.consonantSourceMode,
    consonantClipScale: consonantLengthFactor(settings, settings.level),
    materialNoise: prepared.materialNoise,
    level: settings.level,
    material: settings.material,
    rawVowelDirect: settings.rawVowelDirect, directVowelKeys: settings.directVowelKeys, vowelTiltDb: settings.vowelTiltDb, vowelBreathiness: settings.vowelBreathiness, vowelTone: settings.vowelTone, transitionScale: settings.transitionScale,
    vowelRmsDb: settings.vowelRmsDb,
    vowelMode: settings.vowelMode,
    vowelTracts: settings.vowelTracts,
    koreanVowelTracts: settings.koreanVowelTracts,
    formantScale: settings.formantScale,
    consonantLevelDb: consonantLevelDb(prepared, settings, settings.level),
    consonantLevelDbByVowel: consonantLevelDbByVowel(prepared, settings, settings.level),
  };

  if (task.kind === 'initial') {
    const o = task.onset;
    const roman = cpvInitialRoman(o.jamo, o.roman);
    const base = o.spec(false);
    if (!base) throw new Error(`missing Korean onset spec for ${o.jamo}`);
    const override = findKoreanOnsetOverride(settings.overrides, o.jamo, o.roman);
    const spec = scaleConsonantBody(applyConsonantOverride(base, override), consonantLengthFactor(settings, settings.level));
    const leadMs = Math.max(40, Math.min(120, settings.leadMs));
    const tailMs = Math.max(80, settings.tailMs);
    const r = renderPhonemeSequence(
      [
        { kind: 'rest', ms: leadMs },
        { kind: 'consonant', id: o.locus ?? o.roman, spec },
        { kind: 'rest', ms: tailMs },
      ],
      {
        ...baseCtx,
        seed: (settings.seed * 7919 + 6100 + task.index * 977) >>> 0,
      },
    );
    return {
      stem: `ko_cpv_init_${roman}`,
      label: `- ${roman}`,
      kind: 'initial',
      samples: r.samples,
      phonemes: r.phonemes,
      aliases: [`- ${roman}`],
      sustained: isSustainedSpec(spec),
    };
  }

  if (task.kind === 'vowel') {
    const v = task.vowel;
    const alias = cpvVowelAlias(v.roman);
    const fields = koreanVowelFields(v.roman)!;
    const override = settings.overrides[v.roman] ?? settings.overrides[alias];
    const vowelMs = override?.vowelMs ?? settings.vowelMs;
    const r = renderPhonemeSequence(
      [
        { kind: 'rest', ms: settings.leadMs },
        {
          kind: 'vowel',
          vowel: fields.vowel,
          vowelKey: fields.korean,
          ms: vowelMs,
          formants: fields.formants,
          glide: fields.glide,
          korean: fields.korean,
          tract: override?.tract,
        },
        { kind: 'rest', ms: settings.tailMs },
      ],
      {
        ...baseCtx,
        level: override?.level ?? settings.level,
        seed: override?.seed ?? ((settings.seed * 7919 + 6200 + task.index * 977) >>> 0),
      },
    );
    const aliases = alias === 'ye' ? ['ye', '- ye', 'yae', '- yae'] : [alias, `- ${alias}`];
    return {
      stem: `ko_cpv_v_${alias}`,
      label: alias,
      kind: 'vowel',
      samples: r.samples,
      phonemes: r.phonemes,
      aliases,
    };
  }

  if (task.kind === 'batchim') {
    const e = task.entry;
    const r = renderTandokuEntry(prepared, e, settings, baked[e.alias]);
    const finalUpper = FINAL_UPPER[e.column ?? ''] ?? (e.column ?? '').toUpperCase();
    const tail = e.korean ?? 'a';
    return {
      stem: `ko_cpv_batchim_${tail}_${finalUpper}`,
      label: `${tail} ${finalUpper}`,
      kind: 'batchim',
      samples: r.samples,
      phonemes: r.phonemes,
      aliases: [`${tail} ${finalUpper}`],
      batchimSustained: Boolean(e.coda?.sustained),
    };
  }

  // Release: "{vowel} R"
  const tail = task.tail;
  const fields = koreanVowelFields(tail)!;
  const r = renderPhonemeSequence(
    [
      { kind: 'rest', ms: Math.max(80, Math.min(150, settings.leadMs)) },
      {
        kind: 'vowel',
        vowel: fields.vowel,
        vowelKey: tail,
        ms: Math.max(240, Math.round(settings.vowelMs * 0.6)),
        formants: KOREAN_VOWEL_FORMANTS[tail],
        korean: tail,
      },
      { kind: 'rest', ms: Math.max(200, settings.tailMs) },
    ],
    {
      ...baseCtx,
      seed: (settings.seed * 7919 + 6400 + task.index * 977) >>> 0,
    },
  );
  return {
    stem: `ko_cpv_rel_${tail}`,
    label: `${tail} R`,
    kind: 'release',
    samples: r.samples,
    phonemes: r.phonemes,
    aliases: [`${tail} R`],
  };
}

function makeItemOtos(item: RenderedCpvItem): OtoEntry[] {
  const filename = `${item.stem}.wav`;
  if (item.kind === 'initial') {
    return item.aliases.map(alias =>
      standaloneConsonantOto(filename, alias, item.phonemes, SR, item.samples.length, {
        sustained: Boolean(item.sustained),
        leadPadMs: 8,
      }),
    );
  }
  if (item.kind === 'vowel') {
    return item.aliases.map(alias => standaloneCvOto(filename, alias, item.phonemes, SR));
  }
  if (item.kind === 'batchim') {
    return item.aliases.map(alias =>
      batchimOto(filename, alias, item.phonemes, SR, Boolean(item.batchimSustained)),
    );
  }
  // Release "{v} R": offset inside steady vowel, preutter near fade-out, cutoff into silence.
  const vowel = item.phonemes.find(p => p.kind === 'vowel');
  if (!vowel) throw new Error(`no vowel in ${filename}`);
  const toMs = (s: number) => (s / SR) * 1000;
  const round1 = (v: number) => Math.round(v * 10) / 10;
  const fileMs = toMs(item.samples.length);
  const start = toMs(vowel.start);
  const end = toMs(vowel.end);
  const off = Math.max(start + 70, end - 190);
  const preAt = end - 55;
  const fixEnd = Math.min(fileMs - 8, end + 15);
  const cutEnd = Math.min(fileMs - 1, end + 110);
  const pre = Math.max(2, preAt - off);
  const ovl = Math.min(35, Math.max(5, pre / 2));
  return item.aliases.map(alias => ({
    filename,
    alias,
    offsetMs: round1(off),
    consonantMs: round1(Math.max(pre + 5, fixEnd - off)),
    cutoffMs: round1(-(cutEnd - off)),
    preutterMs: round1(pre),
    overlapMs: round1(Math.min(ovl, pre - 0.5)),
  }));
}

function assembleKoreanCpv(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  rendered: RenderedCpvItem[],
): KoreanCpvBuildResult {
  let peak = 0;
  for (const r of rendered) for (const v of r.samples) peak = Math.max(peak, Math.abs(v));
  const gain = gainForPeak(peak, -1);
  for (const r of rendered) for (let i = 0; i < r.samples.length; i++) r.samples[i] *= gain;

  const items = rendered.map(r => ({ ...r, otos: makeItemOtos(r) }));
  const oto = items.flatMap(it => it.otos);

  const vowelAndBatchim = items.filter(it => it.kind === 'vowel' || it.kind === 'batchim');
  const baseCheck = checkVoicebank(
    vowelAndBatchim.map(it => ({
      alias: it.aliases[0],
      samples: it.samples,
      sampleRate: SR,
      phonemes: it.phonemes,
      family: null,
      oto: it.otos[0],
    })),
    prepared.analysis,
    { vowelMode: settings.vowelMode, tailLengthSamples: prepared.vowelSource.tail.length },
  );
  const issues: CheckIssue[] = [...baseCheck.issues, ...validateExtraVowelSources(prepared, settings.vowelMode)];

  for (const it of items) {
    if (it.kind === 'initial' || it.kind === 'release') {
      let itemPeak = 0;
      for (const v of it.samples) itemPeak = Math.max(itemPeak, Math.abs(v));
      if (itemPeak >= 0.999) {
        issues.push({ severity: 'error', code: 'clipped', alias: it.label, message: `Peak ${itemPeak.toFixed(3)} reaches full scale.` });
      }
      if (it.kind === 'initial') {
        const c = it.phonemes.find(p => p.kind === 'consonant');
        const cSamples = c ? it.samples.subarray(c.start, c.end) : it.samples;
        let sumSq = 0;
        for (let i = 0; i < cSamples.length; i++) sumSq += cSamples[i] * cSamples[i];
        const db = 10 * Math.log10(sumSq / Math.max(1, cSamples.length) + 1e-20);
        if (db < -60) {
          issues.push({ severity: 'error', code: 'silent', alias: it.label, message: `Consonant is nearly silent (${db.toFixed(1)} dBFS).` });
        }
      }
      const fileMs = (it.samples.length / SR) * 1000;
      for (const o of it.otos) {
        for (const problem of otoProblems(o, fileMs)) {
          issues.push({ severity: 'error', code: 'oto-invalid', alias: o.alias, message: `oto.ini: ${problem}.` });
        }
      }
    }
  }

  const have = new Set(oto.map(o => o.alias));
  for (const alias of koreanCpvRequiredAliases()) {
    if (!have.has(alias)) {
      issues.push({ severity: 'error', code: 'missing', alias, message: 'Korean C+V alias is missing from the bank.' });
    }
  }

  const check: VoicebankCheck = {
    errors: issues.filter(i => i.severity === 'error').length,
    warnings: issues.filter(i => i.severity === 'warning').length,
    issues,
  };

  let files: VoicebankFile[] | null = null;
  const wavs = () => items.map(it => ({ stem: it.stem, samples: it.samples, phonemes: it.phonemes }));
  const extraDocs = (): VoicebankFile[] => [
    {
      path: 'reclist.txt',
      bytes: new TextEncoder().encode(`${items.map(it => `${it.stem}\t${it.aliases.join(' / ')}`).join('\r\n')}\r\n`),
    },
  ];

  return {
    get files() {
      return (files ??= [...voicebankFiles(settings, wavs(), oto, 'ko-cpv'), ...extraDocs()]);
    },
    filesAsync: async (options?: BuildOptions) => {
      if (files) return files;
      const made = await voicebankFilesAsync(settings, wavs(), oto, 'ko-cpv', options);
      return made ? (files = [...made, ...extraDocs()]) : null;
    },
    items,
    oto,
    gain,
    check,
  };
}

export function buildKoreanCpvVoicebank(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  baked: Record<string, BakedEntry> = {},
): KoreanCpvBuildResult {
  const tasks = makeTasks();
  return assembleKoreanCpv(prepared, settings, tasks.map(t => renderTask(prepared, settings, t, baked)));
}

export async function buildKoreanCpvVoicebankAsync(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  baked: Record<string, BakedEntry> = {},
  options: BuildOptions = {},
): Promise<KoreanCpvBuildResult | null> {
  const tasks = makeTasks();
  const rendered = await renderSliced(tasks, t => renderTask(prepared, settings, t, baked), options);
  if (!rendered) return null;
  await nextTask();
  return options.signal?.cancelled ? null : assembleKoreanCpv(prepared, settings, rendered);
}
