import { encodeShiftJis } from './sjis.js';
import { UTAU_SAMPLE_RATE, gainForPeak } from '../utauPcm.js';
import { indexBakedCvsForSequence, type BakedEntry } from './bake.js';
import {
  cellConsonantSpec,
  consonantLengthFactor,
  consonantLevelDb,
  consonantLevelDbByVowel,
  renderTandokuEntry,
  renderSliced,
  nextTask,
  scaleConsonantBody,
  voicebankFiles,
  voicebankFilesAsync,
  type BuildOptions,
  type PreparedTandoku,
  type RenderedEntry,
  type TandokuSettings,
  type VoicebankFile,
} from './build.js';
import { checkSeams, checkVoicebank, type CheckIssue, type SeamSample, type VoicebankCheck } from './check.js';
import { JAPANESE_TANDOKU, type TandokuEntry } from './japanese.js';
import type { KoreanVowel } from './korean.js';
import { otoProblems, standaloneCvOto, type OtoEntry } from './oto.js';
import { buildJapanesePresampBytes } from './presamp.js';
import { renderPhonemeSequence, VV_OVERLAP_MS, type Phoneme, type PhonemeBoundary } from './sequence.js';
import { toMaterialNoiseMap, toPreparedVowelSourceMap, validateExtraVowelSources } from './sourceManager.js';

/**
 * Japanese CVVC (M4): the standalone CV files plus recording lines that supply the VC
 * ("a k"), VV ("a い") and ending ("a R") aliases OpenUtau's Japanese CVVC / presamp
 * phonemizers look for. The renderer is the M2 phoneme-sequence renderer; only the list and
 * this oto template are CVVC-specific.
 */

/** Vowel names in VC/VV/ending aliases; 'n' is ん. */
export type CvvcVowel = 'a' | 'i' | 'u' | 'e' | 'o' | 'n';
export const CVVC_VOWELS: CvvcVowel[] = ['a', 'i', 'u', 'e', 'o', 'n'];

/** The mora a vowel name stands for as a plain note (VV targets and line separators). */
export const PLAIN: Record<CvvcVowel, string> = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お', n: 'ん' };

/**
 * VC consonant classes, as the phonemizers name them, and the mora each is recorded before.
 * Palatalized moras (き, に ...) get their own class ("a ky"): the vowel heads somewhere else.
 */
export const VC_CLASSES: Array<{ name: string; before: string }> = [
  { name: 'k', before: 'か' }, { name: 'ky', before: 'き' }, { name: 'g', before: 'が' }, { name: 'gy', before: 'ぎ' },
  { name: 's', before: 'さ' }, { name: 'sh', before: 'し' }, { name: 'z', before: 'ざ' }, { name: 'j', before: 'じ' },
  { name: 't', before: 'た' }, { name: 'ch', before: 'ち' }, { name: 'ts', before: 'つ' }, { name: 'd', before: 'だ' },
  { name: 'n', before: 'な' }, { name: 'ny', before: 'に' }, { name: 'h', before: 'は' }, { name: 'hy', before: 'ひ' },
  { name: 'f', before: 'ふ' }, { name: 'b', before: 'ば' }, { name: 'by', before: 'び' }, { name: 'p', before: 'ぱ' },
  { name: 'py', before: 'ぴ' }, { name: 'm', before: 'ま' }, { name: 'my', before: 'み' }, { name: 'r', before: 'ら' },
  { name: 'ry', before: 'り' }, { name: 'y', before: 'や' }, { name: 'w', before: 'わ' }, { name: 'v', before: 'ヴ' },
];

const byAlias = (alias: string): TandokuEntry => {
  const e = JAPANESE_TANDOKU.find(x => x.alias === alias);
  if (!e) throw new Error(`no mora ${alias}`);
  return e;
};

/** Japanese vowel name a mora ends on. */
export function moraVowel(e: TandokuEntry): CvvcVowel {
  return (e.vowel ?? 'n') as CvvcVowel;
}

