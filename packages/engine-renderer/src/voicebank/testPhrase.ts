import { findConsonantPreset } from '../consonant/presets.js';
import { KOREAN_CODAS } from '../consonant/presets-ko.js';
import { pitchShiftFormantPreservingPcm } from '../pitchShift.js';
import { psolaSynthesize } from '../psola.js';
import { UTAU_SAMPLE_RATE, gainForPeak } from '../utauPcm.js';
import { indexBakedCvsForSequence, type BakedEntry } from './bake.js';
import {
  consonantLengthFactor,
  consonantLevelDb,
  consonantLevelDbByVowel,
  scaleConsonantBody,
  type PreparedTandoku,
  type TandokuSettings,
} from './build.js';
import { ENGLISH_CONSONANTS, ENGLISH_VOWELS, type EnglishConsonant, type EnglishVowel } from './english.js';
import { JAPANESE_TANDOKU } from './japanese.js';
import { KOREAN_ONSET_LIST, KOREAN_TANDOKU, KOREAN_VOWEL_FORMANTS, koreanVowelFields, type KoreanVowel } from './korean.js';
import type { VoicebankLanguageId } from './languageAdapter.js';
import { aWeightedOffsetDb } from './loudness.js';
import { renderPhonemeSequence, type Phoneme } from './sequence.js';
import { toMaterialNoiseMap } from './sourceManager.js';
import { extendLoop, sourceFormantRichness, trimToSeamlessLoop, type PreparedVowelSource } from './vowel.js';

/**
 * Built-in singing quality preview: renders one phrase of "Twinkle, Twinkle, Little Star"
 * (14 notes, 16 beats) in Japanese, Korean, or English through the bank's own synthesis engine,
 * sources (including per-vowel and per-consonant WAVs), tract shapes, and settings.
 */

export interface TestPhraseNote {
  lyric: string;
  semitones: number;
  beats: number;
  phonemes: Phoneme[];
}

export interface TestPhraseSpec {
  language: VoicebankLanguageId;
  title: string;
  lyrics: string;
  bpm: number;
  notes: TestPhraseNote[];
}

export type TestPhrasePresetId = 'twinkle' | 'consonants' | 'vowels' | 'custom';

export interface TestPhraseOptions {
  presetId?: TestPhrasePresetId;
  customLyrics?: string;
  /** Inserts a brief consonant-vowel gap and disables portamento to audition C+V's choppy feel. */
  cpvStyle?: boolean;
}

export interface RenderedTestPhrase {
  samples: Float32Array;
  sampleRate: number;
  lyrics: string;
  durationSec: number;
}

const BEAT_MS = 460; // ~130 BPM, ~7.4 s for 16 beats

function jaNote(
  lyric: string,
  semitones: number,
  beats: number,
  consonant: string | null,
  vowel: 'a' | 'i' | 'u' | 'e' | 'o' | null,
  settings: TandokuSettings,
  glide?: (typeof JAPANESE_TANDOKU)[number]['glide'],
): TestPhraseNote {
  const lenFactor = consonantLengthFactor(settings, settings.level);
  const vowelMs = Math.max(220, Math.round(beats * BEAT_MS - 30));
  const phonemes: Phoneme[] = [{ kind: 'rest', ms: 25 }];
  if (consonant) {
    const spec = findConsonantPreset(consonant);
    phonemes.push({ kind: 'consonant', id: consonant, spec: spec ? scaleConsonantBody(spec, lenFactor) : undefined });
  }
  phonemes.push(vowel ? { kind: 'vowel', vowel, vowelKey: vowel, ms: vowelMs, glide } : { kind: 'moraic-nasal', ms: vowelMs });
  phonemes.push({ kind: 'rest', ms: 40 });
  return { lyric, semitones, beats, phonemes };
}

