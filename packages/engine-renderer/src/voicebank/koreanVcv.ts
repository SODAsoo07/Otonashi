import { KOREAN_CODAS } from '../consonant/presets-ko.js';
import type { ConsonantSpec, VowelFormants } from '../consonant/types.js';
import { UTAU_SAMPLE_RATE, gainForPeak } from '../utauPcm.js';
import { indexBakedCvsForSequence, type BakedEntry } from './bake.js';
import {
  cellConsonantSpec,
  consonantLengthFactor,
  consonantLevelDb,
  consonantLevelDbByVowel,
  renderSliced,
  renderTandokuEntry,
  scaleConsonantBody,
  voicebankFiles,
  voicebankFilesAsync,
  type BuildOptions,
  type PreparedTandoku,
  type TandokuSettings,
  type VoicebankFile,
} from './build.js';
import { checkSeams, checkVoicebank, type CheckIssue, type SeamSample, type VoicebankCheck } from './check.js';
import { moraKoreanVowel, type CvvcLine } from './cvvc.js';
import type { TandokuEntry } from './japanese.js';
import { KOREAN_CODA_LIST, KOREAN_TANDOKU, KOREAN_VOWEL_FORMANTS, type KoreanVowel } from './korean.js';
import { batchimOto, otoProblems, type OtoEntry } from './oto.js';
import { renderPhonemeSequence, VV_OVERLAP_MS, type Phoneme, type PhonemeBoundary } from './sequence.js';
import { toMaterialNoiseMap, toPreparedVowelSourceMap, validateExtraVowelSources } from './sourceManager.js';

/**
 * Korean VCV (연속음) voicebank builder targeting `OpenUtau.Plugin.Builtin.KoreanVCVPhonemizer`:
 * - 323 word-initial / post-obstruent-batchim starts: "- {onset}{vowel}" (k/t/p codas reuse "- CV")
 * - 2,261 vowel-preceded VCVs: "{a|eo|o|u|eu|i|e} {onset}{vowel}"
 * - 1,292 sonorant-batchim-preceded VCVs: "{n|m|ng|l} {onset}{vowel}"
 * - 49 batchim aliases: "{a|eo|o|u|eu|i|e} {k|n|t|l|m|p|ng}"
 * - 14 release aliases: "{vowel} R" (7) + "{coda} R" (7)
 * Total: 3,939 aliases, UTF-8 oto.ini.
 *
 * Contextual Korean phonology applied on continuous VCV lines (not on word-initial "- CV"):
 * - Lenis ㄱ/ㄷ/ㅂ/ㅈ after a vowel or sonorant batchim undergo intervocalic voicing
 *   (ㄱ uses the A/B-verified velar-pinch F1 profile; ㄷ/ㅂ/ㅈ use the verified C profiles).
 * - ㄹ after ㄹ batchim ("l r*") undergoes lateralization to a sustained alveolar lateral [lː].
 */

const SR = UTAU_SAMPLE_RATE;
const TAILS: readonly KoreanVowel[] = ['a', 'eo', 'o', 'u', 'eu', 'i', 'e'];
const SONORANT_CODAS = ['n', 'm', 'ng', 'l'] as const;
type SonorantCoda = (typeof SONORANT_CODAS)[number];
const SONORANT_JAMO: Record<SonorantCoda, string> = { n: 'ㄴ', m: 'ㅁ', ng: 'ㅇ', l: 'ㄹ' };
const CODA_LOCUS: Record<string, string> = { k: 'k', n: 'n', t: 't', l: 'r', m: 'm', p: 'p', ng: 'k' };
const UPPER_FORMANT_DEFAULTS = { f4: 3500, f5: 4500, b1: 80, b2: 100, b3: 150, b4: 250, b5: 300 };

const KOREAN_CV_ENTRIES: TandokuEntry[] = KOREAN_TANDOKU.filter(e => !e.coda);
const KOREAN_BATCHIM_ENTRIES: TandokuEntry[] = KOREAN_TANDOKU.filter(e => Boolean(e.coda));
const PLAIN_VOWEL_ENTRY: Record<KoreanVowel, TandokuEntry> = Object.fromEntries(
  TAILS.map(v => [v, KOREAN_CV_ENTRIES.find(e => e.alias === v)!]),
) as Record<KoreanVowel, TandokuEntry>;

const SH_GAINS = { a2: null, a3: 0, a4: -6, a5: -12, a6: -20, ab: null };
const LENIS_VOICING_JAMO = new Set(['ㄱ', 'ㄷ', 'ㅂ', 'ㅈ']);
const SONORANT_CODA_MS = 160;
const VELAR_PINCH_GLIDE_MS = 40;

const round1 = (v: number) => Math.round(v * 10) / 10;

function onsetJamoOf(entry: TandokuEntry): string {
  return entry.row.startsWith('ko-') ? entry.row.slice(3) : '';
}