/** Vowel name for shared CVVC rendering, including Korean's merged vowel classes. */
export function moraKoreanVowel(e: TandokuEntry): CvvcVowel | KoreanVowel {
  return e.korean ?? e.vowel ?? 'n';
}

/** VC class of a mora's consonant, or null for a plain vowel / ん. */
export function vcClass(e: TandokuEntry): string | null {
  if (!e.consonant) return null;
  if (e.vc) return e.vc;
  const special: Record<string, string> = { き: 'ky', ぎ: 'gy', に: 'ny', ひ: 'hy', み: 'my', り: 'ry', び: 'by', ぴ: 'py', し: 'sh', ち: 'ch', じ: 'j', ぢ: 'j', つ: 'ts', ふ: 'f', ず: 'z', づ: 'z' };
  return special[e.alias] ?? e.consonant;
}

/** Every VC, VV and ending alias a complete CVVC bank has. */
export function cvvcRequiredAliases(): string[] {
  const out: string[] = [];
  for (const v of CVVC_VOWELS) {
    for (const c of VC_CLASSES) out.push(`${v} ${c.name}`);
    for (const w of CVVC_VOWELS) out.push(`${v} ${PLAIN[w]}`);
    out.push(`${v} R`);
  }
  return out;
}

export interface CvvcLine {
  /** File stem, ASCII. */
  name: string;
  morae: TandokuEntry[];
}

/**
 * The recording list: per preceding vowel V, lines "V X1 V X2 V ..." (あかあきあ...) where the
 * X run through every VC class and every plain vowel, `perLine` targets to a line. Each V→X
 * pair yields one VC or VV alias; each line's last V yields "V R".
 */
export function cvvcReclist(perLine = 8): CvvcLine[] {
  const lines: CvvcLine[] = [];
  for (const v of CVVC_VOWELS) {
    const sep = byAlias(PLAIN[v]);
    const targets = [...VC_CLASSES.map(c => byAlias(c.before)), ...CVVC_VOWELS.map(w => byAlias(PLAIN[w]))];
    for (let i = 0, k = 1; i < targets.length; i += perLine, k++) {
      const morae: TandokuEntry[] = [sep];
      for (const t of targets.slice(i, i + perLine)) morae.push(t, sep);
      lines.push({ name: `cvvc_${v}_${k}`, morae });
    }
  }
  return lines;
}

export function cvvcLinePhonemes(line: CvvcLine, settings: TandokuSettings): Phoneme[] {
  const vowelMs = Math.max(300, Math.round(settings.vowelMs * 0.8));
  const out: Phoneme[] = [{ kind: 'rest', ms: settings.leadMs }];
  for (const m of line.morae) {
    if (m.consonant) {
      const spec = cellConsonantSpec(m, settings.overrides[m.alias]);
      out.push({ kind: 'consonant', id: m.consonant, spec: spec && scaleConsonantBody(spec, consonantLengthFactor(settings, settings.level)) });
    }
    out.push(m.vowel ? { kind: 'vowel', vowel: m.vowel, vowelKey: m.vowelKey ?? m.korean ?? m.vowel, ms: vowelMs, formants: m.formants, glide: m.glide, offGlide: m.offGlide, korean: m.korean } : { kind: 'moraic-nasal', ms: vowelMs });
    if (m.coda) out.push({ kind: 'consonant', id: m.coda.id, spec: m.coda.spec });
  }
  // A long tail: the ending aliases reach into the silence after the last vowel.
  out.push({ kind: 'rest', ms: Math.max(250, settings.tailMs) });
  return out;
}

export interface MoraSpan {
  entry: TandokuEntry;
  consonantStart: number | null;
  voicedStart: number;
  voicedEnd: number;
}

