import { UTAU_SAMPLE_RATE, gainForPeak } from '../utauPcm.js';
import { indexBakedCvsForSequence, type BakedEntry } from './bake.js';
import { voicebankFiles, voicebankFilesAsync, type BuildOptions, type PreparedTandoku, type TandokuSettings, type VoicebankFile } from './build.js';
import { checkSeams, checkVoicebank, type CheckIssue, type SeamSample, type VoicebankCheck } from './check.js';
import {
  CVVC_VOWELS,
  PLAIN,
  bankVowelReferences,
  moraSpans,
  moraVowel,
  renderCvvcLine,
  type CvvcLine,
  type CvvcVowel,
  type RenderedLine,
} from './cvvc.js';
import { JAPANESE_TANDOKU, type TandokuEntry } from './japanese.js';
import { otoProblems, type OtoEntry } from './oto.js';
import { VV_OVERLAP_MS, type PhonemeBoundary } from './sequence.js';
import { encodeShiftJis } from './sjis.js';
import { validateExtraVowelSources } from './sourceManager.js';

/**
 * Japanese VCV / 連続音 (M5): every note is "previous vowel + CV" ("a か"), cut from recording
 * lines rendered continuously at one flat pitch. Same renderer and line format as CVVC; only
 * the list (every V→CV pair) and the oto template differ.
 */

/** Every alias a complete VCV bank has: "- か" starts, "a か" (6 vowels x every mora), "a R" endings. */
export function vcvRequiredAliases(): string[] {
  const out = JAPANESE_TANDOKU.map(e => `- ${e.alias}`);
  for (const v of CVVC_VOWELS) for (const e of JAPANESE_TANDOKU) out.push(`${v} ${e.alias}`);
  for (const v of CVVC_VOWELS) out.push(`${v} R`);
  return out;
}

const byAlias = (alias: string): TandokuEntry => JAPANESE_TANDOKU.find(e => e.alias === alias)!;

/**
 * The recording list, built greedily: each line starts on an uncovered "- X", then keeps taking
 * an uncovered "V X" from the vowel it is on (preferring X that lead to vowels with more left).
 * When the current vowel has nothing left, a plain vowel (あ, ん ...) hops to one that does,
 * which is how the 71 "n X" pairs are reached: ん can only be entered through a mora.
 */
export function vcvReclist(maxMorae = 8): CvvcLine[] {
  const left = new Map<CvvcVowel, TandokuEntry[]>(CVVC_VOWELS.map(v => [v, [...JAPANESE_TANDOKU]]));
  const starts = new Set(JAPANESE_TANDOKU.map(e => e.alias));
  const endings = new Set<CvvcVowel>(CVVC_VOWELS);
  const remaining = (v: CvvcVowel) => left.get(v)!.length;
  const busiest = () => [...CVVC_VOWELS].sort((a, b) => remaining(b) - remaining(a))[0];
  const lines: CvvcLine[] = [];

  while (CVVC_VOWELS.some(v => remaining(v) > 0) || starts.size > 0) {
    let first: TandokuEntry;
    if (starts.size > 0) {
      const candidates = JAPANESE_TANDOKU.filter(e => starts.has(e.alias));
      first = candidates.reduce((best, e) => (remaining(moraVowel(e)) > remaining(moraVowel(best)) ? e : best), candidates[0]);
    } else {
      first = byAlias(PLAIN[busiest()]);
    }
    starts.delete(first.alias);
    const morae = [first];
    let state = moraVowel(first);
    while (morae.length < maxMorae) {
      const options = left.get(state)!;
      if (options.length > 0) {
        // Prefer a mora whose vowel still has work, so the line does not strand itself.
        let pick = 0;
        for (let i = 1; i < options.length; i++) {
          const v = moraVowel(options[i]);
          const best = moraVowel(options[pick]);
          if (remaining(v) - (v === state ? 1 : 0) > remaining(best) - (best === state ? 1 : 0)) pick = i;
        }
        const [x] = options.splice(pick, 1);
        morae.push(x);
        state = moraVowel(x);
        continue;
      }
      const target = busiest();
      if (remaining(target) === 0) break;
      // A hop: "state PLAIN[target]" is covered already or gets covered now; either way it is a real alias.
      const hop = byAlias(PLAIN[target]);
      const list = left.get(state)!;
      const at = list.findIndex(e => e.alias === hop.alias);
      if (at >= 0) list.splice(at, 1);
      morae.push(hop);
      state = target;
    }
    endings.delete(state);
    lines.push({ name: `vcv_${String(lines.length + 1).padStart(3, '0')}`, morae });
  }
  // Any vowel no line ended on gets a short line of its own (its "- X" is a duplicate, ignored).
  for (const v of endings) lines.push({ name: `vcv_${String(lines.length + 1).padStart(3, '0')}`, morae: [byAlias(PLAIN[v])] });
  return lines;
}

