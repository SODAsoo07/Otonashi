import type { ConsonantSpec } from '../consonant/types.js';
import { UTAU_SAMPLE_RATE, gainForPeak } from '../utauPcm.js';
import type { BakedEntry } from './bake.js';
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
import { checkSeams, checkVoicebank, type CheckIssue, type SeamSample, type VoicebankCheck } from './check.js';
import {
  ENGLISH_CC_CLUSTERS,
  ENGLISH_CODA_CONSONANTS,
  ENGLISH_CONSONANTS,
  ENGLISH_ONSET_CONSONANTS,
  ENGLISH_VOWEL_LIST,
  ENGLISH_VOWELS,
  type EnglishConsonant,
  type EnglishVowel,
} from './english.js';
import { otoProblems, type OtoEntry } from './oto.js';
import { renderPhonemeSequence, VV_OVERLAP_MS, type Phoneme, type PhonemeBoundary } from './sequence.js';
import { toMaterialNoiseMap, toPreparedVowelSourceMap, validateExtraVowelSources } from './sourceManager.js';

/**
 * English ARPAsing voicebank format adapter for OpenUtau's built-in `ArpasingPhonemizer`.
 * Reuses the common phoneme-sequence synthesis engine (`renderPhonemeSequence`) and Source Manager
 * (including per-vowel WAV sources), generating compact recording lines, deterministic diphone
 * oto.ini entries, UTF-8 metadata, reclist.txt, and mandatory English CC consonant clusters.
 */

const SR = UTAU_SAMPLE_RATE;

export type ArpasingToken =
  | { kind: 'vowel'; id: EnglishVowel }
  | { kind: 'consonant'; id: EnglishConsonant; role: 'onset' | 'coda' };

export type ArpasingLineKind = 'cv-vc' | 'vv' | 'cc';

export interface ArpasingLine {
  /** Safe ASCII file stem (e.g. arpa_cv_001, arpa_vv_001, arpa_cc_001). */
  name: string;
  kind: ArpasingLineKind;
  tokens: ArpasingToken[];
  /** Human-readable space-separated ARPAbet transcription for reclist.txt and UI. */
  label: string;
}

export type ArpasingDiphoneKind = 'start-v' | 'start-c' | 'v' | 'cv' | 'vc' | 'vv' | 'cc' | 'end-v' | 'end-c';

export interface ArpasingOto {
  oto: OtoEntry;
  kind: ArpasingDiphoneKind;
  /** Optional vowel sample span for seam verification. */
  vowelFrom?: number;
  vowelTo?: number;
  vowel?: EnglishVowel;
  /** For diphthongs, whether the checked vowel span is the nucleus or off-glide. */
  vowelPart?: 'nucleus' | 'offglide';
}

export interface RenderedArpasingLine {
  line: ArpasingLine;
  samples: Float32Array;
  phonemes: PhonemeBoundary[];
}

export interface ArpasingBuildResult {
  files: VoicebankFile[];
  filesAsync: (options?: BuildOptions) => Promise<VoicebankFile[] | null>;
  lines: Array<RenderedArpasingLine & { otos: ArpasingOto[] }>;
  oto: OtoEntry[];
  gain: number;
  check: VoicebankCheck;
  lineIssues: Record<string, CheckIssue[]>;
}

/** Every alias a complete ARPAsing voicebank (with mandatory CC clusters) includes. */
export function arpasingRequiredAliases(): string[] {
  const out: string[] = [];
  for (const v of ENGLISH_VOWEL_LIST) {
    out.push(`- ${v.id}`);
    out.push(v.id);
    out.push(`${v.id} -`);
  }
  for (const c of ENGLISH_ONSET_CONSONANTS) out.push(`- ${c.id}`);
  for (const c of ENGLISH_CODA_CONSONANTS) out.push(`${c.id} -`);
  for (const c of ENGLISH_ONSET_CONSONANTS) {
    for (const v of ENGLISH_VOWEL_LIST) out.push(`${c.id} ${v.id}`);
  }
  for (const v of ENGLISH_VOWEL_LIST) {
    for (const c of ENGLISH_CODA_CONSONANTS) out.push(`${v.id} ${c.id}`);
  }
  for (const v1 of ENGLISH_VOWEL_LIST) {
    for (const v2 of ENGLISH_VOWEL_LIST) out.push(`${v1.id} ${v2.id}`);
  }
  for (const [c1, c2] of ENGLISH_CC_CLUSTERS) {
    out.push(`${c1} ${c2}`);
  }
  return out;
}

