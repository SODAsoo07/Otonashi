import { BiquadFilter, createBiquadCoefficients } from '../biquad.js';
import { renderConsonant } from '../consonant/render.js';
import { JAPANESE_VOWEL_FORMANTS } from '../consonant/vowels.js';
import { buildFrqCurve, encodeFrq } from '../frq.js';
import { UTAU_SAMPLE_RATE } from '../utauPcm.js';
import { encodeWav16 } from '../wav.js';
import type { PreparedTandoku, TandokuSettings, VoicebankFile } from './build.js';
import { ENGLISH_VOWEL_LIST } from './english.js';
import { KOREAN_VOWEL_FORMANTS, type KoreanVowel } from './korean.js';
import type { VoicebankLanguageId } from './languageAdapter.js';
import { otoLine, otoProblems, type OtoEntry } from './oto.js';
import { renderPhonemeSequence } from './sequence.js';
import { toMaterialNoiseMap, toPreparedVowelSourceMap } from './sourceManager.js';
import { rotatedNoise } from './texture.js';

/**
 * Optional non-lyric voicebank extras:
 * - `br1` / `br2`: airy breath sounds derived from the bank's consonant/material noise
 * - `vf`: standalone low-frequency vocal fry / creaky glottal texture
 * - `vf {v}`: vowel-attached vocal fry onset transitioning smoothly into each vowel
 * - `{v} R`: ending breath (vowel gently decays while crossfading into a trailing breath)
 */

const SR = UTAU_SAMPLE_RATE;

export interface ExtraPart {
  stem: string;
  alias: string;
  samples: Float32Array;
  oto: OtoEntry;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

function makeBreathPart(
  stem: string,
  alias: string,
  durationMs: number,
  riseMs: number,
  fallMs: number,
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  gain: number,
  seed: number,
): ExtraPart {
  const noise = prepared.consonantNoise ?? (prepared.materialNoise ? rotatedNoise(prepared.materialNoise, seed) : undefined);
  const rendered = renderConsonant(
    {
      id: alias,
      family: 'voiceless-fricative',
      segments: [{ kind: 'aspiration', durationMs, levelDb: -10, riseMs, fallMs }],
    },
    { sampleRate: SR, vowel: JAPANESE_VOWEL_FORMANTS.a, f0: settings.targetHz, vowelRmsDb: settings.vowelRmsDb, seed },
    { noise },
  );
  const lead = Math.round(SR * 0.04);
  const tail = Math.round(SR * 0.06);
  const samples = new Float32Array(lead + rendered.samples.length + tail);
  for (let i = 0; i < rendered.samples.length; i++) {
    samples[lead + i] = Math.max(-0.99, Math.min(0.99, rendered.samples[i] * gain));
  }
  const fileMs = (samples.length / SR) * 1000;
  const off = 20;
  const pre = 30;
  const fix = Math.min(fileMs - 40, pre + Math.round(durationMs * 0.35));
  const cut = Math.min(fileMs - 10, off + Math.round(durationMs + 20));
  return {
    stem,
    alias,
    samples,
    oto: {
      filename: `${stem}.wav`,
      alias,
      offsetMs: round1(off),
      consonantMs: round1(Math.max(pre + 10, fix - off)),
      cutoffMs: round1(-(cut - off)),
      preutterMs: round1(pre),
      overlapMs: 15,
    },
  };
}

function makeVocalFryPart(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  gain: number,
  seed: number,
): ExtraPart {
  const stem = 'extra_vf';
  const alias = 'vf';
  const bodyMs = 280;
  const lead = Math.round(SR * 0.04);
  const body = Math.round((bodyMs / 1000) * SR);
  const tail = Math.round(SR * 0.08);
  const samples = new Float32Array(lead + body + tail);

  // Deterministic pseudo-random jittered glottal fry pulse train (~48-65 Hz) filtered through a soft loop blend.
  let rng = seed >>> 0;
  const nextRand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 0xffffffff;
  };
  const srcLoop = prepared.vowelSource.loop;
  let pos = 0;
  while (pos < body) {
    const periodMs = 15 + nextRand() * 7; // ~45..66 Hz creak
    const periodSmp = Math.max(120, Math.round((periodMs / 1000) * SR));
    const amp = (0.55 + nextRand() * 0.45) * 0.32;
    const pulseLen = Math.min(Math.round(SR * 0.008), periodSmp);
    for (let k = 0; k < pulseLen && pos + k < body; k++) {
      const env = Math.sin((Math.PI * k) / pulseLen) * Math.exp(-k / (SR * 0.0022));
      const loopVal = srcLoop.length > 0 ? srcLoop[(pos + k) % srcLoop.length] : 1;
      const sig = (0.55 * (1 - k / pulseLen) + 0.45 * Math.tanh(loopVal * 2.5)) * env * amp;
      samples[lead + pos + k] = sig;
    }
    pos += periodSmp;
  }
  const fade = Math.round(SR * 0.035);
  for (let i = 0; i < fade && i < body; i++) {
    const w = i / fade;
    samples[lead + i] *= w;
    samples[lead + body - 1 - i] *= w;
  }
  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.max(-0.99, Math.min(0.99, samples[i] * gain));
  }
  const fileMs = (samples.length / SR) * 1000;
  return {
    stem,
    alias,
    samples,
    oto: {
      filename: `${stem}.wav`,
      alias,
      offsetMs: 25,
      consonantMs: 85,
      cutoffMs: round1(-(fileMs - 45)),
      preutterMs: 20,
      overlapMs: 12,
    },
  };
}