function koNote(
  lyric: string,
  semitones: number,
  beats: number,
  onsetJamo: string | null,
  vowelRoman: string,
  codaJamo: string | null,
  settings: TandokuSettings,
): TestPhraseNote {
  const lenFactor = consonantLengthFactor(settings, settings.level);
  const vf = koreanVowelFields(vowelRoman)!;
  const codaMs = codaJamo ? 90 : 0;
  const vowelMs = Math.max(180, Math.round(beats * BEAT_MS - codaMs - 25));
  const phonemes: Phoneme[] = [{ kind: 'rest', ms: 25 }];
  if (onsetJamo && onsetJamo !== 'ㅇ') {
    const onset = KOREAN_ONSET_LIST.find(o => o.jamo === onsetJamo);
    const beforeI = vowelRoman === 'i' || vowelRoman.startsWith('y');
    const spec = onset?.spec(beforeI) ?? null;
    if (onset && spec) {
      phonemes.push({
        kind: 'consonant',
        id: (onset.jamo === 'ㅅ' || onset.jamo === 'ㅆ') && beforeI ? 'sh' : (onset.locus ?? onset.roman),
        spec: scaleConsonantBody(spec, lenFactor),
      });
    }
  }
  phonemes.push({
    kind: 'vowel',
    vowel: vf.vowel,
    vowelKey: vf.korean,
    ms: vowelMs,
    formants: KOREAN_VOWEL_FORMANTS[vf.korean as KoreanVowel],
    glide: vf.glide,
    korean: vf.korean,
  });
  if (codaJamo && KOREAN_CODAS[codaJamo]) {
    const codaSpec = KOREAN_CODAS[codaJamo];
    const locusMap: Record<string, string> = { 'ㄱ': 'k', 'ㄴ': 'n', 'ㄷ': 't', 'ㄹ': 'r', 'ㅁ': 'm', 'ㅂ': 'p', 'ㅇ': 'k' };
    phonemes.push({ kind: 'consonant', id: locusMap[codaJamo] ?? 'n', spec: codaSpec });
  }
  phonemes.push({ kind: 'rest', ms: 40 });
  return { lyric, semitones, beats, phonemes };
}

function enNote(
  lyric: string,
  semitones: number,
  beats: number,
  onsets: EnglishConsonant[],
  vowelId: EnglishVowel,
  codas: EnglishConsonant[],
  settings: TandokuSettings,
): TestPhraseNote {
  const lenFactor = consonantLengthFactor(settings, settings.level);
  const vDef = ENGLISH_VOWELS[vowelId];
  const codaReserve = codas.length > 0 ? 85 * codas.length : 0;
  const vowelMs = Math.max(180, Math.round(beats * BEAT_MS - codaReserve - 25));
  const phonemes: Phoneme[] = [{ kind: 'rest', ms: 25 }];
  for (const cId of onsets) {
    const cDef = ENGLISH_CONSONANTS[cId];
    phonemes.push({ kind: 'consonant', id: cDef.locusId, spec: scaleConsonantBody(cDef.onsetSpec, lenFactor) });
  }
  phonemes.push({
    kind: 'vowel',
    vowel: vDef.nearestJa,
    vowelKey: vDef.id,
    ms: vowelMs,
    formants: vDef.formants,
    offGlide: vDef.offGlide,
  });
  for (const cId of codas) {
    const cDef = ENGLISH_CONSONANTS[cId];
    const spec = cDef.sustained ? scaleConsonantBody(cDef.codaSpec, Math.min(1.2, lenFactor)) : cDef.codaSpec;
    phonemes.push({ kind: 'consonant', id: cDef.locusId, spec });
  }
  phonemes.push({ kind: 'rest', ms: 40 });
  return { lyric, semitones, beats, phonemes };
}