const labelOf = (tokens: ArpasingToken[]) => tokens.map(t => t.id).join(' ');

/**
 * Generates the ARPAsing recording list:
 * 1. CV/VC lines: 2 lines per consonant covering all -C, CV, VC, and C- transitions.
 * 2. VV lines: greedy chains covering all 16x16 VV transitions plus all -V, standalone V, and V-.
 * 3. Mandatory CC cluster lines: carrier-framed [ah C1 C2 ah ...] covering every cluster in ENGLISH_CC_CLUSTERS.
 */
export function arpasingReclist(): ArpasingLine[] {
  const lines: ArpasingLine[] = [];
  const vowels = ENGLISH_VOWEL_LIST.map(v => v.id);

  // 1. CV & VC lines (8 vowels per line -> 2 lines per consonant)
  let cvIndex = 0;
  for (const c of Object.values(ENGLISH_CONSONANTS)) {
    for (let half = 0; half < 2; half++) {
      const slice = vowels.slice(half * 8, half * 8 + 8);
      const tokens: ArpasingToken[] = [];
      if (c.onset) {
        for (const v of slice) {
          tokens.push({ kind: 'consonant', id: c.id, role: 'onset' });
          tokens.push({ kind: 'vowel', id: v });
        }
        if (c.coda) {
          tokens.push({ kind: 'consonant', id: c.id, role: 'coda' });
        }
      } else if (c.coda) {
        // Coda-only consonants (e.g. ng): V C V C ... V C
        for (const v of slice) {
          tokens.push({ kind: 'vowel', id: v });
          tokens.push({ kind: 'consonant', id: c.id, role: 'coda' });
        }
      }
      if (tokens.length > 0) {
        cvIndex += 1;
        lines.push({
          name: `arpa_cv_${String(cvIndex).padStart(3, '0')}`,
          kind: 'cv-vc',
          tokens,
          label: labelOf(tokens),
        });
      }
    }
  }

  // 2. VV lines (greedy chain covering every V1 -> V2 pair, every start -V, and every end V-)
  const left = new Map<EnglishVowel, EnglishVowel[]>(vowels.map(v => [v, [...vowels]]));
  const starts = new Set<EnglishVowel>(vowels);
  const endings = new Set<EnglishVowel>(vowels);
  const remaining = (v: EnglishVowel) => left.get(v)!.length;
  const busiest = () => [...vowels].sort((a, b) => remaining(b) - remaining(a))[0];
  let vvIndex = 0;
  const maxVowelsPerLine = 9;

  while (vowels.some(v => remaining(v) > 0) || starts.size > 0) {
    let first: EnglishVowel;
    if (starts.size > 0) {
      const candidates = vowels.filter(v => starts.has(v));
      first = candidates.reduce((best, v) => (remaining(v) > remaining(best) ? v : best), candidates[0]);
    } else {
      first = busiest();
    }
    starts.delete(first);
    const seq: EnglishVowel[] = [first];
    let state = first;
    while (seq.length < maxVowelsPerLine) {
      const options = left.get(state)!;
      if (options.length > 0) {
        let pick = 0;
        for (let i = 1; i < options.length; i++) {
          const v = options[i];
          const best = options[pick];
          if (remaining(v) - (v === state ? 1 : 0) > remaining(best) - (best === state ? 1 : 0)) pick = i;
        }
        const [next] = options.splice(pick, 1);
        seq.push(next);
        state = next;
        continue;
      }
      const target = busiest();
      if (remaining(target) === 0) break;
      const list = left.get(state)!;
      const at = list.indexOf(target);
      if (at >= 0) list.splice(at, 1);
      seq.push(target);
      state = target;
    }
    endings.delete(state);
    vvIndex += 1;
    const tokens: ArpasingToken[] = seq.map(id => ({ kind: 'vowel', id }));
    lines.push({
      name: `arpa_vv_${String(vvIndex).padStart(3, '0')}`,
      kind: 'vv',
      tokens,
      label: labelOf(tokens),
    });
  }
  for (const v of endings) {
    vvIndex += 1;
    const tokens: ArpasingToken[] = [{ kind: 'vowel', id: v }];
    lines.push({
      name: `arpa_vv_${String(vvIndex).padStart(3, '0')}`,
      kind: 'vv',
      tokens,
      label: labelOf(tokens),
    });
  }

  // 3. Mandatory CC cluster lines: carrier vowel 'ah' framing each [C1, C2] pair (6 clusters per line)
  const ccPerLine = 6;
  let ccIndex = 0;
  for (let i = 0; i < ENGLISH_CC_CLUSTERS.length; i += ccPerLine) {
    const chunk = ENGLISH_CC_CLUSTERS.slice(i, i + ccPerLine);
    const tokens: ArpasingToken[] = [{ kind: 'vowel', id: 'ah' }];
    for (const [c1, c2] of chunk) {
      const c1Def = ENGLISH_CONSONANTS[c1];
      tokens.push({ kind: 'consonant', id: c1, role: c1Def.coda ? 'coda' : 'onset' });
      tokens.push({ kind: 'consonant', id: c2, role: 'onset' });
      tokens.push({ kind: 'vowel', id: 'ah' });
    }
    ccIndex += 1;
    lines.push({
      name: `arpa_cc_${String(ccIndex).padStart(3, '0')}`,
      kind: 'cc',
      tokens,
      label: labelOf(tokens),
    });
  }

  return lines;
}