function makeVocalFryVowelPart(
  vowelKey: string,
  language: VoicebankLanguageId,
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  gain: number,
  seed: number,
): ExtraPart {
  const stem = `extra_vf_${vowelKey}`;
  const alias = `vf ${vowelKey}`;
  const jaMap: Record<KoreanVowel, 'a' | 'i' | 'u' | 'e' | 'o'> = { a: 'a', eo: 'o', o: 'o', u: 'u', eu: 'u', i: 'i', e: 'e' };
  const vowelMs = 340;
  const phonemeVowel = language === 'ja'
    ? ({ kind: 'vowel' as const, vowel: vowelKey as 'a' | 'i' | 'u' | 'e' | 'o', vowelKey, ms: vowelMs })
    : language === 'ko'
      ? ({
          kind: 'vowel' as const,
          vowel: jaMap[vowelKey as KoreanVowel] ?? 'a',
          vowelKey,
          ms: vowelMs,
          formants: KOREAN_VOWEL_FORMANTS[vowelKey as KoreanVowel],
          korean: vowelKey as KoreanVowel,
        })
      : (() => {
          const def = ENGLISH_VOWEL_LIST.find(v => v.id === vowelKey)!;
          return {
            kind: 'vowel' as const,
            vowel: def.nearestJa,
            vowelKey: def.id,
            ms: vowelMs,
            formants: def.formants,
            offGlide: def.offGlide,
          };
        })();

  const r = renderPhonemeSequence(
    [
      { kind: 'rest', ms: 160 },
      phonemeVowel,
      { kind: 'rest', ms: 80 },
    ],
    {
      vowelSource: prepared.vowelSource,
      vowelSources: toPreparedVowelSourceMap(prepared),
      vowelMaterialNoises: toMaterialNoiseMap(prepared),
      materialNoise: prepared.materialNoise,
      level: settings.level,
      material: settings.material,
      rawVowelDirect: settings.rawVowelDirect,
      vowelRmsDb: settings.vowelRmsDb,
      vowelMode: settings.vowelMode,
      vowelTracts: settings.vowelTracts,
      koreanVowelTracts: settings.koreanVowelTracts,
      englishVowelTracts: settings.englishVowelTracts,
      formantScale: settings.formantScale,
      seed,
    },
  );

  // Synthesize a 130 ms creaky onset fry gated over a copy of the vowel's own steady timbre
  // so the fry carries the exact vowel color before seamlessly igniting into modal voicing.
  const v = r.phonemes[1];
  const fryLen = Math.min(v.start - Math.round(SR * 0.02), Math.round(SR * 0.13));
  const fryStart = Math.max(0, v.start - fryLen);
  const overlapLen = Math.min(Math.round(SR * 0.045), Math.max(1, v.end - v.start));
  const steadyLen = Math.max(1, Math.min(fryLen + overlapLen, v.end - v.start));
  const fryLp = new BiquadFilter(createBiquadCoefficients('lowpass', 2200, 0.707, SR));

  let rng = (seed + 503) >>> 0;
  const nextRand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 0xffffffff;
  };
  const fryBuf = new Float32Array(fryLen + overlapLen);
  let pos = 0;
  while (pos < fryBuf.length) {
    const periodMs = 15 + nextRand() * 7; // ~45..66 Hz glottal fry
    const periodSmp = Math.max(120, Math.round((periodMs / 1000) * SR));
    const amp = 0.65 + nextRand() * 0.35;
    const pulseLen = Math.min(Math.round(SR * 0.0085), periodSmp);
    for (let k = 0; k < pulseLen && pos + k < fryBuf.length; k++) {
      const env = Math.sin((Math.PI * k) / pulseLen) * Math.exp(-k / (SR * 0.0024));
      const vSample = r.samples[v.start + ((pos + k) % steadyLen)];
      fryBuf[pos + k] = fryLp.process(vSample * env * amp * 1.4);
    }
    pos += periodSmp;
  }

  const samples = r.samples.slice();
  const fadeIn = Math.min(Math.round(SR * 0.015), Math.floor(fryLen / 3));
  for (let k = 0; k < fryLen; k++) {
    const w = k < fadeIn ? k / Math.max(1, fadeIn) : 1;
    samples[fryStart + k] += fryBuf[k] * w;
  }
  // Crossfade fry tail into modal vowel onset over 45 ms.
  for (let k = 0; k < overlapLen; k++) {
    const p = k / Math.max(1, overlapLen);
    const vFade = Math.sin((p * Math.PI) / 2);
    const fFade = Math.cos((p * Math.PI) / 2);
    samples[v.start + k] = r.samples[v.start + k] * vFade + fryBuf[fryLen + k] * fFade;
  }
  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.max(-0.99, Math.min(0.99, samples[i] * gain));
  }

  const fileMs = (samples.length / SR) * 1000;
  const fStartMs = (fryStart / SR) * 1000;
  const vStartMs = (v.start / SR) * 1000;
  const vEndMs = (v.end / SR) * 1000;
  const off = Math.max(0, fStartMs - 10);
  const pre = Math.max(2, vStartMs - off);
  const fix = Math.min(fileMs - 20, vStartMs + 55);
  const cut = Math.min(fileMs - 8, vEndMs - 40);
  return {
    stem,
    alias,
    samples,
    oto: {
      filename: `${stem}.wav`,
      alias,
      offsetMs: round1(off),
      consonantMs: round1(Math.max(pre + 8, fix - off)),
      cutoffMs: round1(-(cut - off)),
      preutterMs: round1(pre),
      overlapMs: round1(Math.min(20, Math.max(4, pre / 3))),
    },
  };
}

