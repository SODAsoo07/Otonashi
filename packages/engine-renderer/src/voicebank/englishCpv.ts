import type { ConsonantSpec } from '../consonant/types.js';
import { UTAU_SAMPLE_RATE, gainForPeak } from '../utauPcm.js';
import {
  consonantLengthFactor,
  consonantLevelDb,
  consonantLevelDbByVowel,
  nextTask,
  renderSliced,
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
  ENGLISH_CODA_CONSONANTS,
  ENGLISH_ONSET_CONSONANTS,
  ENGLISH_VOWEL_LIST,
  type EnglishConsonant,
} from './english.js';
import { otoProblems, standaloneConsonantOto, standaloneCvOto, type OtoEntry } from './oto.js';
import { renderPhonemeSequence, type PhonemeBoundary } from './sequence.js';
import { toMaterialNoiseMap, toPreparedVowelSourceMap, validateExtraVowelSources } from './sourceManager.js';

/**
 * English C+V voicebank builder (OpenUtau EN C+V / `en-cPv.yaml`):
 * - 16 standalone vowels (`aa` .. `oy`)
 * - 25 onset consonants (`- C`, plus bare `C` alias on the same WAV for compatibility)
 * - 23 coda consonants (`C -`, plus bare `ng` since `ng` is coda-only)
 */

const SR = UTAU_SAMPLE_RATE;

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

function findEnglishConsonantOverride(overrides: Record<string, EntryOverride>, cId: EnglishConsonant): EntryOverride | undefined {
  const hasConsonantEdit = (o: EntryOverride | undefined) =>
    Boolean(o && (o.consonant || o.consonantScale !== undefined || o.consonantGainDb !== undefined));
  if (hasConsonantEdit(overrides[cId])) return overrides[cId];
  const prefix = `${cId} `;
  for (const [alias, o] of Object.entries(overrides)) {
    if (alias.startsWith(prefix) && hasConsonantEdit(o)) return o;
  }
  return undefined;
}

/** Every alias emitted by an English C+V voicebank (`v`, `- C`, `C`, `C -`). */
export function englishCpvRequiredAliases(): string[] {
  const out: string[] = [];
  for (const v of ENGLISH_VOWEL_LIST) out.push(v.id);
  for (const c of ENGLISH_ONSET_CONSONANTS) out.push(`- ${c.id}`, c.id);
  for (const c of ENGLISH_CODA_CONSONANTS) {
    out.push(`${c.id} -`);
    if (!c.onset) out.push(c.id);
  }
  return out;
}

/** Number of unique WAV files generated for English C+V. */
export function englishCpvFileCount(): number {
  return ENGLISH_VOWEL_LIST.length + ENGLISH_ONSET_CONSONANTS.length + ENGLISH_CODA_CONSONANTS.length;
}

interface RenderedEnCpvItem {
  stem: string;
  label: string;
  kind: 'vowel' | 'onset' | 'coda';
  samples: Float32Array;
  phonemes: PhonemeBoundary[];
  aliases: string[];
  sustained?: boolean;
}

export interface EnglishCpvBuildResult {
  files: VoicebankFile[];
  filesAsync: (options?: BuildOptions) => Promise<VoicebankFile[] | null>;
  items: Array<RenderedEnCpvItem & { otos: OtoEntry[] }>;
  oto: OtoEntry[];
  gain: number;
  check: VoicebankCheck;
}

type EnCpvTask =
  | { kind: 'vowel'; index: number; vowel: (typeof ENGLISH_VOWEL_LIST)[number] }
  | { kind: 'onset'; index: number; consonant: (typeof ENGLISH_ONSET_CONSONANTS)[number] }
  | { kind: 'coda'; index: number; consonant: (typeof ENGLISH_CODA_CONSONANTS)[number] };

function makeTasks(): EnCpvTask[] {
  const tasks: EnCpvTask[] = [];
  ENGLISH_VOWEL_LIST.forEach((vowel, index) => tasks.push({ kind: 'vowel', index, vowel }));
  ENGLISH_ONSET_CONSONANTS.forEach((consonant, index) => tasks.push({ kind: 'onset', index, consonant }));
  ENGLISH_CODA_CONSONANTS.forEach((consonant, index) => tasks.push({ kind: 'coda', index, consonant }));
  return tasks;
}

function renderTask(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  task: EnCpvTask,
): RenderedEnCpvItem {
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
    englishVowelTracts: settings.englishVowelTracts,
    formantScale: settings.formantScale,
    consonantLevelDb: consonantLevelDb(prepared, settings, settings.level),
    consonantLevelDbByVowel: consonantLevelDbByVowel(prepared, settings, settings.level),
  };

  if (task.kind === 'vowel') {
    const v = task.vowel;
    const override = settings.overrides[v.id];
    const r = renderPhonemeSequence(
      [
        { kind: 'rest', ms: settings.leadMs },
        {
          kind: 'vowel',
          vowel: v.nearestJa,
          vowelKey: v.id,
          ms: override?.vowelMs ?? settings.vowelMs,
          formants: v.formants,
          offGlide: v.offGlide,
          tract: override?.tract,
        },
        { kind: 'rest', ms: settings.tailMs },
      ],
      {
        ...baseCtx,
        level: override?.level ?? settings.level,
        seed: override?.seed ?? ((settings.seed * 7919 + 7100 + task.index * 977) >>> 0),
      },
    );
    return {
      stem: `en_cpv_v_${v.id}`,
      label: v.id,
      kind: 'vowel',
      samples: r.samples,
      phonemes: r.phonemes,
      aliases: [v.id],
    };
  }

  const c = task.consonant;
  const isOnset = task.kind === 'onset';
  const override = isOnset ? findEnglishConsonantOverride(settings.overrides, c.id) : undefined;
  const rawSpec = applyConsonantOverride(isOnset ? c.onsetSpec : c.codaSpec, override);
  // Scale onset consonants and sustained codas; keep coda stops crisp (matching ARPAsing).
  const spec = isOnset || c.sustained ? scaleConsonantBody(rawSpec, consonantLengthFactor(settings, settings.level)) : rawSpec;
  const leadMs = Math.max(40, Math.min(120, settings.leadMs));
  const tailMs = Math.max(80, settings.tailMs);
  const r = renderPhonemeSequence(
    [
      { kind: 'rest', ms: leadMs },
      { kind: 'consonant', id: c.locusId, spec },
      { kind: 'rest', ms: tailMs },
    ],
    {
      ...baseCtx,
      seed: (settings.seed * 7919 + (isOnset ? 7200 : 7300) + task.index * 977) >>> 0,
    },
  );
  const aliases = isOnset ? [`- ${c.id}`, c.id] : c.onset ? [`${c.id} -`] : [`${c.id} -`, c.id];
  return {
    stem: isOnset ? `en_cpv_init_${c.id}` : `en_cpv_coda_${c.id}`,
    label: isOnset ? `- ${c.id}` : `${c.id} -`,
    kind: task.kind,
    samples: r.samples,
    phonemes: r.phonemes,
    aliases,
    sustained: c.sustained,
  };
}