/** Applies easy-edit consonant overrides (spec / scale / gain) from English preview cells to ARPAsing tokens. */
function applyConsonantOverride(baseSpec: ConsonantSpec, override: EntryOverride | undefined): ConsonantSpec {
  if (!override) return baseSpec;
  const spec = override.consonant ? { ...override.consonant, id: baseSpec.id } : baseSpec;
  const scale = override.consonantScale ?? 1;
  const gain = override.consonantGainDb ?? 0;
  if (scale === 1 && gain === 0) return spec;
  return { ...spec, segments: spec.segments.map(s => ({ ...s, durationMs: s.durationMs * scale, levelDb: s.levelDb + gain })) };
}

/** Finds any consonant override matching `${c} ${nextVowel}` first, else bare `${c}`, else any `${c} *` preview cell edit. */
function findEnglishConsonantOverride(
  overrides: Record<string, EntryOverride>,
  cId: EnglishConsonant,
  nextVowel?: EnglishVowel,
): EntryOverride | undefined {
  const hasConsonantEdit = (o: EntryOverride | undefined) =>
    Boolean(o && (o.consonant || o.consonantScale !== undefined || o.consonantGainDb !== undefined));
  if (nextVowel) {
    const exact = overrides[`${cId} ${nextVowel}`];
    if (hasConsonantEdit(exact)) return exact;
  }
  const bare = overrides[cId];
  if (hasConsonantEdit(bare)) return bare;
  const prefix = `${cId} `;
  for (const [alias, o] of Object.entries(overrides)) {
    if (alias.startsWith(prefix) && hasConsonantEdit(o)) return o;
  }
  return undefined;
}