function makeEndingVowelPart(
  vowelKey: string,
  language: VoicebankLanguageId,
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  gain: number,
  seed: number,
): ExtraPart {
  const stem = `extra_end_${vowelKey}`;
  const alias = `${vowelKey} R`;
  const jaMap: Record<KoreanVowel, 'a' | 'i' | 'u' | 'e' | 'o'> = { a: 'a', eo: 'o', o: 'o', u: 'u', eu: 'u', i: 'i', e: 'e' };
  const vowelMs = 520;
  const phonemeVowel = language === 'ja'
    ? ({
        kind: 'vowel' as const,
        vowel: vowelKey as 'a' | 'i' | 'u' | 'e' | 'o',
        vowelKey,
        ms: vowelMs,
      })
    : language === 'ko'
      ? ({
          kind: 'vowel' as const,
          vowel: jaMap[vowelKey as KoreanVowel] ?? 'a',
          vowelKey,
          ms: vowelMs,
          formants: KOREAN_VOWEL_FORMANTS[vowelKey as KoreanVowel],
          korean: vowelKey as KoreanVowel,
        })
      : (() => {
          const def = ENGLISH_VOWEL_LIST.find(v => v.id === vowelKey)!;
          return {
            kind: 'vowel' as const,
            vowel: def.nearestJa,
            vowelKey: def.id,
            ms: vowelMs,
            formants: def.formants,
            offGlide: def.offGlide,
          };
        })();

  const breathFormants = language === 'ja'
    ? JAPANESE_VOWEL_FORMANTS[vowelKey as 'a' | 'i' | 'u' | 'e' | 'o']
    : language === 'ko'
      ? KOREAN_VOWEL_FORMANTS[vowelKey as KoreanVowel]
      : (ENGLISH_VOWEL_LIST.find(v => v.id === vowelKey)?.formants ?? JAPANESE_VOWEL_FORMANTS.a);

  const r = renderPhonemeSequence(
    [
      { kind: 'rest', ms: 60 },
      phonemeVowel,
      { kind: 'rest', ms: 160 },
    ],
    {
      vowelSource: prepared.vowelSource,
      vowelSources: toPreparedVowelSourceMap(prepared),
      vowelMaterialNoises: toMaterialNoiseMap(prepared),
      materialNoise: prepared.materialNoise,
      level: settings.level,
      material: settings.material,
      rawVowelDirect: settings.rawVowelDirect,
      vowelRmsDb: settings.vowelRmsDb,
      vowelMode: settings.vowelMode,
      vowelTracts: settings.vowelTracts,
      koreanVowelTracts: settings.koreanVowelTracts,
      englishVowelTracts: settings.englishVowelTracts,
      formantScale: settings.formantScale,
      seed,
    },
  );
  // Human-modeled ending breath (modal vowel -> breathy softening -> whispered vowel exhale -> 0):
  // 1. Progressively soften upper harmonics (low-pass 1050 Hz crossfade) as vocal folds relax open.
  // 2. Band-limit vowel-colored aspiration (550 Hz HP .. ~F3*1.45 LP) so it sounds like real
  //    whispered vowel air rather than harsh broadband hiss.
  // 3. Fade breath in early (x=0.12..0.55) while the darkened vowel is still clearly audible,
  //    then taper both smoothly together (voicing finishes gently slightly before the whisper tail).
  const v = r.phonemes[1];
  const vowelDecayLen = Math.min(Math.round(SR * 0.26), Math.max(1, v.end - v.start));
  const decayStart = v.end - vowelDecayLen;
  const breathOverhang = Math.round(SR * 0.085);
  const totalDecayLen = vowelDecayLen + breathOverhang;
  const decayEnd = decayStart + totalDecayLen;
  const breathStart = decayStart + Math.round(totalDecayLen * 0.12);
  const breathLen = Math.max(1, decayEnd - breathStart);
  const breathFadeIn = Math.min(Math.round(SR * 0.14), Math.floor(breathLen * 0.65));

  const voicedEnv = (sampleIdx: number): number => {
    if (sampleIdx <= decayStart) return 1;
    const x = (sampleIdx - decayStart) / totalDecayLen;
    if (x >= 0.84) return 0;
    return Math.pow(Math.cos(((x / 0.84) * Math.PI) / 2), 1.65);
  };

  const breathEnv = (sampleIdx: number): number => {
    if (sampleIdx <= decayStart) return 0;
    if (sampleIdx >= decayEnd) return 0;
    const x = (sampleIdx - decayStart) / totalDecayLen;
    return Math.pow(Math.cos((x * Math.PI) / 2), 3.1);
  };

  const breathNoise = prepared.consonantNoise ?? (prepared.materialNoise ? rotatedNoise(prepared.materialNoise, seed + 101) : undefined);
  const rawBreath = renderConsonant(
    {
      id: `${vowelKey}_end_br`,
      family: 'voiceless-fricative',
      // Subtle vowel-tract aspiration shaped cleanly by band filters + shared fade envelope.
      segments: [{ kind: 'aspiration', durationMs: (breathLen / SR) * 1000 + 25, levelDb: -24, riseMs: 0, fallMs: 0 }],
    },
    { sampleRate: SR, vowel: breathFormants, f0: settings.targetHz, vowelRmsDb: settings.vowelRmsDb, seed: seed + 101 },
    { noise: breathNoise },
  );

  // Shape aspiration into natural whispered vowel air (remove rumble & harsh >5 kHz hiss).
  const brHp = new BiquadFilter(createBiquadCoefficients('highpass', 550, 0.707, SR));
  const brLpHz = Math.min(4800, Math.max(2600, breathFormants.f3 * 1.45));
  const brLp = new BiquadFilter(createBiquadCoefficients('lowpass', brLpHz, 0.707, SR));
  const breath = new Float32Array(rawBreath.samples.length);
  for (let i = 0; i < rawBreath.samples.length; i++) {
    breath[i] = brLp.process(brHp.process(rawBreath.samples[i]));
  }

  // Pre-warm a gentle low-pass filter on the vowel so modal->breathy softening has zero click.
  const vowelLp = new BiquadFilter(createBiquadCoefficients('lowpass', 1050, 0.707, SR));
  const totalLen = Math.max(r.samples.length, decayEnd + Math.round(SR * 0.06));
  const samples = new Float32Array(totalLen);
  samples.set(r.samples, 0);

  for (let i = v.start; i < samples.length; i++) {
    const dry = samples[i];
    const soft = vowelLp.process(dry);
    if (i >= decayStart) {
      const x = Math.min(1, (i - decayStart) / totalDecayLen);
      const darkMix = Math.min(1, x * 1.45);
      const blended = dry * (1 - darkMix) + soft * darkMix;
      samples[i] = blended * voicedEnv(i);
    }
  }

  // Blend in whispered vowel air while the darkened vowel is still clearly present, fading together to 0.
  for (let k = 0; k < breathLen && breathStart + k < samples.length && k < breath.length; k++) {
    const idx = breathStart + k;
    const fadeIn = k < breathFadeIn ? Math.sin(((k / Math.max(1, breathFadeIn)) * Math.PI) / 2) : 1;
    samples[idx] += breath[k] * fadeIn * breathEnv(idx);
  }

  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.max(-0.99, Math.min(0.99, samples[i] * gain));
  }
  const fileMs = (samples.length / SR) * 1000;
  const start = (v.start / SR) * 1000;
  const end = (v.end / SR) * 1000;
  const decayEndMs = (decayEnd / SR) * 1000;
  const off = Math.max(start + 80, end - 300);
  const preAt = (decayStart / SR) * 1000 + 60;
  const fixEnd = Math.min(fileMs - 10, end - 10);
  const cutEnd = Math.min(fileMs - 4, decayEndMs + 25);
  const pre = Math.max(2, preAt - off);
  return {
    stem,
    alias,
    samples,
    oto: {
      filename: `${stem}.wav`,
      alias,
      offsetMs: round1(off),
      consonantMs: round1(Math.max(pre + 5, fixEnd - off)),
      cutoffMs: round1(-(cutEnd - off)),
      preutterMs: round1(pre),
      overlapMs: round1(Math.min(25, Math.max(4, pre / 2))),
    },
  };
}

