import { findConsonantPreset } from '../consonant/presets.js';
import { KOREAN_CODAS } from '../consonant/presets-ko.js';
import { pitchShiftFormantPreservingPcm } from '../pitchShift.js';
import { UTAU_SAMPLE_RATE, gainForPeak } from '../utauPcm.js';
import {
  consonantLengthFactor,
  consonantLevelDb,
  consonantLevelDbByVowel,
  scaleConsonantBody,
  type PreparedTandoku,
  type TandokuSettings,
} from './build.js';
import { ENGLISH_CONSONANTS, ENGLISH_VOWELS, type EnglishConsonant, type EnglishVowel } from './english.js';
import { KOREAN_ONSET_LIST, KOREAN_VOWEL_FORMANTS, koreanVowelFields, type KoreanVowel } from './korean.js';
import type { VoicebankLanguageId } from './languageAdapter.js';
import { aWeightedOffsetDb } from './loudness.js';
import { renderPhonemeSequence, type Phoneme } from './sequence.js';
import { toMaterialNoiseMap } from './sourceManager.js';
import type { PreparedVowelSource } from './vowel.js';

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
  vowel: 'a' | 'i' | 'u' | 'e' | 'o',
  settings: TandokuSettings,
): TestPhraseNote {
  const lenFactor = consonantLengthFactor(settings, settings.level);
  const vowelMs = Math.max(220, Math.round(beats * BEAT_MS - 30));
  const phonemes: Phoneme[] = [{ kind: 'rest', ms: 25 }];
  if (consonant) {
    const spec = findConsonantPreset(consonant);
    phonemes.push({ kind: 'consonant', id: consonant, spec: spec ? scaleConsonantBody(spec, lenFactor) : undefined });
  }
  phonemes.push({ kind: 'vowel', vowel, vowelKey: vowel, ms: vowelMs });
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
function shiftVowelSource(src: PreparedVowelSource, semitones: number): PreparedVowelSource {
  if (semitones === 0) return src;
  const ratio = Math.pow(2, semitones / 12);
  const sr = src.sampleRate;
  const shift = (x: Float32Array) => (x.length >= 64 ? pitchShiftFormantPreservingPcm(x, sr, ratio, src.f0) : x.slice());
  return {
    sampleRate: sr,
    loop: shift(src.loop),
    attack: shift(src.attack),
    tail: shift(src.tail),
    f0: src.f0 * ratio,
  };
}

/**
 * Renders the Twinkle Twinkle Little Star singing test phrase in the requested language,
 * aligning each note's vowel onset to the beat and keeping formants & unvoiced consonants natural.
 */
export function renderTestPhrase(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  language: VoicebankLanguageId,
): RenderedTestPhrase {
  const sr = UTAU_SAMPLE_RATE;
  const spec = twinkleTestPhrase(language, settings);

  // Cache shifted vowel sources per (PreparedVowelSource, semitones) so only the 6 melody pitches are computed once.
  const shiftCache = new Map<PreparedVowelSource, Map<number, PreparedVowelSource>>();
  const getShifted = (src: PreparedVowelSource, semi: number): PreparedVowelSource => {
    if (semi === 0) return src;
    let inner = shiftCache.get(src);
    if (!inner) shiftCache.set(src, (inner = new Map()));
    let hit = inner.get(semi);
    if (!hit) {
      hit = shiftVowelSource(src, semi);
      inner.set(semi, hit);
    }
    return hit;
  };

  const materialNoises = toMaterialNoiseMap(prepared);
  const cLevelDb = consonantLevelDb(prepared, settings, settings.level);
  const cLevelByVowel = consonantLevelDbByVowel(prepared, settings, settings.level);

  const placed: Array<{ startSample: number; samples: Float32Array; perceivedDb: number | null }> = [];
  let beatCursorMs = 220; // Room for initial pre-utterance consonant

  // Center the 9-semitone melody span (-4..+5 st) around the bank's base pitch (targetHz) so pitch
  // excursion stays within a natural musical +-5 semitones instead of stretching +9 st upward.
  const MELODY_CENTER_OFFSET = -4;

  spec.notes.forEach((note, idx) => {
    const noteSemitones = note.semitones + MELODY_CENTER_OFFSET;
    // Only pitch-shift the specific vowel source(s) actually sung by this note (avoids shifting unused vowels).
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
          const shifted = getShifted(entry.vowelSource, noteSemitones);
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
      ? getShifted(prepared.vowelSource, noteSemitones)
      : firstDedicated;

    const r = renderPhonemeSequence(note.phonemes, {
      vowelSource: baseSrc,
      vowelSources,
      vowelMaterialNoises: materialNoises,
      consonantNoise: prepared.consonantNoise,
      consonantNoises: prepared.consonantNoises,
      consonantClips: prepared.consonantClips,
      consonantSourceMode: settings.consonantSourceMode,
      consonantClipScale: consonantLengthFactor(settings, settings.level),
      materialNoise: prepared.materialNoise,
      level: settings.level,
      material: settings.material,
      vowelRmsDb: settings.vowelRmsDb,
      vowelMode: settings.vowelMode,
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

  // Trim any overlap where a previous note's tail runs deep into the next note (keep a clean 20 ms crossfade).
  const xfade = Math.round(0.02 * sr);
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
        trimmed[trimmed.length - 1 - j] *= j / fadeLen;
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