/** Converts an ARPAsing recording line into common-engine `Phoneme[]`. */
export function arpasingLinePhonemes(line: ArpasingLine, settings: TandokuSettings): Phoneme[] {
  const vowelMs = line.kind === 'cc'
    ? 220
    : Math.max(300, Math.round(settings.vowelMs * 0.78));
  const lengthFactor = consonantLengthFactor(settings, settings.level);
  const out: Phoneme[] = [{ kind: 'rest', ms: settings.leadMs }];
  for (let i = 0; i < line.tokens.length; i++) {
    const tok = line.tokens[i];
    if (tok.kind === 'vowel') {
      const def = ENGLISH_VOWELS[tok.id];
      const ownTract = settings.overrides[tok.id]?.tract;
      out.push({
        kind: 'vowel',
        vowel: def.nearestJa,
        vowelKey: def.id,
        ms: vowelMs,
        formants: def.formants,
        offGlide: def.offGlide,
        tract: ownTract,
      });
    } else {
      const def = ENGLISH_CONSONANTS[tok.id];
      const nextTok = line.tokens[i + 1];
      const nextVowel = nextTok?.kind === 'vowel' ? nextTok.id : undefined;
      const override = tok.role === 'onset' ? findEnglishConsonantOverride(settings.overrides, tok.id, nextVowel) : undefined;
      const baseSpec = applyConsonantOverride(tok.role === 'coda' ? def.codaSpec : def.onsetSpec, override);
      // Scale onset consonants with bank consonant length; keep coda stops crisp.
      const spec = tok.role === 'onset' || def.sustained ? scaleConsonantBody(baseSpec, lengthFactor) : baseSpec;
      out.push({ kind: 'consonant', id: def.locusId, spec });
    }
  }
  out.push({ kind: 'rest', ms: Math.max(250, settings.tailMs) });
  return out;
}