/** Returns the vowel keys used for ending breath (`{v} R`) extra parts for a language. */
export function extraEndingVowelKeys(language: VoicebankLanguageId): string[] {
  if (language === 'ja') return ['a', 'i', 'u', 'e', 'o'];
  if (language === 'ko') return ['a', 'eo', 'o', 'u', 'eu', 'i', 'e'];
  return ENGLISH_VOWEL_LIST.map(v => v.id);
}

/** Renders a single extra part (`br1`, `br2`, `vf`, `vf {v}`, or `{v} R`) for instant Quick Listen auditioning. */
export function renderSingleExtraPart(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  language: VoicebankLanguageId,
  alias: string,
  gain = 1,
): ExtraPart | null {
  const seed = (settings.seed * 7919 + 9100) >>> 0;
  if (alias === 'br1') return makeBreathPart('extra_br1', 'br1', 240, 40, 90, prepared, settings, gain, seed + 1);
  if (alias === 'br2') return makeBreathPart('extra_br2', 'br2', 420, 65, 140, prepared, settings, gain, seed + 2);
  if (alias === 'vf') return makeVocalFryPart(prepared, settings, gain, seed + 3);
  if (alias.startsWith('vf ')) {
    const vk = alias.slice(3);
    const keys = extraEndingVowelKeys(language);
    const idx = keys.indexOf(vk);
    if (idx >= 0) return makeVocalFryVowelPart(vk, language, prepared, settings, gain, seed + 50 + idx);
  }
  if (alias.endsWith(' R')) {
    const vk = alias.slice(0, -2);
    const keys = extraEndingVowelKeys(language);
    const idx = keys.indexOf(vk);
    if (idx >= 0) return makeEndingVowelPart(vk, language, prepared, settings, gain, seed + 10 + idx);
  }
  return null;
}