function makeFormants(f1: number, f2: number, f3: number): VowelFormants {
  return { f1, f2, f3, ...UPPER_FORMANT_DEFAULTS };
}

/**
 * Vowel-adaptive voiced velar [g] profile (A/B-verified F1 parameters on /a/:
 * closure 24 ms @ -22 dB voiceBar -> compact burst 8 ms @ -8 dB -> 12 ms voicing @ -10 dB
 * with F2/F3 pinch and open F1 to avoid both alveolar /d/ and nasal /n/ perception).
 */
function velarContext(target: TandokuEntry): {
  spec: ConsonantSpec;
  cvPinch: VowelFormants | undefined;
  vcPinch: VowelFormants | undefined;
  useCustomGlide: boolean;
} {
  const vf = target.formants ?? KOREAN_VOWEL_FORMANTS[target.korean ?? 'a'];
  const refF = target.glide ?? vf;
  const isFront = refF.f2 > 1650;
  const burstPeakHz = isFront
    ? Math.round(Math.max(2000, Math.min(2850, (refF.f2 + refF.f3) * 0.5 - 150)))
    : Math.round(Math.max(1250, Math.min(1800, refF.f2 + 250)));
  const burstLowpassHz = isFront
    ? Math.min(5000, burstPeakHz + 1800)
    : Math.min(3600, Math.max(2600, burstPeakHz + 1650));

  const pinchF2 = isFront ? Math.round(refF.f2 + 40) : Math.round(refF.f2 + 80);
  const pinchF3 = isFront
    ? Math.round(Math.min(refF.f3, pinchF2 + 520))
    : Math.round(Math.max(pinchF2 + 450, Math.min(refF.f3 - 400, 1950 + (refF.f2 - 1300) * 0.35)));
  const cvF1 = Math.round(Math.max(260, Math.min(560, refF.f1 * 0.65)));

  const spec: ConsonantSpec = {
    id: 'ㄱ',
    family: 'voiced-stop',
    segments: [
      { kind: 'closure', durationMs: 24, levelDb: -22, voiceBar: true },
      { kind: 'burst', durationMs: 8, levelDb: -8, shape: 'compact', peakHz: burstPeakHz, lowpassHz: burstLowpassHz },
      { kind: 'voicing', durationMs: 12, levelDb: -10, formants: [Math.max(240, cvF1 - 20), pinchF2, pinchF3], toVowel: true, nasal: false, dip: false },
    ],
  };

  // Monophthongs use the explicit fast 40 ms velar-pinch CV/VC glide; diphthongs keep their own y/w/eu on-glide.
  const useCustomGlide = !target.glide;
  return {
    spec,
    cvPinch: useCustomGlide ? makeFormants(cvF1, pinchF2, pinchF3) : undefined,
    vcPinch: makeFormants(Math.round(refF.f1 * 0.95), pinchF2, Math.min(refF.f3 - 200, pinchF3 + 30)),
    useCustomGlide,
  };
}

/** A/B-verified voiced lenis specs (F1 for ㄱ; C for ㄷ/ㅂ/ㅈ). */
function contextualKoreanConsonant(
  entry: TandokuEntry,
  baseSpec: ConsonantSpec,
  prevKind: 'start' | 'vowel' | 'nasal' | 'lateral',
): {
  spec: ConsonantSpec;
  locusId: string;
  cvPinch?: VowelFormants;
  vcPinch?: VowelFormants;
  useCustomGlide?: boolean;
} {
  const jamo = onsetJamoOf(entry);
  const locusId = entry.consonant ?? 'k';
  if (prevKind === 'start') {
    return { spec: baseSpec, locusId };
  }

  // ㄹ after ㄹ batchim -> sustained alveolar lateral [lː] (verified C).
  if (prevKind === 'lateral' && jamo === 'ㄹ') {
    return {
      locusId: 'r',
      spec: {
        id: 'ㄹ',
        family: 'sonorant',
        segments: [
          { kind: 'voicing', durationMs: 78, levelDb: -5.5, formants: [320, 1050, 2750], toVowel: true, nasal: false, dip: false },
        ],
      },
    };
  }

  if (!LENIS_VOICING_JAMO.has(jamo)) {
    return { spec: baseSpec, locusId };
  }

  if (jamo === 'ㄱ') {
    const v = velarContext(entry);
    // Use locusId 'h' when driving explicit velar-pinch glide so sequence.ts's default 1575 Hz flat-F3 locus does not override it.
    return {
      spec: v.spec,
      locusId: v.useCustomGlide ? 'h' : locusId,
      cvPinch: v.cvPinch,
      vcPinch: v.vcPinch,
      useCustomGlide: v.useCustomGlide,
    };
  }

  if (jamo === 'ㄷ') {
    return {
      locusId,
      spec: {
        id: 'ㄷ',
        family: 'voiced-stop',
        segments: [
          { kind: 'closure', durationMs: 23, levelDb: -11, voiceBar: true },
          { kind: 'burst', durationMs: 4, levelDb: -22, shape: 'diffuse-rising', peakHz: 3500, lowpassHz: 8000 },
          { kind: 'voicing', durationMs: 14, levelDb: -10, formants: 'vowel', toVowel: true, nasal: false, dip: false },
        ],
      },
    };
  }

  if (jamo === 'ㅂ') {
    return {
      locusId,
      spec: {
        id: 'ㅂ',
        family: 'voiced-stop',
        segments: [
          { kind: 'closure', durationMs: 26, levelDb: -11, voiceBar: true },
          { kind: 'burst', durationMs: 4, levelDb: -24, shape: 'diffuse-falling', peakHz: 1000, lowpassHz: 0 },
          { kind: 'voicing', durationMs: 14, levelDb: -10, formants: 'vowel', toVowel: true, nasal: false, dip: false },
        ],
      },
    };
  }

  // ㅈ -> voiced alveolo-palatal affricate [dʑ] (verified C).
  return {
    locusId,
    spec: {
      id: 'ㅈ',
      family: 'voiced-fricative',
      segments: [
        { kind: 'closure', durationMs: 20, levelDb: -11, voiceBar: true },
        { kind: 'burst', durationMs: 4, levelDb: -20, shape: 'compact', peakHz: 3000, lowpassHz: 0 },
        {
          kind: 'frication',
          durationMs: 28,
          levelDb: -16,
          riseMs: 4,
          fallMs: 8,
          gains: SH_GAINS,
          r5Hz: 4000,
          r6Hz: 6000,
          highpassHz: 2000,
          lowpassHz: 8800,
          voicingDepth: 0.9,
          voiceBarDb: -10,
        },
      ],
    },
  };
}