function makeItemOtos(item: RenderedEnCpvItem): OtoEntry[] {
  const filename = `${item.stem}.wav`;
  if (item.kind === 'vowel') {
    return item.aliases.map(alias => standaloneCvOto(filename, alias, item.phonemes, SR));
  }
  return item.aliases.map(alias =>
    standaloneConsonantOto(filename, alias, item.phonemes, SR, item.samples.length, {
      sustained: Boolean(item.sustained),
      leadPadMs: 10,
    }),
  );
}

function assembleEnglishCpv(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  rendered: RenderedEnCpvItem[],
): EnglishCpvBuildResult {
  let peak = 0;
  for (const r of rendered) for (const v of r.samples) peak = Math.max(peak, Math.abs(v));
  const gain = gainForPeak(peak, -1);
  for (const r of rendered) for (let i = 0; i < r.samples.length; i++) r.samples[i] *= gain;

  const items = rendered.map(r => ({ ...r, otos: makeItemOtos(r) }));
  const oto = items.flatMap(it => it.otos);

  const vowels = items.filter(it => it.kind === 'vowel');
  const baseCheck = checkVoicebank(
    vowels.map(it => ({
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
    if (it.kind === 'vowel') continue;
    let itemPeak = 0;
    for (const v of it.samples) itemPeak = Math.max(itemPeak, Math.abs(v));
    if (itemPeak >= 0.999) {
      issues.push({ severity: 'error', code: 'clipped', alias: it.label, message: `Peak ${itemPeak.toFixed(3)} reaches full scale.` });
    }
    const c = it.phonemes.find(p => p.kind === 'consonant');
    const cSamples = c ? it.samples.subarray(c.start, c.end) : it.samples;
    let sumSq = 0;
    for (let i = 0; i < cSamples.length; i++) sumSq += cSamples[i] * cSamples[i];
    const db = 10 * Math.log10(sumSq / Math.max(1, cSamples.length) + 1e-20);
    if (db < -60) {
      issues.push({ severity: 'error', code: 'silent', alias: it.label, message: `Consonant is nearly silent (${db.toFixed(1)} dBFS).` });
    }
    const fileMs = (it.samples.length / SR) * 1000;
    for (const o of it.otos) {
      for (const problem of otoProblems(o, fileMs)) {
        issues.push({ severity: 'error', code: 'oto-invalid', alias: o.alias, message: `oto.ini: ${problem}.` });
      }
    }
  }

  const have = new Set(oto.map(o => o.alias));
  for (const alias of englishCpvRequiredAliases()) {
    if (!have.has(alias)) {
      issues.push({ severity: 'error', code: 'missing', alias, message: 'English C+V alias is missing from the bank.' });
    }
  }

  const check: VoicebankCheck = {
    errors: issues.filter(i => i.severity === 'error').length,
    warnings: issues.filter(i => i.severity === 'warning').length,
    issues,
  };

  let files: VoicebankFile[] | null = null;
  const wavs = () => items.map(it => ({ stem: it.stem, samples: it.samples, phonemes: it.phonemes }));
  const reclistFile = (): VoicebankFile => ({
    path: 'reclist.txt',
    bytes: new TextEncoder().encode(`${items.map(it => `${it.stem}\t${it.aliases.join(' / ')}`).join('\r\n')}\r\n`),
  });

  return {
    get files() {
      return (files ??= [...voicebankFiles(settings, wavs(), oto, 'en-cpv'), reclistFile()]);
    },
    filesAsync: async (options?: BuildOptions) => {
      if (files) return files;
      const made = await voicebankFilesAsync(settings, wavs(), oto, 'en-cpv', options);
      return made ? (files = [...made, reclistFile()]) : null;
    },
    items,
    oto,
    gain,
    check,
  };
}

export function buildEnglishCpvVoicebank(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
): EnglishCpvBuildResult {
  const tasks = makeTasks();
  return assembleEnglishCpv(prepared, settings, tasks.map(t => renderTask(prepared, settings, t)));
}

export async function buildEnglishCpvVoicebankAsync(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  options: BuildOptions = {},
): Promise<EnglishCpvBuildResult | null> {
  const tasks = makeTasks();
  const rendered = await renderSliced(tasks, t => renderTask(prepared, settings, t), options);
  if (!rendered) return null;
  await nextTask();
  return options.signal?.cancelled ? null : assembleEnglishCpv(prepared, settings, rendered);
}