/** Builds all optional breath, vocal fry, and vowel-ending extra parts for a voicebank. */
export function buildExtraParts(
  prepared: PreparedTandoku,
  settings: TandokuSettings,
  language: VoicebankLanguageId,
  existingAliases: ReadonlySet<string>,
  gain: number,
): ExtraPart[] {
  const parts: ExtraPart[] = [];
  const seed = (settings.seed * 7919 + 9100) >>> 0;

  if (!existingAliases.has('br1')) {
    parts.push(makeBreathPart('extra_br1', 'br1', 240, 40, 90, prepared, settings, gain, seed + 1));
  }
  if (!existingAliases.has('br2')) {
    parts.push(makeBreathPart('extra_br2', 'br2', 420, 65, 140, prepared, settings, gain, seed + 2));
  }
  if (!existingAliases.has('vf')) {
    parts.push(makeVocalFryPart(prepared, settings, gain, seed + 3));
  }

  const vowelKeys = extraEndingVowelKeys(language);

  vowelKeys.forEach((vk, idx) => {
    const vfAlias = `vf ${vk}`;
    if (!existingAliases.has(vfAlias)) {
      parts.push(makeVocalFryVowelPart(vk, language, prepared, settings, gain, seed + 50 + idx));
    }
  });

  vowelKeys.forEach((vk, idx) => {
    const alias = `${vk} R`;
    if (existingAliases.has(alias)) return;
    parts.push(makeEndingVowelPart(vk, language, prepared, settings, gain, seed + 10 + idx));
  });

  // Safety filter: guarantee every emitted oto entry is structurally valid.
  return parts.filter(p => otoProblems(p.oto, (p.samples.length / SR) * 1000).length === 0);
}