function sustainedCodaSpec(coda: SonorantCoda, durationMs = SONORANT_CODA_MS): ConsonantSpec {
  const base = KOREAN_CODAS[SONORANT_JAMO[coda]];
  return { ...base, segments: base.segments.map(s => ({ ...s, durationMs })) };
}

/** Exact alias list required by OpenUtau's built-in KoreanVCVPhonemizer (3,939 aliases). */
export function koreanVcvRequiredAliases(): string[] {
  const out: string[] = [];
  for (const e of KOREAN_CV_ENTRIES) out.push(`- ${e.alias}`);
  for (const v of TAILS) for (const e of KOREAN_CV_ENTRIES) out.push(`${v} ${e.alias}`);
  for (const c of SONORANT_CODAS) for (const e of KOREAN_CV_ENTRIES) out.push(`${c} ${e.alias}`);
  for (const b of KOREAN_BATCHIM_ENTRIES) out.push(b.alias);
  for (const v of TAILS) out.push(`${v} R`);
  for (const c of KOREAN_CODA_LIST) out.push(`${c.roman} R`);
  return out;
}

export interface KoreanVcvLine extends CvvcLine {
  kind: 'vowel' | 'sonorant';
  coda?: SonorantCoda;
}

/**
 * Recording list for Korean VCV:
 * - Vowel-preceded lines (`ko_vcv_v_001`..): greedy packing of all 323 starts + 2,261 V->CV pairs + 7 V R endings.
 * - Sonorant-preceded lines (`ko_vcv_{n|m|ng|l}_001`..): packs 8 `{coda} -> CV` pairs per line with a leading carrier vowel.
 */