/** Returns the Twinkle Twinkle Little Star phrase specification for the given language. */
export function twinkleTestPhrase(language: VoicebankLanguageId, settings: TandokuSettings): TestPhraseSpec {
  if (language === 'ko') {
    return {
      language: 'ko',
      title: '반짝반짝 작은 별',
      lyrics: '반짝반짝 작은 별 · 아름답게 비치네',
      bpm: Math.round(60000 / BEAT_MS),
      notes: [
        koNote('반', 0, 1, 'ㅂ', 'a', 'ㄴ', settings),
        koNote('짝', 0, 1, 'ㅉ', 'a', 'ㄱ', settings),
        koNote('반', 7, 1, 'ㅂ', 'a', 'ㄴ', settings),
        koNote('짝', 7, 1, 'ㅉ', 'a', 'ㄱ', settings),
        koNote('작', 9, 1, 'ㅈ', 'a', 'ㄱ', settings),
        koNote('은', 9, 1, 'ㅇ', 'eu', 'ㄴ', settings),
        koNote('별', 7, 2, 'ㅂ', 'yeo', 'ㄹ', settings),
        koNote('아', 5, 1, 'ㅇ', 'a', null, settings),
        koNote('름', 5, 1, 'ㄹ', 'eu', 'ㅁ', settings),
        koNote('답', 4, 1, 'ㄷ', 'a', 'ㅂ', settings),
        koNote('게', 4, 1, 'ㄱ', 'e', null, settings),
        koNote('비', 2, 1, 'ㅂ', 'i', null, settings),
        koNote('치', 2, 1, 'ㅊ', 'i', null, settings),
        koNote('네', 0, 2, 'ㄴ', 'e', null, settings),
      ],
    };
  }
  if (language === 'en') {
    return {
      language: 'en',
      title: 'Twinkle, Twinkle, Little Star',
      lyrics: 'Twinkle, twinkle, little star · How I wonder what you are',
      bpm: Math.round(60000 / BEAT_MS),
      notes: [
        enNote('Twin-', 0, 1, ['t', 'w'], 'ih', ['ng'], settings),
        enNote('-kle', 0, 1, ['k'], 'ax', ['l'], settings),
        enNote('twin-', 7, 1, ['t', 'w'], 'ih', ['ng'], settings),
        enNote('-kle', 7, 1, ['k'], 'ax', ['l'], settings),
        enNote('lit-', 9, 1, ['l'], 'ih', [], settings),
        enNote('-tle', 9, 1, ['dx'], 'ax', ['l'], settings),
        enNote('star', 7, 2, ['s', 't'], 'aa', ['r'], settings),
        enNote('How', 5, 1, ['hh'], 'aw', [], settings),
        enNote('I', 5, 1, [], 'ay', [], settings),
        enNote('won-', 4, 1, ['w'], 'ah', ['n'], settings),
        enNote('-der', 4, 1, ['d'], 'er', [], settings),
        enNote('what', 2, 1, ['w'], 'ah', ['t'], settings),
        enNote('you', 2, 1, ['y'], 'uw', [], settings),
        enNote('are', 0, 2, [], 'aa', ['r'], settings),
      ],
    };
  }
  return {
    language: 'ja',
    title: 'きらきら星',
    lyrics: 'きらきら ひかる · おそらの ほしよ',
    bpm: Math.round(60000 / BEAT_MS),
    notes: [
      jaNote('き', 0, 1, 'k', 'i', settings),
      jaNote('ら', 0, 1, 'r', 'a', settings),
      jaNote('き', 7, 1, 'k', 'i', settings),
      jaNote('ら', 7, 1, 'r', 'a', settings),
      jaNote('ひ', 9, 1, 'ç', 'i', settings),
      jaNote('か', 9, 1, 'k', 'a', settings),
      jaNote('る', 7, 2, 'r', 'u', settings),
      jaNote('お', 5, 1, null, 'o', settings),
      jaNote('そ', 5, 1, 's', 'o', settings),
      jaNote('ら', 4, 1, 'r', 'a', settings),
      jaNote('の', 4, 1, 'n', 'o', settings),
      jaNote('ほ', 2, 1, 'h', 'o', settings),
      jaNote('し', 2, 1, 'sh', 'i', settings),
      jaNote('よ', 0, 2, 'y', 'o', settings),
    ],
  };
}

/**
 * Shifts a PreparedVowelSource by `semitones` while preserving its length AND spectral envelope
 * (formants / inanimate object timbre) so higher/lower melody notes keep a consistent voice color.
 */
/**
 * UTAU-style vowel resampler for singing preview:
 * - Primary path: TD-PSOLA (`psolaSynthesize`) places un-resampled 2-period Hann grains from
 *   `src.loop` along a continuous pitch curve (natural 48 ms S-curve portamento from the previous
 *   note into the target note, zero vibrato) using seamless ping-pong mark traversal.
 *   Because grain waveforms are never resampled, formants stay anchored even at +9 semitones.
 * - Fallback (unpitched noise / very short sources): formant-preserving STFT pitch shift with
 *   25 ms periodic padding + phase-locked loop trimming.
 */