/** Encodes extra parts into WAV + FRQ files and appends their oto entries to the bank's `oto.ini`. */
export function appendExtraPartsToFiles(
  baseFiles: VoicebankFile[],
  extras: ExtraPart[],
  settings: TandokuSettings,
): VoicebankFile[] {
  if (extras.length === 0) return baseFiles;
  const out = [...baseFiles];
  for (const p of extras) {
    // Pure breaths (br1/br2) and standalone vocal fry (vf) have no modal pitch; keep f0 = 0
    // so Moresampler/libllsm treats them as noise/aperiodic rather than forcing tonal harmonics.
    const isUnvoicedExtra = p.alias === 'br1' || p.alias === 'br2' || p.alias === 'vf';
    const curve = buildFrqCurve(p.samples, SR, {
      stepSamples: 256,
      targetHz: settings.targetHz,
      unvoiced: isUnvoicedExtra,
    });
    out.push({ path: `${p.stem}.wav`, bytes: encodeWav16({ sampleRate: SR, channels: [p.samples] }) });
    out.push({ path: `${p.stem}_wav.frq`, bytes: new Uint8Array(encodeFrq(curve, 256)) });
  }
  const otoIdx = out.findIndex(f => f.path === 'oto.ini');
  if (otoIdx >= 0) {
    const extraBytes = new TextEncoder().encode(`${extras.map(p => otoLine(p.oto)).join('\r\n')}\r\n`);
    const prev = out[otoIdx].bytes;
    const merged = new Uint8Array(prev.byteLength + extraBytes.byteLength);
    merged.set(prev, 0);
    merged.set(extraBytes, prev.byteLength);
    out[otoIdx] = { path: 'oto.ini', bytes: merged };
  }
  return out;
}