export function koreanVcvReclist(maxMorae = 8): KoreanVcvLine[] {
  const left = new Map<KoreanVowel, TandokuEntry[]>(TAILS.map(v => [v, [...KOREAN_CV_ENTRIES]]));
  const starts = new Set(KOREAN_CV_ENTRIES.map(e => e.alias));
  const endings = new Set<KoreanVowel>(TAILS);
  const remaining = (v: KoreanVowel) => left.get(v)!.length;
  const busiest = () => [...TAILS].sort((a, b) => remaining(b) - remaining(a))[0];
  const vowelOf = (e: TandokuEntry): KoreanVowel => (e.korean ?? 'a') as KoreanVowel;
  const lines: KoreanVcvLine[] = [];

  let idx = 1;
  while (TAILS.some(v => remaining(v) > 0) || starts.size > 0) {
    let first: TandokuEntry;
    if (starts.size > 0) {
      const candidates = KOREAN_CV_ENTRIES.filter(e => starts.has(e.alias));
      first = candidates.reduce((best, e) => (remaining(vowelOf(e)) > remaining(vowelOf(best)) ? e : best), candidates[0]);
    } else {
      first = PLAIN_VOWEL_ENTRY[busiest()];
    }
    starts.delete(first.alias);
    const morae: TandokuEntry[] = [first];
    let state = vowelOf(first);
    while (morae.length < maxMorae) {
      const options = left.get(state)!;
      if (options.length > 0) {
        let pick = 0;
        for (let i = 1; i < options.length; i++) {
          const v = vowelOf(options[i]);
          const best = vowelOf(options[pick]);
          if (remaining(v) - (v === state ? 1 : 0) > remaining(best) - (best === state ? 1 : 0)) pick = i;
        }
        const [x] = options.splice(pick, 1);
        morae.push(x);
        state = vowelOf(x);
        continue;
      }
      const target = busiest();
      if (remaining(target) === 0) break;
      const hop = PLAIN_VOWEL_ENTRY[target];
      const list = left.get(state)!;
      const at = list.findIndex(e => e.alias === hop.alias);
      if (at >= 0) list.splice(at, 1);
      morae.push(hop);
      state = target;
    }
    endings.delete(state);
    lines.push({ name: `ko_vcv_v_${String(idx++).padStart(3, '0')}`, kind: 'vowel', morae });
  }
  for (const v of endings) {
    lines.push({ name: `ko_vcv_v_${String(idx++).padStart(3, '0')}`, kind: 'vowel', morae: [PLAIN_VOWEL_ENTRY[v]] });
  }

  for (const coda of SONORANT_CODAS) {
    let n = 1;
    for (let i = 0; i < KOREAN_CV_ENTRIES.length; i += maxMorae) {
      lines.push({
        name: `ko_vcv_${coda}_${String(n++).padStart(3, '0')}`,
        kind: 'sonorant',
        coda,
        morae: KOREAN_CV_ENTRIES.slice(i, i + maxMorae),
      });
    }
  }
  return lines;
}

export interface KoreanVcvOto {
  oto: OtoEntry;
  kind: 'start' | 'vcv' | 'end' | 'batchim' | 'coda-end';
  vowelFrom: number;
  vowelTo: number;
  vowel: KoreanVowel | null;
}

export interface KoreanVcvLineResult {
  line: KoreanVcvLine;
  samples: Float32Array;
  phonemes: PhonemeBoundary[];
  otos: KoreanVcvOto[];
  rerollable?: boolean;
}

export interface KoreanVcvBuildResult {
  files: VoicebankFile[];
  filesAsync: (options?: BuildOptions) => Promise<VoicebankFile[] | null>;
  lines: KoreanVcvLineResult[];
  oto: OtoEntry[];
  gain: number;
  check: VoicebankCheck;
  lineIssues: Record<string, CheckIssue[]>;
}

function buildLinePhonemes(line: KoreanVcvLine, settings: TandokuSettings): Phoneme[] {
  const vowelMs = Math.max(300, Math.round(settings.vowelMs * 0.8));
  const lenFactor = consonantLengthFactor(settings, settings.level);
  const out: Phoneme[] = [{ kind: 'rest', ms: Math.max(40, settings.leadMs) }];

  if (line.kind === 'vowel') {
    const resolved = line.morae.map((m, k) => {
      const prevKind = k === 0 ? 'start' : 'vowel';
      const base = m.consonant ? cellConsonantSpec(m, settings.overrides[m.alias]) : undefined;
      const ctx = base ? contextualKoreanConsonant(m, base, prevKind) : null;
      return { m, ctx };
    });

    resolved.forEach(({ m, ctx }, k) => {
      const next = resolved[k + 1];
      if (ctx && m.consonant) {
        out.push({
          kind: 'consonant',
          id: ctx.locusId,
          spec: scaleConsonantBody(ctx.spec, lenFactor),
        });
      }
      // If the next mora is a voiced velar [g] with explicit pinch, keep current vowel F1 open and pinch F2/F3.
      const nextVcPinch = !m.glide && next?.ctx?.vcPinch && next.ctx.useCustomGlide ? next.ctx.vcPinch : undefined;
      const vf = m.formants ?? KOREAN_VOWEL_FORMANTS[m.korean ?? 'a'];
      const offGlide = nextVcPinch
        ? makeFormants(Math.round(vf.f1 * 0.95), nextVcPinch.f2, Math.min(vf.f3 - 200, nextVcPinch.f3))
        : undefined;
      const useVelarGlide = Boolean(ctx?.useCustomGlide && ctx.cvPinch);
      out.push({
        kind: 'vowel',
        vowel: m.vowel ?? 'a',
        vowelKey: m.korean ?? 'a',
        ms: vowelMs,
        formants: m.formants,
        glide: useVelarGlide ? ctx!.cvPinch : m.glide,
        glideMs: useVelarGlide ? VELAR_PINCH_GLIDE_MS : undefined,
        offGlide,
        korean: m.korean,
        tract: settings.overrides[m.alias]?.tract,
      });
    });
    out.push({ kind: 'rest', ms: Math.max(250, settings.tailMs) });
    return out;
  }

  // Sonorant-batchim line: carrier "a", then (coda -> cv)*
  const coda = line.coda!;
  const codaSpec = sustainedCodaSpec(coda);
  const prevKind = coda === 'l' ? 'lateral' : 'nasal';
  out.push({
    kind: 'vowel',
    vowel: 'a',
    vowelKey: 'a',
    ms: 200,
    formants: KOREAN_VOWEL_FORMANTS.a,
    korean: 'a',
  });
  for (const m of line.morae) {
    out.push({ kind: 'consonant', id: CODA_LOCUS[coda], spec: codaSpec });
    const base = m.consonant ? cellConsonantSpec(m, settings.overrides[m.alias]) : undefined;
    const ctx = base ? contextualKoreanConsonant(m, base, prevKind) : null;
    if (ctx && m.consonant) {
      out.push({
        kind: 'consonant',
        id: ctx.locusId,
        spec: scaleConsonantBody(ctx.spec, lenFactor),
      });
    }
    const useVelarGlide = Boolean(ctx?.useCustomGlide && ctx.cvPinch);
    out.push({
      kind: 'vowel',
      vowel: m.vowel ?? 'a',
      vowelKey: m.korean ?? 'a',
      ms: vowelMs,
      formants: m.formants,
      glide: useVelarGlide ? ctx!.cvPinch : m.glide,
      glideMs: useVelarGlide ? VELAR_PINCH_GLIDE_MS : undefined,
      korean: m.korean,
      tract: settings.overrides[m.alias]?.tract,
    });
  }
  out.push({ kind: 'rest', ms: Math.max(120, settings.tailMs) });
  return out;
}