function synthesizeUtauVowelSource(
  src: PreparedVowelSource,
  semitones: number,
  prevSemitones: number | null,
  targetDurationMs: number,
): PreparedVowelSource {
  const sr = src.sampleRate;
  const ratio = Math.pow(2, semitones / 12);
  const targetF0 = src.f0 * ratio;
  const hasPortamento = prevSemitones !== null && prevSemitones !== semitones;
  const prevF0 = hasPortamento ? src.f0 * Math.pow(2, prevSemitones / 12) : targetF0;

  // When no pitch shift and no portamento are needed, keep the prepared vowel source untouched.
  if (semitones === 0 && !hasPortamento) return src;

  const outLen = Math.max(src.loop.length, Math.round(((targetDurationMs + 140) / 1000) * sr));
  const portSamples = hasPortamento ? Math.min(Math.round(sr * 0.048), Math.floor(outLen * 0.22)) : 0;

  const targetF0At = (i: number): number => {
    if (portSamples <= 0 || i >= portSamples) return targetF0;
    const p = i / portSamples;
    const ease = 0.5 * (1 - Math.cos(Math.PI * p));
    return prevF0 + (targetF0 - prevF0) * ease;
  };

  // Primary UTAU TD-PSOLA path on harmonically rich steady vowel bodies (`src.loop`).
  // Sparse / inharmonic sources (richness < 0.35, e.g. cups, bells, phase-drifting partials)
  // bypass TD-PSOLA directly to avoid sideband croaking and use formant-preserving STFT instead.
  const psolaBody = sourceFormantRichness(src) >= 0.35
    ? psolaSynthesize(src.loop, sr, src.f0, outLen, targetF0At)
    : null;
  if (psolaBody) {
    // Omit unshifted 0-semitone `src.attack` on pitch-shifted / portamento notes so vowel-only
    // syllables ("お", "은", "아", "I") never clash a 0-st attack against a +5..+9 st body.
    return {
      sampleRate: sr,
      loop: psolaBody,
      attack: new Float32Array(0),
      tail: psolaBody,
      f0: targetF0,
    };
  }

  // Fallback for sparse / inharmonic / unpitched sources where TD-PSOLA marks cannot lock cleanly.
  if (semitones === 0) return src;
  const shift = (x: Float32Array) => (x.length >= 64 ? pitchShiftFormantPreservingPcm(x, sr, ratio, src.f0) : x.slice());
  let shiftedLoop: Float32Array;
  if (src.loop.length >= 128) {
    const pad = Math.min(Math.round(sr * 0.025), Math.floor(src.loop.length / 2));
    const extended = extendLoop(src.loop, src.loop.length + pad * 2, sr);
    const shiftedExt = pitchShiftFormantPreservingPcm(extended, sr, ratio, src.f0);
    const cropped = shiftedExt.subarray(pad, pad + src.loop.length);
    shiftedLoop = trimToSeamlessLoop(cropped, sr, targetF0, true);
  } else {
    shiftedLoop = shift(src.loop);
  }

  return {
    sampleRate: sr,
    loop: shiftedLoop,
    attack: new Float32Array(0),
    tail: shift(src.tail),
    f0: targetF0,
  };
}

const SCALE_MELODY = [0, 2, 4, 5, 7, 5, 4, 2, 0, 4, 7, 4, 0];

const KO_ONSET_JAMO = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const KO_MEDIAL_ROMAN = ['a', 'e', 'ya', 'ye', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'we', 'we', 'yo', 'u', 'weo', 'we', 'wi', 'yu', 'eu', 'eui', 'i'];
const KO_FINAL_MAP: Array<string | null> = [
  null, 'ㄱ', 'ㄱ', 'ㄱ', 'ㄴ', 'ㄴ', 'ㄴ', 'ㄷ', 'ㄹ', 'ㄱ', 'ㅁ', 'ㄹ', 'ㄹ', 'ㄹ', 'ㅂ', 'ㄹ',
  'ㅁ', 'ㅂ', 'ㅂ', 'ㄷ', 'ㄷ', 'ㅇ', 'ㄷ', 'ㄷ', 'ㄱ', 'ㄷ', 'ㅂ', 'ㄷ',
];