export interface VcvOto {
  oto: OtoEntry;
  kind: 'start' | 'vcv' | 'end';
  /** The leading vowel's samples (the part that crossfades with the previous note), for the seam check. */
  vowelFrom: number;
  vowelTo: number;
  vowel: CvvcVowel | null;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * oto entries for one rendered line:
 * - "- か": from the line start, like a standalone CV.
 * - "a か": offset in the steady a, overlap inside it, preutterance on the vowel start of か
 *   (so the consonant and the a→k transition land before the note), fixed past it, cutoff
 *   before か's own vowel starts moving toward the next consonant.
 * - "a い" / "a ん": preutterance where the crossfade ends.
 * - "a R": the vowel's tail into the silence after the line.
 */
export function vcvLineOto(filename: string, line: CvvcLine, phonemes: PhonemeBoundary[], sampleRate: number): VcvOto[] {
  const ms = (samples: number) => (samples / sampleRate) * 1000;
  const smp = (msValue: number) => Math.round((msValue / 1000) * sampleRate);
  const spans = moraSpans(line, phonemes);
  const out: VcvOto[] = [];
  const entry = (alias: string, offset: number, fixedEnd: number, cutoffEnd: number, preutter: number, overlap: number): OtoEntry => ({
    filename,
    alias,
    offsetMs: round1(offset),
    consonantMs: round1(fixedEnd - offset),
    cutoffMs: round1(-(cutoffEnd - offset)),
    preutterMs: round1(preutter - offset),
    overlapMs: round1(overlap),
  });

  spans.forEach((cur, k) => {
    const vowelStart = ms(cur.voicedStart);
    const cutoff = ms(cur.voicedEnd) - 60;
    if (k === 0) {
      const soundStart = ms(cur.consonantStart ?? cur.voicedStart);
      const offset = Math.max(0, soundStart - 10);
      const pre = vowelStart - offset;
      const overlap = cur.consonantStart !== null ? Math.min(30, Math.max(5, pre / 3)) : Math.min(10, pre);
      out.push({ kind: 'start', vowel: null, vowelFrom: 0, vowelTo: 0, oto: entry(`- ${cur.entry.alias}`, offset, Math.max(vowelStart + 10, Math.min(cutoff - 20, vowelStart + 60)), cutoff, vowelStart, overlap) });
    } else {
      const prev = spans[k - 1];
      const v = moraVowel(prev.entry);
      const steadyFrom = ms(prev.voicedStart) + 80;
      // Where the leading vowel stops being steady: the consonant, or the start of the crossfade.
      const b = cur.consonantStart !== null ? ms(cur.consonantStart) : vowelStart - VV_OVERLAP_MS;
      const offset = Math.max(steadyFrom, b - 150);
      out.push({
        kind: 'vcv',
        vowel: v,
        vowelFrom: smp(offset),
        vowelTo: smp(b - 50),
        oto: entry(`${v} ${cur.entry.alias}`, offset, vowelStart + 60, cutoff, vowelStart, Math.min(40, (b - offset) / 2)),
      });
    }
    if (k === spans.length - 1) {
      const v = moraVowel(cur.entry);
      const end = ms(cur.voicedEnd);
      const offset = Math.max(vowelStart + 80, end - 200);
      out.push({ kind: 'end', vowel: v, vowelFrom: smp(offset), vowelTo: smp(end - 60), oto: entry(`${v} R`, offset, end + 20, end + 120, end - 60, Math.min(40, (end - 60 - offset) / 2)) });
    }
  });
  return out;
}

export interface VcvBuildResult {
  files: VoicebankFile[];
  filesAsync: (options?: BuildOptions) => Promise<VoicebankFile[] | null>;
  lines: Array<RenderedLine & { otos: VcvOto[] }>;
  oto: OtoEntry[];
  gain: number;
  check: VoicebankCheck;
  /** 음원 점검 issues by line name, for the "problem lines only" filter. */
  lineIssues: Record<string, CheckIssue[]>;
}

export interface VcvBuildOptions {
  reclist?: CvvcLine[];
  /** Optional preserved original CV recordings reused on matching CV pairs inside VCV recording lines. */
  baked?: Record<string, BakedEntry>;
  /** Called after each line renders. */
  onProgress?: (done: number, total: number) => void;
  /** Set `cancelled` to stop between lines (the build then returns null). */
  signal?: { cancelled: boolean };
}

const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/**
 * Renders the whole list line by line (yielding between lines so a UI stays responsive and can
 * show progress), then levels, cuts and checks the bank.
 */
export async function buildVcvVoicebank(prepared: PreparedTandoku, settings: TandokuSettings, options: VcvBuildOptions = {}): Promise<VcvBuildResult | null> {
  const reclist = options.reclist ?? vcvReclist();
  const bakedSeq = indexBakedCvsForSequence(options.baked, JAPANESE_TANDOKU);
  const rendered: RenderedLine[] = [];
  for (let i = 0; i < reclist.length; i++) {
    if (options.signal?.cancelled) return null;
    rendered.push(renderCvvcLine(prepared, reclist[i], settings, i, bakedSeq));
    options.onProgress?.(i + 1, reclist.length);
    await nextTask();
  }
  if (options.signal?.cancelled) return null;

  let peak = 0;
  for (const r of rendered) for (const v of r.samples) peak = Math.max(peak, Math.abs(v));
  const gain = gainForPeak(peak, -1);
  for (const r of rendered) for (let i = 0; i < r.samples.length; i++) r.samples[i] *= gain;

  // First occurrence of an alias wins; later ones are hops or duplicate starts.
  const seen = new Set<string>();
  const lines = rendered.map(r => ({
    ...r,
    otos: vcvLineOto(`${r.line.name}.wav`, r.line, r.phonemes, UTAU_SAMPLE_RATE).filter(o => {
      if (seen.has(o.oto.alias)) return false;
      seen.add(o.oto.alias);
      return true;
    }),
  }));
  const oto = lines.flatMap(l => l.otos.map(o => o.oto));

  const issues: CheckIssue[] = [
    ...checkVoicebank([], prepared.analysis, { vowelMode: settings.vowelMode, tailLengthSamples: prepared.vowelSource.tail.length }).issues,
    ...validateExtraVowelSources(prepared, settings.vowelMode),
  ];
  const lineIssues: Record<string, CheckIssue[]> = {};
  const add = (line: string, issue: CheckIssue) => {
    issues.push(issue);
    (lineIssues[line] ??= []).push(issue);
  };
  for (const l of lines) {
    let linePeak = 0;
    for (const v of l.samples) linePeak = Math.max(linePeak, Math.abs(v));
    if (linePeak >= 0.999) add(l.line.name, { severity: 'error', code: 'clipped', alias: l.line.name, message: `Peak ${linePeak.toFixed(3)} reaches full scale.` });
    const fileMs = (l.samples.length / UTAU_SAMPLE_RATE) * 1000;
    for (const o of l.otos) for (const problem of otoProblems(o.oto, fileMs)) {
      add(l.line.name, { severity: 'error', code: 'oto-invalid', alias: o.oto.alias, message: `oto.ini: ${problem}.` });
    }
  }
  const have = new Set(oto.map(o => o.alias));
  for (const alias of vcvRequiredAliases()) {
    if (!have.has(alias)) issues.push({ severity: 'error', code: 'missing', alias, message: 'VCV alias is missing from the bank.' });
  }

  // Seams: each alias's leading vowel against that vowel as the bank sustains it.
  const refs = bankVowelReferences(prepared, settings, gain);
  const allSeams: SeamSample[] = [];
  const aliasToLine = new Map<string, string>();
  for (const l of lines) {
    for (const o of l.otos) {
      if (o.kind === 'vcv' && o.vowel) {
        allSeams.push({
          alias: o.oto.alias,
          part: l.samples.subarray(o.vowelFrom, o.vowelTo),
          reference: refs[o.vowel] ?? null,
          sampleRate: UTAU_SAMPLE_RATE,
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
  let cachedFiles: VoicebankFile[] | null = null;
  const wavs = () => lines.map(l => ({ stem: l.line.name, samples: l.samples, phonemes: l.phonemes }));
  const reclistFile = (): VoicebankFile => ({
    path: 'reclist.txt',
    bytes: encodeShiftJis(`${reclist.map(l => `${l.name}\t_${l.morae.map(m => m.alias).join('')}`).join('\r\n')}\r\n`),
  });
  return {
    get files() {
      return (cachedFiles ??= [...voicebankFiles(settings, wavs(), oto, 'vcv'), reclistFile()]);
    },
    filesAsync: async (fileOptions?: BuildOptions) => {
      if (cachedFiles) return cachedFiles;
      const encoded = await voicebankFilesAsync(settings, wavs(), oto, 'vcv', fileOptions);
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