function makeOtoEntry(filename: string, alias: string, offset: number, fixedEnd: number, cutoffEnd: number, preutter: number, overlap: number, fileMs: number): OtoEntry {
  const safeOffset = Math.max(0, Math.min(fileMs - 20, offset));
  const safeCutoffEnd = Math.max(safeOffset + 15, Math.min(fileMs - 1, cutoffEnd));
  const safePreutter = Math.max(safeOffset + 2, Math.min(safeCutoffEnd - 6, preutter));
  const safeFixedEnd = Math.max(safePreutter + 4, Math.min(safeCutoffEnd - 2, fixedEnd));
  const preRel = safePreutter - safeOffset;
  const safeOverlap = Math.max(1, Math.min(overlap, preRel - 0.5));
  return {
    filename,
    alias,
    offsetMs: round1(safeOffset),
    consonantMs: round1(safeFixedEnd - safeOffset),
    cutoffMs: round1(-(safeCutoffEnd - safeOffset)),
    preutterMs: round1(preRel),
    overlapMs: round1(safeOverlap),
  };
}

function vowelLineOto(filename: string, line: KoreanVcvLine, phonemes: PhonemeBoundary[], sampleRate: number, fileMs: number): KoreanVcvOto[] {
  const ms = (s: number) => (s / sampleRate) * 1000;
  const smp = (m: number) => Math.round((m / 1000) * sampleRate);
  const sounding = phonemes.filter(p => p.kind !== 'rest');
  const spans: Array<{ entry: TandokuEntry; consonantStart: number | null; voicedStart: number; voicedEnd: number }> = [];
  let k = 0;
  for (const entry of line.morae) {
    const consonant = entry.consonant ? sounding[k++] : null;
    const voiced = sounding[k++];
    if (!voiced) throw new Error(`line ${line.name} does not match its phonemes`);
    spans.push({ entry, consonantStart: consonant ? consonant.start : null, voicedStart: voiced.start, voicedEnd: voiced.end });
  }

  const out: KoreanVcvOto[] = [];
  spans.forEach((cur, i) => {
    const vowelStart = ms(cur.voicedStart);
    const cutoff = ms(cur.voicedEnd) - 60;
    if (i === 0) {
      const soundStart = ms(cur.consonantStart ?? cur.voicedStart);
      const offset = Math.max(0, soundStart - 10);
      const pre = vowelStart - offset;
      const overlap = cur.consonantStart !== null ? Math.min(30, Math.max(5, pre / 3)) : Math.min(10, pre);
      out.push({
        kind: 'start',
        vowel: null,
        vowelFrom: 0,
        vowelTo: 0,
        oto: makeOtoEntry(filename, `- ${cur.entry.alias}`, offset, Math.min(cutoff - 20, vowelStart + 60), cutoff, vowelStart, overlap, fileMs),
      });
    } else {
      const prev = spans[i - 1];
      const v = moraKoreanVowel(prev.entry) as KoreanVowel;
      const steadyFrom = ms(prev.voicedStart) + 80;
      const b = cur.consonantStart !== null ? ms(cur.consonantStart) : vowelStart - VV_OVERLAP_MS;
      const offset = Math.max(steadyFrom, b - 150);
      out.push({
        kind: 'vcv',
        vowel: v,
        vowelFrom: smp(offset),
        vowelTo: smp(Math.max(offset + 10, b - 50)),
        oto: makeOtoEntry(filename, `${v} ${cur.entry.alias}`, offset, vowelStart + 60, cutoff, vowelStart, Math.min(40, (b - offset) / 2), fileMs),
      });
    }
    if (i === spans.length - 1) {
      const v = moraKoreanVowel(cur.entry) as KoreanVowel;
      const end = ms(cur.voicedEnd);
      const offset = Math.max(vowelStart + 80, end - 200);
      out.push({
        kind: 'end',
        vowel: v,
        vowelFrom: smp(offset),
        vowelTo: smp(Math.max(offset + 10, end - 60)),
        oto: makeOtoEntry(filename, `${v} R`, offset, end + 20, end + 120, end - 60, Math.min(40, (end - 60 - offset) / 2), fileMs),
      });
    }
  });
  return out;
}