function katakanaToHiragana(text: string): string {
  return text.replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

function parseEnglishWordToSyllables(word: string): Array<{ onsets: EnglishConsonant[]; vowel: EnglishVowel; codas: EnglishConsonant[] }> {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return [];
  // Simple digraph-aware grapheme-to-ARPAbet fallback for custom test lyrics preview.
  const vowelMap: Record<string, EnglishVowel> = {
    ee: 'iy', ea: 'iy', oo: 'uw', ai: 'ey', ay: 'ey', oa: 'ow', ow: 'ow', ou: 'aw', oy: 'oy', oi: 'oy', er: 'er', ar: 'aa', or: 'ao',
    a: 'ae', e: 'eh', i: 'ih', o: 'aa', u: 'ah', y: 'iy',
  };
  const consMap: Record<string, EnglishConsonant> = {
    ch: 'ch', sh: 'sh', th: 'th', ng: 'ng', ph: 'f', ck: 'k',
    b: 'b', c: 'k', d: 'd', f: 'f', g: 'g', h: 'hh', j: 'jh', k: 'k', l: 'l', m: 'm', n: 'n',
    p: 'p', q: 'k', r: 'r', s: 's', t: 't', v: 'v', w: 'w', x: 'k', y: 'y', z: 'z',
  };
  const tokens: Array<{ kind: 'v'; id: EnglishVowel } | { kind: 'c'; id: EnglishConsonant }> = [];
  let i = 0;
  while (i < clean.length) {
    const two = clean.slice(i, i + 2);
    if (vowelMap[two]) { tokens.push({ kind: 'v', id: vowelMap[two] }); i += 2; continue; }
    if (consMap[two]) { tokens.push({ kind: 'c', id: consMap[two] }); i += 2; continue; }
    const one = clean[i];
    if (vowelMap[one]) { tokens.push({ kind: 'v', id: vowelMap[one] }); i += 1; continue; }
    if (consMap[one]) { tokens.push({ kind: 'c', id: consMap[one] }); i += 1; continue; }
    i += 1;
  }
  const syls: Array<{ onsets: EnglishConsonant[]; vowel: EnglishVowel; codas: EnglishConsonant[] }> = [];
  let pendingC: EnglishConsonant[] = [];
  for (const t of tokens) {
    if (t.kind === 'c') {
      pendingC.push(t.id);
    } else {
      if (syls.length > 0 && pendingC.length > 1) {
        syls[syls.length - 1].codas.push(pendingC.shift()!);
      }
      syls.push({ onsets: pendingC, vowel: t.id, codas: [] });
      pendingC = [];
    }
  }
  if (syls.length > 0 && pendingC.length > 0) {
    syls[syls.length - 1].codas.push(...pendingC);
  } else if (syls.length === 0 && pendingC.length > 0) {
    syls.push({ onsets: pendingC, vowel: 'ah', codas: [] });
  }
  return syls;
}

/** Builds a short custom singing phrase from Hangul, Kana, or English words/ARPAbet tokens. */
export function buildCustomTestPhrase(
  language: VoicebankLanguageId,
  rawLyrics: string,
  settings: TandokuSettings,
): TestPhraseSpec {
  const text = rawLyrics.trim();
  if (!text) return twinkleTestPhrase(language, settings);
  const notes: TestPhraseNote[] = [];
  let idx = 0;
  const nextSemi = () => SCALE_MELODY[idx++ % SCALE_MELODY.length];

  if (language === 'ko') {
    for (const ch of text) {
      if (notes.length >= 24) break;
      const code = ch.charCodeAt(0);
      if (code >= 0xac00 && code <= 0xd7a3) {
        const u = code - 0xac00;
        const onset = KO_ONSET_JAMO[Math.floor(u / (21 * 28))];
        const vowel = KO_MEDIAL_ROMAN[Math.floor((u % (21 * 28)) / 28)];
        const coda = KO_FINAL_MAP[u % 28];
        notes.push(koNote(ch, nextSemi(), 1, onset === 'ㅇ' ? null : onset, vowel, coda, settings));
      }
    }
  } else if (language === 'ja') {
    const hira = katakanaToHiragana(text);
    const byAlias = new Map(JAPANESE_TANDOKU.map(e => [e.alias, e]));
    const byRoman = new Map<string, (typeof JAPANESE_TANDOKU)[number]>();
    for (const e of JAPANESE_TANDOKU) byRoman.set(e.roman, e);
    const romajiAliases: Record<string, string> = {
      si: 'し', ti: 'ち', tu: 'つ', hu: 'ふ', zi: 'じ', di: 'ぢ', du: 'づ',
      sya: 'しゃ', syu: 'しゅ', syo: 'しょ',
      tya: 'ちゃ', tyu: 'ちゅ', tyo: 'ちょ',
      cya: 'ちゃ', cyu: 'ちゅ', cyo: 'ちょ',
      jya: 'じゃ', jyu: 'じゅ', jyo: 'じょ',
      zya: 'じゃ', zyu: 'じゅ', zyo: 'じょ',
      sha: 'しゃ', shu: 'しゅ', she: 'しぇ', sho: 'しょ',
      cha: 'ちゃ', chu: 'ちゅ', che: 'ちぇ', cho: 'ちょ',
      ja: 'じゃ', ju: 'じゅ', je: 'じぇ', jo: 'じょ',
      thi: 'てぃ', twu: 'とぅ', dhi: 'でぃ', dwu: 'どぅ',
      nn: 'ん',
      n: 'ん',
    };
    for (const [r, alias] of Object.entries(romajiAliases)) {
      const entry = byAlias.get(alias);
      if (entry) byRoman.set(r, entry);
    }
    const isAsciiLetter = (ch: string | undefined) => Boolean(ch && /[a-z]/i.test(ch));
    const isVowelOrY = (ch: string | undefined) => Boolean(ch && /[aiueoy]/i.test(ch));
    let i = 0;
    while (i < hira.length && notes.length < 24) {
      const two = hira.slice(i, i + 2);
      const hit2 = byAlias.get(two) ?? (two.startsWith('ゔ') ? byAlias.get(`ヴ${two[1]}`) : undefined);
      if (hit2) {
        notes.push(jaNote(hit2.alias, nextSemi(), 1, hit2.consonant, hit2.vowel, settings, hit2.glide));
        i += 2;
        continue;
      }
      const hit1 = byAlias.get(hira[i]) ?? (hira[i] === 'ゔ' ? byAlias.get('ヴ') : undefined);
      if (hit1) {
        notes.push(jaNote(hit1.alias, nextSemi(), 1, hit1.consonant, hit1.vowel, settings, hit1.glide));
        i += 1;
        continue;
      }
      if (isAsciiLetter(hira[i])) {
        const lower = hira.slice(i, i + 3).toLowerCase();
        // Match longest romaji mora (3 -> 2 -> 1); treat lone "n" before consonant/end/apostrophe as ん.
        let matched = false;
        for (const len of [3, 2, 1]) {
          if (lower.length < len) continue;
          const tok = lower.slice(0, len);
          if (len === 1 && tok === 'n' && isVowelOrY(hira[i + 1])) continue;
          // In "konnichiwa" / "minna", the second "n" starts the following ni/na mora rather than double-n ん.
          if (tok === 'nn' && isVowelOrY(hira[i + 2])) continue;
          const e = byRoman.get(tok);
          if (e) {
            notes.push(jaNote(e.alias, nextSemi(), 1, e.consonant, e.vowel, settings, e.glide));
            i += len;
            if (tok === 'n' && hira[i] === "'") i += 1;
            matched = true;
            break;
          }
        }
        if (matched) continue;
      }
      i += 1;
    }
  } else {
    const words = text.split(/\s+/).filter(Boolean);
    for (const w of words) {
      if (notes.length >= 24) break;
      // Direct ARPAbet vowel token support (e.g. "k aa t")
      const lower = w.toLowerCase();
      if (lower in ENGLISH_VOWELS) {
        notes.push(enNote(lower, nextSemi(), 1, [], lower as EnglishVowel, [], settings));
        continue;
      }
      const syls = parseEnglishWordToSyllables(w);
      for (const s of syls) {
        if (notes.length >= 24) break;
        const safeOnsets = s.onsets.filter(c => ENGLISH_CONSONANTS[c]?.onset).slice(0, 2);
        const safeCodas = s.codas.filter(c => ENGLISH_CONSONANTS[c]?.coda).slice(0, 2);
        notes.push(enNote(w, nextSemi(), 1, safeOnsets, s.vowel, safeCodas, settings));
      }
    }
  }

  if (notes.length === 0) return twinkleTestPhrase(language, settings);
  return {
    language,
    title: 'Custom',
    lyrics: text.slice(0, 60),
    bpm: Math.round(60000 / BEAT_MS),
    notes,
  };
}

/** Returns the selected test phrase specification (`twinkle`, `consonants`, `vowels`, or `custom`). */
export function selectTestPhrase(
  language: VoicebankLanguageId,
  settings: TandokuSettings,
  options: TestPhraseOptions = {},
): TestPhraseSpec {
  const id = options.presetId ?? 'twinkle';
  if (id === 'custom' && options.customLyrics?.trim()) {
    return buildCustomTestPhrase(language, options.customLyrics, settings);
  }
  if (id === 'consonants') {
    const lyrics = language === 'ko'
      ? '까타파 학교 맑은 꽃잎'
      : language === 'ja'
        ? 'かさたなはまやらわ'
        : 'cat stop sing think judge';
    return buildCustomTestPhrase(language, lyrics, settings);
  }
  if (id === 'vowels') {
    const lyrics = language === 'ko'
      ? '아야어여오요우유으이'
      : language === 'ja'
        ? 'あいうえお'
        : 'aa ae eh iy uw er ay ow';
    return buildCustomTestPhrase(language, lyrics, settings);
  }
  return twinkleTestPhrase(language, settings);
}

/** Applies C+V choppy rendering style: inserts a 28 ms gap between consonant and vowel segments. */
function toCpvPhonemes(phonemes: Phoneme[]): Phoneme[] {
  const out: Phoneme[] = [];
  for (let i = 0; i < phonemes.length; i++) {
    const cur = phonemes[i];
    const next = phonemes[i + 1];
    out.push(cur);
    if (
      (cur.kind === 'consonant' && next?.kind === 'vowel')
      || (cur.kind === 'vowel' && next?.kind === 'consonant')
    ) {
      out.push({ kind: 'rest', ms: 28 });
    }
  }
  return out;
}

/**
 * Renders the Twinkle Twinkle Little Star (or custom/preset) singing test phrase in the requested language,
 * aligning each note's vowel onset to the beat and keeping formants & unvoiced consonants natural.
 */
export function renderTestPhrase(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  language: VoicebankLanguageId,
  baked?: Record<string, BakedEntry>,
  options: TestPhraseOptions = {},
): RenderedTestPhrase {
  const sr = UTAU_SAMPLE_RATE;
  const spec = selectTestPhrase(language, settings, options);
  const cpvStyle = Boolean(options.cpvStyle);

  // Cache TD-PSOLA synthesized vowel sources per (PreparedVowelSource, semitones, prevSemitones, durationBucket).
  const shiftCache = new Map<PreparedVowelSource, Map<string, PreparedVowelSource>>();
  const getShifted = (
    src: PreparedVowelSource,
    semi: number,
    prevSemi: number | null,
    durMs: number,
  ): PreparedVowelSource => {
    const durBucket = Math.ceil(durMs / 120) * 120;
    const key = `${semi}:${prevSemi ?? 'none'}:${durBucket}`;
    let inner = shiftCache.get(src);
    if (!inner) shiftCache.set(src, (inner = new Map()));
    let hit = inner.get(key);
    if (!hit) {
      hit = synthesizeUtauVowelSource(src, semi, prevSemi, durBucket);
      inner.set(key, hit);
    }
    return hit;
  };

  const materialNoises = toMaterialNoiseMap(prepared);
  const cLevelDb = consonantLevelDb(prepared, settings, settings.level);
  const cLevelByVowel = consonantLevelDbByVowel(prepared, settings, settings.level);
  const bakedForSeq = language === 'ja'
    ? indexBakedCvsForSequence(baked, JAPANESE_TANDOKU)
    : language === 'ko'
      ? indexBakedCvsForSequence(baked, KOREAN_TANDOKU)
      : baked;

  const placed: Array<{ startSample: number; samples: Float32Array; perceivedDb: number | null }> = [];
  let beatCursorMs = 220; // Room for initial pre-utterance consonant

  // Start the tonic right on the bank's own `targetHz` (0..+9 st) so the singing preview never
  // drops below the voicebank's recording pitch (formant-preserving shift keeps high notes natural).
  const MELODY_CENTER_OFFSET = 0;

  spec.notes.forEach((note, idx) => {
    const noteSemitones = note.semitones + MELODY_CENTER_OFFSET;
    // Natural UTAU portamento connects adjacent notes within each half-phrase (skip across the mid-phrase breath at beat 7->8).
    // In C+V choppy preview mode, disable portamento so each syllable plays cleanly separated.
    const isPhraseBreak = cpvStyle || idx === 0 || idx === 7;
    const prevSemitones = isPhraseBreak ? null : (spec.notes[idx - 1].semitones + MELODY_CENTER_OFFSET);
    const noteDurMs = note.beats * BEAT_MS;
    // Only synthesize the specific vowel source(s) actually sung by this note.
    const usedVowelKeys = new Set<string>();
    const DIPHTHONG_OFF: Record<string, string> = { ay: 'iy', aw: 'uw', oy: 'iy', ey: 'iy', ow: 'uw' };
    for (const ph of note.phonemes) {
      if (ph.kind === 'vowel') {
        if (ph.vowelKey) {
          usedVowelKeys.add(ph.vowelKey);
          if (ph.offGlide && DIPHTHONG_OFF[ph.vowelKey]) usedVowelKeys.add(DIPHTHONG_OFF[ph.vowelKey]);
        }
        if (ph.korean) usedVowelKeys.add(ph.korean);
        if (ph.vowel) usedVowelKeys.add(ph.vowel);
      }
    }

    let vowelSources: Record<string, PreparedVowelSource> | undefined;
    let needsDefault = usedVowelKeys.size === 0;
    let firstDedicated: PreparedVowelSource | null = null;
    if (prepared.vowelSources) {
      for (const k of usedVowelKeys) {
        const entry = prepared.vowelSources[k];
        if (entry) {
          const shifted = getShifted(entry.vowelSource, noteSemitones, prevSemitones, noteDurMs);
          (vowelSources ??= {})[k] = shifted;
          if (!firstDedicated) firstDedicated = shifted;
        }
      }
      // Check if every vowel phoneme matched a dedicated source; if not, shift default source too.
      for (const ph of note.phonemes) {
        if (ph.kind === 'vowel') {
          const hasMatch = Boolean(
            (ph.vowelKey && vowelSources?.[ph.vowelKey])
            || (ph.korean && vowelSources?.[ph.korean])
            || (ph.vowel && vowelSources?.[ph.vowel]),
          );
          if (!hasMatch) { needsDefault = true; break; }
        }
      }
    } else {
      needsDefault = true;
    }

    const baseSrc = needsDefault || !firstDedicated
      ? getShifted(prepared.vowelSource, noteSemitones, prevSemitones, noteDurMs)
      : firstDedicated;

    const r = renderPhonemeSequence(cpvStyle ? toCpvPhonemes(note.phonemes) : note.phonemes, {
      vowelSource: baseSrc,
      vowelSources,
      vowelMaterialNoises: materialNoises,
      consonantNoise: prepared.consonantNoise,
      consonantNoises: prepared.consonantNoises,
      consonantClips: prepared.consonantClips,
      bakedCvs: bakedForSeq,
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
      fixedLoopStart: true,
      vowelRmsDb: settings.vowelRmsDb,
      // Shifted/portamento PSOLA buffers are already synthesized to full note length; never re-stretch them with WSOLA.
      vowelMode: (noteSemitones !== 0 || prevSemitones !== null) ? 'loop' : settings.vowelMode,
      vowelTracts: settings.vowelTracts,
      koreanVowelTracts: settings.koreanVowelTracts,
      englishVowelTracts: settings.englishVowelTracts,
      formantScale: settings.formantScale,
      consonantLevelDb: cLevelDb,
      consonantLevelDbByVowel: cLevelByVowel,
      seed: ((settings.seed * 1000003 + idx * 3571 + 17) >>> 0),
    });

    const vowel = r.phonemes.find(ph => ph.kind === 'vowel' || ph.kind === 'moraic-nasal');
    let perceivedDb: number | null = null;
    if (vowel && vowel.end - vowel.start >= 512) {
      const margin = Math.min(Math.round(0.04 * sr), Math.floor((vowel.end - vowel.start) / 4));
      const vPart = r.samples.subarray(vowel.start + margin, vowel.end - margin);
      let sq = 0;
      for (let i = 0; i < vPart.length; i++) sq += vPart[i] * vPart[i];
      const rmsDb = 10 * Math.log10(sq / Math.max(1, vPart.length) + 1e-20);
      perceivedDb = rmsDb + aWeightedOffsetDb(vPart, sr);
    }
    const preutterSamples = vowel ? vowel.start : 0;
    const beatSample = Math.round((beatCursorMs / 1000) * sr);
    const startSample = Math.max(0, beatSample - preutterSamples);
    placed.push({ startSample, samples: r.samples, perceivedDb });
    beatCursorMs += note.beats * BEAT_MS;
  });

  // Match every sung note's steady vowel to the phrase's median A-weighted perceived loudness
  // (clamped +-8 dB) so melody pitch shifts and mixed per-vowel sources sing evenly.
  const measured = placed.map(p => p.perceivedDb).filter((v): v is number => v !== null).sort((a, b) => a - b);
  if (measured.length > 0) {
    const medianDb = measured[measured.length >> 1];
    for (const p of placed) {
      if (p.perceivedDb === null) continue;
      const trimDb = Math.max(-8, Math.min(8, medianDb - p.perceivedDb));
      if (Math.abs(trimDb) > 0.2) {
        const g = Math.pow(10, trimDb / 20);
        for (let i = 0; i < p.samples.length; i++) p.samples[i] *= g;
      }
    }
  }

  // UTAU-style note overlap crossfade: smoothly cosine-fade each note's tail across a 30 ms overlap
  // into the next note's onset (similar to oto.ini overlap) so syllables connect without abrupt cuts.
  const xfade = Math.round(0.03 * sr);
  for (let i = 0; i + 1 < placed.length; i++) {
    const cur = placed[i];
    const next = placed[i + 1];
    const maxEnd = next.startSample + xfade;
    const curEnd = cur.startSample + cur.samples.length;
    if (curEnd > maxEnd) {
      const keep = Math.max(xfade, maxEnd - cur.startSample);
      const trimmed = cur.samples.slice(0, keep);
      const fadeLen = Math.min(xfade, trimmed.length);
      for (let j = 0; j < fadeLen; j++) {
        const p = j / Math.max(1, fadeLen);
        trimmed[trimmed.length - 1 - j] *= Math.sin((p * Math.PI) / 2);
      }
      cur.samples = trimmed;
    }
  }

  let totalSamples = Math.round(((beatCursorMs + 200) / 1000) * sr);
  for (const p of placed) totalSamples = Math.max(totalSamples, p.startSample + p.samples.length);
  const out = new Float32Array(totalSamples);
  for (const p of placed) {
    for (let i = 0; i < p.samples.length && p.startSample + i < out.length; i++) {
      out[p.startSample + i] += p.samples[i];
    }
  }

  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const gain = gainForPeak(peak, -1);
  for (let i = 0; i < out.length; i++) out[i] *= gain;

  return {
    samples: out,
    sampleRate: sr,
    lyrics: spec.lyrics,
    durationSec: out.length / sr,
  };
}