export function renderArpasingLine(
  prepared: PreparedTandoku,
  line: ArpasingLine,
  settings: TandokuSettings,
  index: number,
  baked?: Record<string, BakedEntry>,
): RenderedArpasingLine {
  const r = renderPhonemeSequence(arpasingLinePhonemes(line, settings), {
    vowelSource: prepared.vowelSource,
    vowelSources: toPreparedVowelSourceMap(prepared),
    vowelMaterialNoises: toMaterialNoiseMap(prepared),
    consonantNoise: prepared.consonantNoise,
    consonantNoises: prepared.consonantNoises,
    consonantClips: prepared.consonantClips,
    bakedCvs: baked,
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
    englishVowelTracts: settings.englishVowelTracts,
    formantScale: settings.formantScale,
    consonantLevelDb: consonantLevelDb(prepared, settings, settings.level),
    consonantLevelDbByVowel: consonantLevelDbByVowel(prepared, settings, settings.level),
    seed: settings.lineSeeds?.[line.name] ?? ((settings.seed * 7919 + 4000 + index * 977) >>> 0),
  });
  return { line, samples: r.samples, phonemes: r.phonemes };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

function makeSafeOto(
  filename: string,
  alias: string,
  offset: number,
  preutterAt: number,
  fixedEnd: number,
  cutoffEnd: number,
  overlap: number,
  fileMs: number,
): OtoEntry {
  const off = Math.max(0, Math.min(fileMs - 20, offset));
  const pre = Math.max(2, Math.min(fileMs - off - 14, preutterAt - off));
  const ovl = Math.max(0, Math.min(overlap, pre - 0.5));
  const cutEnd = Math.min(fileMs - 1, Math.max(off + pre + 12, cutoffEnd));
  const fixEnd = Math.min(cutEnd - 6, Math.max(off + pre + 5, fixedEnd));
  return {
    filename,
    alias,
    offsetMs: round1(off),
    consonantMs: round1(fixEnd - off),
    cutoffMs: round1(-(cutEnd - off)),
    preutterMs: round1(pre),
    overlapMs: round1(ovl),
  };
}

/**
 * Deterministic oto.ini entries for one rendered ARPAsing line, derived directly from
 * `renderPhonemeSequence`'s exact sample boundaries.
 */
export function arpasingLineOto(
  filename: string,
  line: ArpasingLine,
  phonemes: PhonemeBoundary[],
  sampleRate: number,
  fileSamples: number,
): ArpasingOto[] {
  const toMs = (s: number) => (s / sampleRate) * 1000;
  const toSmp = (m: number) => Math.max(0, Math.min(fileSamples, Math.round((m / 1000) * sampleRate)));
  const fileMs = toMs(fileSamples);
  const sounding = phonemes.filter(p => p.kind !== 'rest');
  if (sounding.length !== line.tokens.length) {
    throw new Error(`ARPAsing line ${line.name} token count (${line.tokens.length}) != phoneme count (${sounding.length})`);
  }

  const out: ArpasingOto[] = [];

  for (let i = 0; i < line.tokens.length; i++) {
    const tok = line.tokens[i];
    const span = sounding[i];
    const start = toMs(span.start);
    const end = toMs(span.end);
    const dur = end - start;

    // Leading silence transitions ("- V", standalone "V", "- C")
    if (i === 0) {
      if (tok.kind === 'vowel') {
        const off = Math.max(0, start - 10);
        const preAt = start;
        const fixEnd = Math.min(end - 50, start + 60);
        const cutEnd = end - 50;
        const ovl = Math.min(10, preAt - off);
        const startOto = makeSafeOto(filename, `- ${tok.id}`, off, preAt, fixEnd, cutEnd, ovl, fileMs);
        out.push({ kind: 'start-v', oto: startOto });
        out.push({ kind: 'v', oto: { ...startOto, alias: tok.id } });
      } else if (ENGLISH_CONSONANTS[tok.id].onset) {
        const off = Math.max(0, start - 12);
        const preAt = start;
        const fixEnd = start + Math.max(10, dur * 0.55);
        const cutEnd = end + 8;
        const ovl = Math.min(8, (preAt - off) / 2);
        out.push({ kind: 'start-c', oto: makeSafeOto(filename, `- ${tok.id}`, off, preAt, fixEnd, cutEnd, ovl, fileMs) });
      }
    }

    // Diphone transitions from token[i] -> token[i + 1]
    if (i + 1 < line.tokens.length) {
      const nextTok = line.tokens[i + 1];
      const nextSpan = sounding[i + 1];
      const nextStart = toMs(nextSpan.start);
      const nextEnd = toMs(nextSpan.end);
      const nextDur = nextEnd - nextStart;

      if (tok.kind === 'consonant' && nextTok.kind === 'vowel') {
        // C V diphone: offset near start of consonant, preutterance on vowel onset, stretchable vowel to cutoff.
        if (ENGLISH_CONSONANTS[tok.id].onset && line.kind !== 'cc') {
          const off = Math.max(0, start - 5);
          const preAt = nextStart;
          const fixEnd = Math.min(nextEnd - 60, nextStart + 60);
          const cutEnd = nextEnd - 50;
          const ovl = Math.min(30, Math.max(5, (preAt - off) / 3));
          const isDip = Boolean(ENGLISH_VOWELS[nextTok.id].offGlide);
          out.push({
            kind: 'cv',
            vowel: nextTok.id,
            vowelPart: 'nucleus',
            vowelFrom: toSmp(nextStart + (isDip ? 40 : 80)),
            vowelTo: toSmp(Math.min(cutEnd, nextStart + (isDip ? 120 : 220))),
            oto: makeSafeOto(filename, `${tok.id} ${nextTok.id}`, off, preAt, fixEnd, cutEnd, ovl, fileMs),
          });
        }
      } else if (tok.kind === 'vowel' && nextTok.kind === 'consonant') {
        // V C diphone: offset in steady vowel, preutterance on V->C boundary, into consonant.
        if (ENGLISH_CONSONANTS[nextTok.id].coda && line.kind !== 'cc') {
          const steadyFrom = start + 70;
          const off = Math.max(steadyFrom, nextStart - 150);
          const preAt = nextStart;
          const cutEnd = Math.min(nextEnd - 4, nextStart + Math.max(30, nextDur * 0.85));
          const fixEnd = nextStart + Math.min(25, Math.max(8, (cutEnd - nextStart) * 0.5));
          const ovl = Math.min(30, Math.max(5, (preAt - off) / 3));
          const isDip = Boolean(ENGLISH_VOWELS[tok.id].offGlide);
          out.push({
            kind: 'vc',
            vowel: tok.id,
            vowelPart: isDip ? 'offglide' : 'nucleus',
            // Keep diphthong seam check cleanly inside the settled off-glide (before the 40 ms VC end-transition).
            vowelFrom: toSmp(Math.max(off, nextStart - (isDip ? 125 : 140))),
            vowelTo: toSmp(nextStart - (isDip ? 60 : 50)),
            oto: makeSafeOto(filename, `${tok.id} ${nextTok.id}`, off, preAt, fixEnd, cutEnd, ovl, fileMs),
          });
        }
      } else if (tok.kind === 'vowel' && nextTok.kind === 'vowel') {
        // V1 V2 diphone: offset in steady V1, preutterance at start of V2, fixed through VV glide, V2 stretchable.
        const steadyFrom = start + 70;
        const crossStart = nextStart - VV_OVERLAP_MS;
        const off = Math.max(steadyFrom, crossStart - 110);
        const preAt = nextStart;
        const cutEnd = nextEnd - 50;
        const fixEnd = Math.min(cutEnd - 40, nextStart + 75);
        const ovl = Math.min(40, Math.max(5, (preAt - off) / 2));
        const isDip = Boolean(ENGLISH_VOWELS[nextTok.id].offGlide);
        out.push({
          kind: 'vv',
          vowel: nextTok.id,
          vowelPart: 'nucleus',
          vowelFrom: toSmp(nextStart + (isDip ? 50 : 90)),
          vowelTo: toSmp(Math.min(cutEnd, nextStart + (isDip ? 130 : 230))),
          oto: makeSafeOto(filename, `${tok.id} ${nextTok.id}`, off, preAt, fixEnd, cutEnd, ovl, fileMs),
        });
      } else if (tok.kind === 'consonant' && nextTok.kind === 'consonant') {
        // Mandatory C1 C2 cluster diphone: offset in C1, preutterance at C1->C2 boundary, ends inside C2.
        const off = start + Math.min(18, dur * 0.25);
        const preAt = nextStart;
        const cutEnd = Math.min(nextEnd - 4, nextStart + Math.max(24, nextDur * 0.85));
        const fixEnd = nextStart + Math.min(24, Math.max(8, (cutEnd - nextStart) * 0.5));
        const ovl = Math.min(20, Math.max(4, (preAt - off) / 3));
        out.push({
          kind: 'cc',
          oto: makeSafeOto(filename, `${tok.id} ${nextTok.id}`, off, preAt, fixEnd, cutEnd, ovl, fileMs),
        });
      }
    }

    // Phrase-ending transitions ("V -", "C -")
    if (i === line.tokens.length - 1) {
      if (tok.kind === 'vowel' && line.kind !== 'cc') {
        const off = Math.max(start + 70, end - 190);
        const preAt = end - 55;
        const fixEnd = end + 15;
        const cutEnd = end + 110;
        const ovl = Math.min(35, Math.max(5, (preAt - off) / 2));
        out.push({ kind: 'end-v', oto: makeSafeOto(filename, `${tok.id} -`, off, preAt, fixEnd, cutEnd, ovl, fileMs) });
      } else if (tok.kind === 'consonant' && ENGLISH_CONSONANTS[tok.id].coda) {
        const off = start + Math.min(12, dur * 0.2);
        const preAt = start + Math.max(15, dur * 0.55);
        const fixEnd = end + 10;
        const cutEnd = end + 80;
        const ovl = Math.min(20, Math.max(4, (preAt - off) / 3));
        out.push({ kind: 'end-c', oto: makeSafeOto(filename, `${tok.id} -`, off, preAt, fixEnd, cutEnd, ovl, fileMs) });
      }
    }
  }

  return out;
}

/**
 * Reference steady vowel stretches for English seam checking (respecting per-vowel WAV sources).
 * Monophthongs have one reference; diphthongs have both nucleus and off-glide steady references.
 */
export function englishVowelReferences(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  gain: number,
): { nucleus: Record<EnglishVowel, Float32Array>; offglide: Partial<Record<EnglishVowel, Float32Array>> } {
  const nucleus = {} as Record<EnglishVowel, Float32Array>;
  const offglide: Partial<Record<EnglishVowel, Float32Array>> = {};
  const vowelSources = toPreparedVowelSourceMap(prepared);

  const renderRef = (vId: EnglishVowel, formants: typeof ENGLISH_VOWELS[EnglishVowel]['formants'], withTract: boolean, sourceKey: EnglishVowel = vId) => {
    const def = ENGLISH_VOWELS[vId];
    const r = renderPhonemeSequence([
      { kind: 'rest', ms: 50 },
      { kind: 'vowel', vowel: def.nearestJa, vowelKey: sourceKey, ms: 1500, formants, tract: withTract ? settings.overrides[vId]?.tract : undefined },
      { kind: 'rest', ms: 50 },
    ], {
      vowelSource: prepared.vowelSource,
      vowelSources,
      level: settings.level,
      material: settings.material,
      rawVowelDirect: settings.rawVowelDirect, directVowelKeys: settings.directVowelKeys, vowelTiltDb: settings.vowelTiltDb, vowelBreathiness: settings.vowelBreathiness, vowelTone: settings.vowelTone, transitionScale: settings.transitionScale,
      vowelRmsDb: settings.vowelRmsDb,
      vowelMode: settings.vowelMode,
      englishVowelTracts: withTract ? settings.englishVowelTracts : undefined,
      formantScale: settings.formantScale,
      seed: settings.seed,
    });
    const voiced = r.phonemes[1];
    const part = r.samples.slice(voiced.start + Math.round(0.4 * SR), voiced.end - Math.round(0.06 * SR));
    for (let i = 0; i < part.length; i++) part[i] *= gain;
    return part;
  };

  const offGlideSourceKeys: Partial<Record<EnglishVowel, EnglishVowel>> = {
    ay: 'iy',
    ey: 'iy',
    oy: 'iy',
    aw: 'uw',
    ow: 'uw',
  };

  for (const v of ENGLISH_VOWEL_LIST) {
    const hasCustomTract = Boolean(settings.englishVowelTracts?.[v.id] || settings.overrides[v.id]?.tract);
    nucleus[v.id] = renderRef(v.id, v.formants, true);
    if (v.offGlide) {
      // If a diphthong has a custom tract shape, its moving tract governs the entire vowel.
      const ogKey = offGlideSourceKeys[v.id];
      const refSourceKey = ogKey && vowelSources?.[ogKey] ? ogKey : v.id;
      offglide[v.id] = hasCustomTract ? nucleus[v.id] : renderRef(v.id, v.offGlide, false, refSourceKey);
    }
  }
  return { nucleus, offglide };
}

export interface ArpasingBuildOptions extends BuildOptions {
  reclist?: ArpasingLine[];
  /** Optional preserved original CV recordings reused on overlapping CV pairs inside recording lines. */
  baked?: Record<string, BakedEntry>;
}

export function buildArpasingVoicebank(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  reclist: ArpasingLine[] = arpasingReclist(),
  baked?: Record<string, BakedEntry>,
): ArpasingBuildResult {
  const rendered = reclist.map((line, i) => renderArpasingLine(prepared, line, settings, i, baked));
  return assembleArpasing(prepared, settings, reclist, rendered);
}

/** Asynchronous sliced ARPAsing build with progress and cancellation. */
export async function buildArpasingVoicebankAsync(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  options: ArpasingBuildOptions = {},
): Promise<ArpasingBuildResult | null> {
  const reclist = options.reclist ?? arpasingReclist();
  const rendered = await renderSliced(
    reclist,
    (line, i) => renderArpasingLine(prepared, line, settings, i, options.baked),
    options,
    0,
    reclist.length,
  );
  if (!rendered) return null;
  await nextTask();
  return options.signal?.cancelled ? null : assembleArpasing(prepared, settings, reclist, rendered);
}

function assembleArpasing(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  reclist: ArpasingLine[],
  rendered: RenderedArpasingLine[],
): ArpasingBuildResult {
  let peak = 0;
  for (const r of rendered) for (const v of r.samples) peak = Math.max(peak, Math.abs(v));
  const gain = gainForPeak(peak, -1);
  for (const r of rendered) for (let i = 0; i < r.samples.length; i++) r.samples[i] *= gain;

  // Deduplicate aliases: first occurrence wins (designed CV/VC/VV/CC lines come in priority order).
  const seen = new Set<string>();
  const lines = rendered.map(r => {
    const otos = arpasingLineOto(`${r.line.name}.wav`, r.line, r.phonemes, SR, r.samples.length).filter(o => {
      if (seen.has(o.oto.alias)) return false;
      seen.add(o.oto.alias);
      return true;
    });
    return { ...r, otos };
  });
  const oto = lines.flatMap(l => l.otos.map(o => o.oto));

  const issues: CheckIssue[] = [
    ...checkVoicebank([], prepared.analysis, { vowelMode: settings.vowelMode, tailLengthSamples: prepared.vowelSource.tail.length }).issues,
    ...validateExtraVowelSources(prepared, settings.vowelMode),
  ];
  const lineIssues: Record<string, CheckIssue[]> = {};
  const add = (lineName: string, issue: CheckIssue) => {
    issues.push(issue);
    (lineIssues[lineName] ??= []).push(issue);
  };

  for (const l of lines) {
    let linePeak = 0;
    for (const v of l.samples) linePeak = Math.max(linePeak, Math.abs(v));
    if (linePeak >= 0.999) {
      add(l.line.name, { severity: 'error', code: 'clipped', alias: l.line.name, message: `Peak ${linePeak.toFixed(3)} reaches full scale.` });
    }
    const fileMs = (l.samples.length / SR) * 1000;
    for (const o of l.otos) {
      for (const problem of otoProblems(o.oto, fileMs)) {
        add(l.line.name, { severity: 'error', code: 'oto-invalid', alias: o.oto.alias, message: `oto.ini: ${problem}.` });
      }
    }
  }

  const have = new Set(oto.map(o => o.alias));
  for (const alias of arpasingRequiredAliases()) {
    if (!have.has(alias)) {
      issues.push({ severity: 'error', code: 'missing', alias, message: 'ARPAsing diphone alias is missing from the bank.' });
    }
  }

  const refs = englishVowelReferences(prepared, settings, gain);
  const allSeams: SeamSample[] = [];
  const aliasToLine = new Map<string, string>();
  for (const l of lines) {
    for (const o of l.otos) {
      if (o.vowel && o.vowelFrom !== undefined && o.vowelTo !== undefined && o.vowelTo - o.vowelFrom >= 64) {
        allSeams.push({
          alias: o.oto.alias,
          part: l.samples.subarray(o.vowelFrom, o.vowelTo),
          reference: o.vowelPart === 'offglide' ? (refs.offglide[o.vowel] ?? refs.nucleus[o.vowel]) : refs.nucleus[o.vowel],
          sampleRate: SR,
        });
        aliasToLine.set(o.oto.alias, l.line.name);
      }
    }
  }
  for (const issue of checkSeams(allSeams)) {
    const lineName = issue.alias ? aliasToLine.get(issue.alias) : undefined;
    if (lineName) add(lineName, issue);
    else issues.push(issue);
  }

  const check: VoicebankCheck = {
    errors: issues.filter(i => i.severity === 'error').length,
    warnings: issues.filter(i => i.severity === 'warning').length,
    issues,
  };

  let files: VoicebankFile[] | null = null;
  const wavs = () => lines.map(l => ({ stem: l.line.name, samples: l.samples, phonemes: l.phonemes }));
  const reclistFile = (): VoicebankFile => ({
    path: 'reclist.txt',
    bytes: new TextEncoder().encode(`${reclist.map(l => `${l.name}\t${l.label}`).join('\r\n')}\r\n`),
  });

  return {
    get files() {
      return (files ??= [...voicebankFiles(settings, wavs(), oto, 'arpasing'), reclistFile()]);
    },
    filesAsync: async (fileOptions?: BuildOptions) => {
      if (files) return files;
      const made = await voicebankFilesAsync(settings, wavs(), oto, 'arpasing', fileOptions);
      return made ? (files = [...made, reclistFile()]) : null;
    },
    lines,
    oto,
    gain,
    check,
    lineIssues,
  };
}