function sonorantLineOto(filename: string, line: KoreanVcvLine, phonemes: PhonemeBoundary[], sampleRate: number, fileMs: number): KoreanVcvOto[] {
  const ms = (s: number) => (s / sampleRate) * 1000;
  const coda = line.coda!;
  const sounding = phonemes.filter(p => p.kind !== 'rest');
  // Skip carrier vowel "a".
  let k = 1;
  const out: KoreanVcvOto[] = [];
  for (const entry of line.morae) {
    const codaPh = sounding[k++];
    const onsetPh = entry.consonant ? sounding[k++] : null;
    const vowelPh = sounding[k++];
    if (!codaPh || !vowelPh) throw new Error(`sonorant line ${line.name} does not match its phonemes`);
    const codaStart = ms(codaPh.start);
    const b = ms(onsetPh ? onsetPh.start : vowelPh.start);
    const vowelStart = ms(vowelPh.start);
    const cutoff = ms(vowelPh.end) - 60;
    const offset = Math.max(codaStart + 18, b - 115);
    const overlap = Math.min(30, Math.max(5, (b - offset) / 2));
    out.push({
      kind: 'vcv',
      vowel: null,
      vowelFrom: 0,
      vowelTo: 0,
      oto: makeOtoEntry(filename, `${coda} ${entry.alias}`, offset, vowelStart + 60, cutoff, vowelStart, overlap, fileMs),
    });
  }
  return out;
}

function vowelReferences(prepared: PreparedTandoku, settings: TandokuSettings, gain: number): Record<KoreanVowel, Float32Array> {
  const refs = {} as Record<KoreanVowel, Float32Array>;
  const nearest: Record<KoreanVowel, 'a' | 'i' | 'u' | 'e' | 'o'> = { a: 'a', eo: 'o', o: 'o', u: 'u', eu: 'u', i: 'i', e: 'e' };
  for (const v of TAILS) {
    const r = renderPhonemeSequence(
      [
        { kind: 'rest', ms: 50 },
        { kind: 'vowel', vowel: nearest[v], vowelKey: v, ms: 1200, formants: KOREAN_VOWEL_FORMANTS[v], korean: v },
        { kind: 'rest', ms: 50 },
      ],
      {
        vowelSource: prepared.vowelSource,
        vowelSources: toPreparedVowelSourceMap(prepared),
        vowelMaterialNoises: toMaterialNoiseMap(prepared),
        consonantNoise: prepared.consonantNoise,
        consonantNoises: prepared.consonantNoises,
        consonantClips: prepared.consonantClips,
        consonantSourceMode: settings.consonantSourceMode,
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
        seed: settings.seed,
      },
    );
    const p = r.phonemes[1];
    const part = r.samples.slice(p.start + Math.round(0.3 * SR), p.end - Math.round(0.06 * SR));
    for (let i = 0; i < part.length; i++) part[i] *= gain;
    refs[v] = part;
  }
  return refs;
}

export interface KoreanVcvBuildOptions extends BuildOptions {
  reclist?: KoreanVcvLine[];
  baked?: Record<string, BakedEntry>;
}