/** Groups the renderer's boundaries back into morae (rests dropped). */
export function moraSpans(line: CvvcLine, phonemes: PhonemeBoundary[]): MoraSpan[] {
  const sounding = phonemes.filter(p => p.kind !== 'rest');
  const spans: MoraSpan[] = [];
  let k = 0;
  for (const entry of line.morae) {
    const consonant = entry.consonant ? sounding[k++] : null;
    const voiced = sounding[k++];
    if (!voiced || (entry.consonant && consonant?.kind !== 'consonant')) throw new Error(`line ${line.name} does not match its phonemes`);
    spans.push({ entry, consonantStart: consonant ? consonant.start : null, voicedStart: voiced.start, voicedEnd: voiced.end });
  }
  return spans;
}

export interface CvvcOto {
  oto: OtoEntry;
  kind: 'vc' | 'vv' | 'end';
  /** Samples of the alias's vowel part, for the seam check: the vowel before a VC, the new vowel of a VV. */
  vowelFrom: number;
  vowelTo: number;
  /** The vowel that region holds. */
  vowel: CvvcVowel | KoreanVowel;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export interface CvvcAliasRules {
  vcAlias: (previous: TandokuEntry, next: TandokuEntry) => string | null;
  vvAliases: (previous: TandokuEntry, next: TandokuEntry) => string[];
}

/**
 * oto entries for one rendered line, from where the renderer placed each sound:
 * - VC "a k": offset in the steady vowel, preutterance at the vowel→consonant boundary, ends a
 *   little into the consonant (in the closure for stops, into the noise for fricatives).
 * - VV "a い": preutterance where the crossfade ends, fixed through the glide, the new vowel to
 *   its end (it is the note's own sound, so it must stretch like a CV vowel).
 * - "a R": the vowel's tail into silence.
 */
export function cvvcLineOto(filename: string, line: CvvcLine, phonemes: PhonemeBoundary[], sampleRate: number, rules?: CvvcAliasRules): CvvcOto[] {
  const ms = (samples: number) => (samples / sampleRate) * 1000;
  const smp = (msValue: number) => Math.round((msValue / 1000) * sampleRate);
  const spans = moraSpans(line, phonemes);
  const out: CvvcOto[] = [];
  const entry = (alias: string, offset: number, consonant: number, cutoffEnd: number, preutter: number, overlap: number): OtoEntry => ({
    filename,
    alias,
    offsetMs: round1(offset),
    consonantMs: round1(consonant - offset),
    cutoffMs: round1(-(cutoffEnd - offset)),
    preutterMs: round1(preutter - offset),
    overlapMs: round1(overlap),
  });

  spans.forEach((cur, k) => {
    const v = moraKoreanVowel(cur.entry);
    const steadyFrom = ms(cur.voicedStart) + 80;
    const next = spans[k + 1];
    if (!next) {
      // Ending: the last vowel fades out into the tail.
      const b = ms(cur.voicedEnd);
      const offset = Math.max(steadyFrom, b - 200);
      out.push({ kind: 'end', vowel: v, vowelFrom: smp(offset), vowelTo: smp(b - 60), oto: entry(`${v} R`, offset, b + 20, b + 120, b - 60, Math.min(40, (b - 60 - offset) / 2)) });
      return;
    }
    const cls = rules ? rules.vcAlias(cur.entry, next.entry) : vcClass(next.entry);
    if (cls && next.consonantStart !== null) {
      const b = ms(next.consonantStart);
      const consonantMs = ms(next.voicedStart) - b;
      const end = b + Math.min(60, consonantMs * 0.5);
      const offset = Math.max(steadyFrom, b - 160);
      out.push({
        kind: 'vc',
        vowel: v,
        vowelFrom: smp(offset),
        vowelTo: smp(b - 50),
        oto: entry(`${v} ${cls}`, offset, b + Math.min(25, (end - b) * 0.6), end, b, Math.min(30, (b - offset) / 3)),
      });
    } else {
      const w = moraKoreanVowel(next.entry);
      const b = ms(next.voicedStart);
      const crossStart = b - VV_OVERLAP_MS;
      const offset = Math.max(steadyFrom, crossStart - 120);
      const nextEnd = ms(next.voicedEnd) - 60;
      for (const alias of rules ? rules.vvAliases(cur.entry, next.entry) : [`${v} ${PLAIN[w as CvvcVowel]}`]) out.push({
        kind: 'vv',
        vowel: w,
        vowelFrom: smp(b + 100),
        vowelTo: smp(Math.min(nextEnd, b + 300)),
        oto: entry(alias, offset, b + 80, nextEnd, b, Math.min(40, (b - offset) / 2)),
      });
    }
  });
  return out;
}

export interface RenderedLine {
  line: CvvcLine;
  samples: Float32Array;
  phonemes: PhonemeBoundary[];
}

export function renderCvvcLine(
  prepared: PreparedTandoku,
  line: CvvcLine,
  settings: TandokuSettings,
  index: number,
  bakedCvs?: Record<string, BakedEntry>,
): RenderedLine {
  const r = renderPhonemeSequence(cvvcLinePhonemes(line, settings), {
    vowelSource: prepared.vowelSource,
    vowelSources: toPreparedVowelSourceMap(prepared),
    vowelMaterialNoises: toMaterialNoiseMap(prepared),
    consonantNoise: prepared.consonantNoise,
    consonantNoises: prepared.consonantNoises,
    consonantClips: prepared.consonantClips,
    bakedCvs,
    consonantSourceMode: settings.consonantSourceMode,
    consonantClipScale: consonantLengthFactor(settings, settings.level),
    materialNoise: prepared.materialNoise,
    level: settings.level,
    material: settings.material,
    rawVowelDirect: settings.rawVowelDirect,
    directVowelKeys: settings.directVowelKeys,
    vowelTiltDb: settings.vowelTiltDb,
    vowelBreathiness: settings.vowelBreathiness,
    vowelTone: settings.vowelTone,
    transitionScale: settings.transitionScale,
    vowelRmsDb: settings.vowelRmsDb,
    vowelMode: settings.vowelMode,
    vowelTracts: settings.vowelTracts,
    koreanVowelTracts: settings.koreanVowelTracts,
    formantScale: settings.formantScale,
    consonantLevelDb: consonantLevelDb(prepared, settings, settings.level),
    consonantLevelDbByVowel: consonantLevelDbByVowel(prepared, settings, settings.level),
    seed: settings.lineSeeds?.[line.name] ?? ((settings.seed * 7919 + 1000 + index * 977) >>> 0),
  });
  return { line, samples: r.samples, phonemes: r.phonemes };
}

export interface CvvcBuildResult {
  files: VoicebankFile[];
  /** The same files made in slices with progress; null when cancelled. */
  filesAsync: (options?: BuildOptions) => Promise<VoicebankFile[] | null>;
  cv: Array<RenderedEntry & { oto: OtoEntry }>;
  lines: Array<RenderedLine & { otos: CvvcOto[] }>;
  /** Every oto entry in the bank: CV, "- CV", VC, VV, endings. */
  oto: OtoEntry[];
  gain: number;
  check: VoicebankCheck;
}

/**
 * What each vowel sounds like in this bank, for the seam check: the vowel sustained for 1.5 s
 * (a whole pass of the source loop), scaled by the bank gain. Between strengths 0 and 5 a
 * found-sound vowel shimmers slowly along its loop; a join anywhere inside that range is not a
 * seam, so VC/VV/VCV vowel parts are compared with the closest moment of this reference.
 */
export function bankVowelReferences(prepared: PreparedTandoku, settings: TandokuSettings, gain: number): Record<CvvcVowel, Float32Array> {
  const refs = {} as Record<CvvcVowel, Float32Array>;
  for (const v of CVVC_VOWELS) {
    const r = renderPhonemeSequence([
      { kind: 'rest', ms: 50 },
      v === 'n' ? { kind: 'moraic-nasal', ms: 1500 } : { kind: 'vowel', vowel: v, vowelKey: v, ms: 1500 },
      { kind: 'rest', ms: 50 },
    ], { vowelSource: prepared.vowelSource, vowelSources: toPreparedVowelSourceMap(prepared), level: settings.level, material: settings.material, rawVowelDirect: settings.rawVowelDirect, directVowelKeys: settings.directVowelKeys, vowelRmsDb: settings.vowelRmsDb, vowelMode: settings.vowelMode, vowelTracts: settings.vowelTracts, formantScale: settings.formantScale, seed: settings.seed });
    const voiced = r.phonemes[1];
    // Skip the source attack (a vowel after silence starts with it) and the fade-out.
    const part = r.samples.slice(voiced.start + Math.round(0.4 * UTAU_SAMPLE_RATE), voiced.end - Math.round(0.06 * UTAU_SAMPLE_RATE));
    for (let i = 0; i < part.length; i++) part[i] *= gain;
    refs[v] = part;
  }
  return refs;
}

export function buildCvvcVoicebank(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  baked: Record<string, BakedEntry> = {},
  reclist: CvvcLine[] = cvvcReclist(),
): CvvcBuildResult {
  const cv = JAPANESE_TANDOKU.map(entry => renderTandokuEntry(prepared, entry, settings, baked[entry.alias]));
  const bakedSeq = indexBakedCvsForSequence(baked, JAPANESE_TANDOKU);
  const rendered = reclist.map((line, i) => renderCvvcLine(prepared, line, settings, i, bakedSeq));
  return assembleCvvc(prepared, settings, reclist, cv, rendered);
}

/** buildCvvcVoicebank without freezing the page: renders in slices; null when cancelled. */
export async function buildCvvcVoicebankAsync(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  baked: Record<string, BakedEntry> = {},
  reclist: CvvcLine[] = cvvcReclist(),
  options: BuildOptions = {},
): Promise<CvvcBuildResult | null> {
  const total = JAPANESE_TANDOKU.length + reclist.length;
  const cv = await renderSliced(JAPANESE_TANDOKU, entry => renderTandokuEntry(prepared, entry, settings, baked[entry.alias]), options, 0, total);
  if (!cv) return null;
  const bakedSeq = indexBakedCvsForSequence(baked, JAPANESE_TANDOKU);
  const rendered = await renderSliced(reclist, (line, i) => renderCvvcLine(prepared, line, settings, i, bakedSeq), options, cv.length, total);
  if (!rendered) return null;
  await nextTask();
  return options.signal?.cancelled ? null : assembleCvvc(prepared, settings, reclist, cv, rendered);
}

function assembleCvvc(prepared: PreparedTandoku, settings: TandokuSettings, reclist: CvvcLine[], cv: RenderedEntry[], rendered: RenderedLine[]): CvvcBuildResult {

  // One gain for CV files and lines alike, so VC/VV aliases join CVs at the same loudness.
  let peak = 0;
  for (const x of [...cv.map(r => r.samples), ...rendered.map(r => r.samples)]) for (const v of x) peak = Math.max(peak, Math.abs(v));
  const gain = gainForPeak(peak, -1);
  for (const x of [...cv.map(r => r.samples), ...rendered.map(r => r.samples)]) for (let i = 0; i < x.length; i++) x[i] *= gain;

  const cvWithOto = cv.map(r => ({ ...r, oto: standaloneCvOto(`${r.entry.roman}.wav`, r.entry.alias, r.phonemes, UTAU_SAMPLE_RATE) }));
  // "- か": the same CV as a phrase start (the standalone files already begin in silence).
  const startOto = cvWithOto.map(r => ({ ...r.oto, alias: `- ${r.oto.alias}` }));

  // First occurrence of each alias wins (each line is built so its V→X pairs are the designed ones).
  const seen = new Set([...cvWithOto.map(r => r.oto.alias), ...startOto.map(o => o.alias)]);
  const lines = rendered.map(r => {
    const otos = cvvcLineOto(`${r.line.name}.wav`, r.line, r.phonemes, UTAU_SAMPLE_RATE).filter(o => {
      if (seen.has(o.oto.alias)) return false;
      seen.add(o.oto.alias);
      return true;
    });
    return { ...r, otos };
  });
  const oto = [...cvWithOto.map(r => r.oto), ...startOto, ...lines.flatMap(l => l.otos.map(o => o.oto))];

  // 음원 점검: the CV checks, then the lines' own problems and the CV↔VC seams.
  const cvCheck = checkVoicebank(cvWithOto.map(r => ({
    alias: r.entry.alias,
    samples: r.samples,
    sampleRate: UTAU_SAMPLE_RATE,
    phonemes: r.phonemes,
    family: cellConsonantSpec(r.entry, settings.overrides[r.entry.alias])?.family ?? null,
    oto: r.oto,
  })), prepared.analysis, { vowelMode: settings.vowelMode, tailLengthSamples: prepared.vowelSource.tail.length });
  const issues: CheckIssue[] = [...cvCheck.issues, ...validateExtraVowelSources(prepared, settings.vowelMode)];
  for (const l of lines) {
    let linePeak = 0;
    for (const v of l.samples) linePeak = Math.max(linePeak, Math.abs(v));
    if (linePeak >= 0.999) issues.push({ severity: 'error', code: 'clipped', alias: l.line.name, message: `Peak ${linePeak.toFixed(3)} reaches full scale.` });
    const fileMs = (l.samples.length / UTAU_SAMPLE_RATE) * 1000;
    for (const o of l.otos) for (const problem of otoProblems(o.oto, fileMs)) {
      issues.push({ severity: 'error', code: 'oto-invalid', alias: o.oto.alias, message: `oto.ini: ${problem}.` });
    }
  }
  const have = new Set(oto.map(o => o.alias));
  for (const alias of cvvcRequiredAliases()) {
    if (!have.has(alias)) issues.push({ severity: 'error', code: 'missing', alias, message: 'CVVC alias is missing from the bank.' });
  }
  const refs = bankVowelReferences(prepared, settings, gain);
  const seams: SeamSample[] = lines.flatMap(l => l.otos.filter(o => o.kind !== 'end').map(o => ({
    alias: o.oto.alias,
    part: l.samples.subarray(o.vowelFrom, o.vowelTo),
    reference: refs[o.vowel as CvvcVowel] ?? null,
    sampleRate: UTAU_SAMPLE_RATE,
  })));
  issues.push(...checkSeams(seams));
  const check: VoicebankCheck = {
    errors: issues.filter(i => i.severity === 'error').length,
    warnings: issues.filter(i => i.severity === 'warning').length,
    issues,
  };

  // The files (wav + frq encoding) are made when first asked for: the check alone doesn't need them.
  let files: VoicebankFile[] | null = null;
  const wavs = () => [
    ...cvWithOto.map(r => ({ stem: r.entry.roman, samples: r.samples, phonemes: r.phonemes })),
    ...lines.map(l => ({ stem: l.line.name, samples: l.samples, phonemes: l.phonemes })),
  ];
  // The recording list and presamp.ini (for classic UTAU / presamp CVVC compatibility).
  const reclistFile = () => ({ path: 'reclist.txt', bytes: encodeShiftJis(`${reclist.map(l => `${l.name}\t${l.morae.map(m => m.alias).join('')}`).join('\r\n')}\r\n`) });
  const presampFile = () => ({ path: 'presamp.ini', bytes: buildJapanesePresampBytes() });
  return {
    get files() { return (files ??= [...voicebankFiles(settings, wavs(), oto, 'cvvc'), reclistFile(), presampFile()]); },
    filesAsync: async (options?: BuildOptions) => {
      if (files) return files;
      const made = await voicebankFilesAsync(settings, wavs(), oto, 'cvvc', options);
      return made ? (files = [...made, reclistFile(), presampFile()]) : null;
    },
    cv: cvWithOto,
    lines,
    oto,
    gain,
    check,
  };
}