export async function buildKoreanVcvVoicebankAsync(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  options: KoreanVcvBuildOptions = {},
): Promise<KoreanVcvBuildResult | null> {
  const reclist = options.reclist ?? koreanVcvReclist();
  const isCustomSubset = options.reclist !== undefined;
  const batchimList = isCustomSubset ? [] : KOREAN_BATCHIM_ENTRIES;
  const codaRelList = isCustomSubset ? [] : KOREAN_CODA_LIST;
  const total = reclist.length + batchimList.length + codaRelList.length;

  const bakedSeq = indexBakedCvsForSequence(options.baked, KOREAN_TANDOKU);
  const seqBase = {
    vowelSource: prepared.vowelSource,
    vowelSources: toPreparedVowelSourceMap(prepared),
    vowelMaterialNoises: toMaterialNoiseMap(prepared),
    consonantNoise: prepared.consonantNoise,
    consonantNoises: prepared.consonantNoises,
    consonantClips: prepared.consonantClips,
    bakedCvs: bakedSeq,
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

  const renderedLines = await renderSliced(
    reclist,
    (line, i) => {
      const r = renderPhonemeSequence(buildLinePhonemes(line, settings), {
        ...seqBase,
        seed: settings.lineSeeds?.[line.name] ?? ((settings.seed * 7919 + 4100 + i * 977) >>> 0),
      });
      return { line, samples: r.samples, phonemes: r.phonemes };
    },
    options,
    0,
    total,
  );
  if (!renderedLines) return null;

  const renderedBatchim = await renderSliced(
    batchimList,
    e => renderTandokuEntry(prepared, e, settings, options.baked?.[e.alias]),
    options,
    renderedLines.length,
    total,
  );
  if (!renderedBatchim) return null;

  const renderedCodaRel = await renderSliced(
    codaRelList,
    (c, i) => {
      const base = KOREAN_CODAS[c.jamo];
      const spec: ConsonantSpec = c.sustained
        ? { ...base, segments: base.segments.map(s => ({ ...s, durationMs: 220 })) }
        : base;
      const r = renderPhonemeSequence(
        [
          { kind: 'rest', ms: 60 },
          { kind: 'vowel', vowel: 'a', vowelKey: 'a', ms: 220, formants: KOREAN_VOWEL_FORMANTS.a, korean: 'a' },
          { kind: 'consonant', id: CODA_LOCUS[c.roman], spec },
          { kind: 'rest', ms: 200 },
        ],
        {
          ...seqBase,
          bakedCvs: undefined,
          seed: (settings.seed * 7919 + 9100 + i * 977) >>> 0,
        },
      );
      return { coda: c, samples: r.samples, phonemes: r.phonemes };
    },
    options,
    renderedLines.length + renderedBatchim.length,
    total,
  );
  if (!renderedCodaRel) return null;

  // Normalize bank peak to -1 dBFS across all WAVs.
  let peak = 0;
  for (const r of renderedLines) for (const v of r.samples) peak = Math.max(peak, Math.abs(v));
  for (const r of renderedBatchim) for (const v of r.samples) peak = Math.max(peak, Math.abs(v));
  for (const r of renderedCodaRel) for (const v of r.samples) peak = Math.max(peak, Math.abs(v));
  const gain = gainForPeak(peak, -1);
  for (const r of renderedLines) for (let i = 0; i < r.samples.length; i++) r.samples[i] *= gain;
  for (const r of renderedBatchim) for (let i = 0; i < r.samples.length; i++) r.samples[i] *= gain;
  for (const r of renderedCodaRel) for (let i = 0; i < r.samples.length; i++) r.samples[i] *= gain;

  // First occurrence wins for duplicate starts/hops.
  const seen = new Set<string>();
  const lines: KoreanVcvLineResult[] = renderedLines.map(r => {
    const fileMs = (r.samples.length / SR) * 1000;
    const rawOtos = r.line.kind === 'vowel'
      ? vowelLineOto(`${r.line.name}.wav`, r.line, r.phonemes, SR, fileMs)
      : sonorantLineOto(`${r.line.name}.wav`, r.line, r.phonemes, SR, fileMs);
    const otos = rawOtos.filter(o => {
      if (seen.has(o.oto.alias)) return false;
      seen.add(o.oto.alias);
      return true;
    });
    return { ...r, otos, rerollable: true };
  });

  const batchimWavs = renderedBatchim.map(r => {
    const stem = `ko_vcv_bat_${r.entry.roman}`;
    const oto = batchimOto(`${stem}.wav`, r.entry.alias, r.phonemes, SR, Boolean(r.entry.coda?.sustained));
    return { stem, entry: r.entry, samples: r.samples, phonemes: r.phonemes, oto };
  });

  const codaRelWavs = renderedCodaRel.map(r => {
    const stem = `ko_vcv_rel_${r.coda.roman}`;
    const fileMs = (r.samples.length / SR) * 1000;
    const vPh = r.phonemes.find(p => p.kind === 'vowel')!;
    const cPh = r.phonemes.find(p => p.kind === 'consonant')!;
    const ms = (s: number) => (s / SR) * 1000;
    const oto = r.coda.sustained
      ? makeOtoEntry(`${stem}.wav`, `${r.coda.roman} R`, ms(cPh.start) + 20, ms(cPh.end) + 15, ms(cPh.end) + 120, ms(cPh.end) - 55, 25, fileMs)
      : makeOtoEntry(`${stem}.wav`, `${r.coda.roman} R`, Math.max(ms(vPh.start) + 60, ms(vPh.end) - 120), ms(cPh.end) + 10, ms(cPh.end) + 100, ms(cPh.start), 20, fileMs);
    return { stem, coda: r.coda, samples: r.samples, phonemes: r.phonemes, oto };
  });

  const oto: OtoEntry[] = [
    ...lines.flatMap(l => l.otos.map(o => o.oto)),
    ...batchimWavs.map(b => b.oto),
    ...codaRelWavs.map(c => c.oto),
  ];

  const issues: CheckIssue[] = [
    ...checkVoicebank([], prepared.analysis, { vowelMode: settings.vowelMode, tailLengthSamples: prepared.vowelSource.tail.length }).issues,
    ...validateExtraVowelSources(prepared, settings.vowelMode),
  ];
  const lineIssues: Record<string, CheckIssue[]> = {};
  const addLineIssue = (name: string, issue: CheckIssue) => {
    issues.push(issue);
    (lineIssues[name] ??= []).push(issue);
  };

  for (const l of lines) {
    let linePeak = 0;
    for (const v of l.samples) linePeak = Math.max(linePeak, Math.abs(v));
    if (linePeak >= 0.999) addLineIssue(l.line.name, { severity: 'error', code: 'clipped', alias: l.line.name, message: `Peak ${linePeak.toFixed(3)} reaches full scale.` });
    const fileMs = (l.samples.length / SR) * 1000;
    for (const o of l.otos) {
      for (const problem of otoProblems(o.oto, fileMs)) {
        addLineIssue(l.line.name, { severity: 'error', code: 'oto-invalid', alias: o.oto.alias, message: `oto.ini: ${problem}.` });
      }
    }
  }
  for (const b of batchimWavs) {
    const fileMs = (b.samples.length / SR) * 1000;
    for (const problem of otoProblems(b.oto, fileMs)) {
      issues.push({ severity: 'error', code: 'oto-invalid', alias: b.oto.alias, message: `oto.ini: ${problem}.` });
    }
  }
  for (const c of codaRelWavs) {
    const fileMs = (c.samples.length / SR) * 1000;
    for (const problem of otoProblems(c.oto, fileMs)) {
      issues.push({ severity: 'error', code: 'oto-invalid', alias: c.oto.alias, message: `oto.ini: ${problem}.` });
    }
  }

  if (!isCustomSubset) {
    const have = new Set(oto.map(o => o.alias));
    for (const alias of koreanVcvRequiredAliases()) {
      if (!have.has(alias)) issues.push({ severity: 'error', code: 'missing', alias, message: 'Korean VCV alias is missing from the bank.' });
    }
  }

  const refs = vowelReferences(prepared, settings, gain);
  const allSeams: SeamSample[] = [];
  const aliasToLine = new Map<string, string>();
  for (const l of lines) {
    if (l.line.kind !== 'vowel') continue;
    for (const o of l.otos) {
      if (o.kind === 'vcv' && o.vowel) {
        allSeams.push({
          alias: o.oto.alias,
          part: l.samples.subarray(o.vowelFrom, o.vowelTo),
          reference: refs[o.vowel] ?? null,
          sampleRate: SR,
        });
        aliasToLine.set(o.oto.alias, l.line.name);
      }
    }
  }
  for (const issue of checkSeams(allSeams)) {
    const lineName = issue.alias ? aliasToLine.get(issue.alias) : undefined;
    if (lineName) addLineIssue(lineName, issue);
    else issues.push(issue);
  }

  const check: VoicebankCheck = {
    errors: issues.filter(i => i.severity === 'error').length,
    warnings: issues.filter(i => i.severity === 'warning').length,
    issues,
  };

  let cachedFiles: VoicebankFile[] | null = null;
  const wavs = () => [
    ...lines.map(l => ({ stem: l.line.name, samples: l.samples, phonemes: l.phonemes })),
    ...batchimWavs.map(b => ({ stem: b.stem, samples: b.samples, phonemes: b.phonemes })),
    ...codaRelWavs.map(c => ({ stem: c.stem, samples: c.samples, phonemes: c.phonemes })),
  ];
  const reclistFile = (): VoicebankFile => {
    const body = reclist
      .map(l => l.kind === 'vowel'
        ? `${l.name}\t_${l.morae.map(m => m.alias).join('_')}`
        : `${l.name}\ta_${l.morae.map(m => `${l.coda}_${m.alias}`).join('_')}`)
      .join('\r\n');
    return { path: 'reclist.txt', bytes: new TextEncoder().encode(`${body}\r\n`) };
  };

  options.onProgress?.(total, total);
  return {
    get files() {
      return (cachedFiles ??= [...voicebankFiles(settings, wavs(), oto, 'ko-vcv'), reclistFile()]);
    },
    filesAsync: async (fileOptions?: BuildOptions) => {
      if (cachedFiles) return cachedFiles;
      const encoded = await voicebankFilesAsync(settings, wavs(), oto, 'ko-vcv', fileOptions ?? options);
      if (!encoded) return null;
      cachedFiles = [...encoded, reclistFile()];
      return cachedFiles;
    },
    lines,
    oto,
    gain,
    check,
    lineIssues,
  };
}
