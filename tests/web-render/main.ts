/**
 * Runs inside Electron (Chromium) because the Web Audio renderers need OfflineAudioContext.
 * Driven by scripts/test-web-render.cjs, which compares the fingerprints against
 * tests/golden/web-render.json.
 */
import { renderClassicConsonant, type ClassicConsonantParams } from '../../packages/engine-renderer/src/web/renderClassicConsonant';
import { renderPitchTune, type PitchTuneParams } from '../../packages/engine-renderer/src/web/pitchTune';
import { renderCvMix, type CvMixParams } from '../../packages/engine-renderer/src/web/cvMix';
import { renderTract, type TractFrame, type TractRenderParams, type TractRenderSources } from '../../packages/engine-renderer/src/web/tractRender';
import { KOREAN_CODAS, KOREAN_ONSETS } from '../../packages/engine-renderer/src/consonant/presets-ko';
import { renderStudioChain, renderStudioFormantFilter, type StudioChainParams } from '../../packages/engine-renderer/src/web/studioChain';

const SAMPLE_RATE = 44100;

const off = { on: false, freq: 1000, q: 1 };
const defaultEq: ClassicConsonantParams['eqBands'] = [
  { on: false, type: 'highpass', freq: 80, q: 0.7, gain: 0 },
];

const base: ClassicConsonantParams = {
  durationMs: 200, attackMs: 10, decayMs: 50, sustain: 0.2, releaseMs: 100, gain: 1,
  noiseType: 'white', baseSource: 'synth', sourceMix: 0, voiceFreq: 120, voiceWave: 'sawtooth',
  hpFilter: off, lpFilter: off, bpFilter: off, eqBands: defaultEq,
  transient: { on: false, gain: 0.8, freq: 1000, decayMs: 15 },
  seed: 12345,
};

/** Cases mirror the tab's presets (ConsonantGeneratorTab applyPreset) plus mixed-source and EQ paths. */
const cases: Record<string, ClassicConsonantParams> = {
  default: base,
  presetS: {
    ...base, durationMs: 190, attackMs: 6, decayMs: 35, sustain: 0.86, releaseMs: 42, gain: 0.95,
    hpFilter: { on: true, freq: 4300, q: 0.9 }, bpFilter: { on: true, freq: 7600, q: 2.4 }, lpFilter: { on: true, freq: 13000, q: 0.9 },
    transient: { on: true, gain: 0.22, freq: 7200, decayMs: 5 },
  },
  presetK: {
    ...base, durationMs: 86, attackMs: 1, decayMs: 24, sustain: 0, releaseMs: 34, gain: 1,
    hpFilter: { on: true, freq: 1200, q: 0.8 }, bpFilter: { on: true, freq: 1900, q: 2.7 }, lpFilter: { on: true, freq: 7600, q: 0.9 },
    transient: { on: true, gain: 1.02, freq: 1950, decayMs: 10 },
  },
  presetBPink: {
    ...base, durationMs: 28, attackMs: 1, decayMs: 17, sustain: 0.22, releaseMs: 24, gain: 0.9, sourceMix: 0.72, noiseType: 'pink',
    hpFilter: { on: true, freq: 180, q: 0.7 }, bpFilter: { on: true, freq: 780, q: 1.5 }, lpFilter: { on: true, freq: 3000, q: 0.8 },
    transient: { on: true, gain: 0.38, freq: 760, decayMs: 10 },
  },
  toneWithEq: {
    ...base, sourceMix: 1, voiceWave: 'square', voiceFreq: 220,
    eqBands: [
      { on: true, type: 'highpass', freq: 120, q: 0.7, gain: 0 },
      { on: true, type: 'peaking', freq: 1500, q: 1, gain: 6 },
      { on: false, type: 'lowpass', freq: 8000, q: 0.7, gain: 0 },
    ],
  },
};

interface Fingerprint {
  length: number;
  hash: string;
  peak: number;
  rms: number;
}

/** FNV-1a over the raw float bytes: any sample change changes the hash. */
function fingerprint(buffer: AudioBuffer): Fingerprint {
  const data = buffer.getChannelData(0);
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ bytes.length;
  for (let i = 0; i < bytes.length; i += 1) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ bytes[bytes.length - 1 - i], 0x01000193) >>> 0;
  }
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) {
    const v = Math.abs(data[i]);
    if (v > peak) peak = v;
    sum += data[i] * data[i];
  }
  return {
    length: data.length,
    hash: h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0'),
    peak: Number(peak.toFixed(6)),
    rms: Number(Math.sqrt(sum / Math.max(1, data.length)).toFixed(6)),
  };
}

async function run() {
  const fingerprints: Record<string, Fingerprint> = {};
  const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
  const render = (params: ClassicConsonantParams) => renderClassicConsonant(params, { sampleRate: SAMPLE_RATE });

  for (const [name, params] of Object.entries(cases)) {
    const first = fingerprint(await render(params));
    const second = fingerprint(await render(params));
    fingerprints[`classicConsonant.${name}`] = first;
    checks.push({ name: `classicConsonant.${name} is deterministic`, ok: first.hash === second.hash });
    checks.push({ name: `classicConsonant.${name} is not silent`, ok: first.peak > 1e-4, detail: `peak ${first.peak}` });
  }

  const reseeded = fingerprint(await render({ ...cases.presetS, seed: 54321 }));
  checks.push({ name: 'classicConsonant: a new seed changes the noise', ok: reseeded.hash !== fingerprints['classicConsonant.presetS'].hash });

  const expectedLength = Math.ceil((cases.presetK.durationMs / 1000) * SAMPLE_RATE);
  checks.push({ name: 'classicConsonant: length follows durationMs', ok: fingerprints['classicConsonant.presetK'].length === expectedLength });

  // Pitch tuning (studio side panel): a 220 Hz sawtooth-ish source moved up a fifth and down an octave.
  const source = new AudioBuffer({ numberOfChannels: 1, length: SAMPLE_RATE / 2, sampleRate: SAMPLE_RATE });
  const sourceData = source.getChannelData(0);
  for (let i = 0; i < sourceData.length; i += 1) {
    const phase = (i * 220 / SAMPLE_RATE) % 1;
    sourceData[i] = 0.4 * (2 * phase - 1) + 0.2 * Math.sin(2 * Math.PI * 220 * i / SAMPLE_RATE);
  }
  const pitchCases: Record<string, PitchTuneParams> = {
    upFifthHighQuality: { sourceHz: 220, targetHz: 330, mode: 'high_quality' },
    downOctaveHighQuality: { sourceHz: 220, targetHz: 110, mode: 'high_quality' },
    upFifthLengthPreserve: { sourceHz: 220, targetHz: 330, mode: 'length_preserve' },
  };
  for (const [name, params] of Object.entries(pitchCases)) {
    const out = await renderPitchTune(source, params);
    fingerprints[`pitchTune.${name}`] = fingerprint(out);
    const ratio = params.targetHz / params.sourceHz;
    const expected = params.mode === 'length_preserve' ? source.length : Math.ceil(source.length / ratio);
    checks.push({ name: `pitchTune.${name} length`, ok: out.length === expected, detail: `${out.length} vs ${expected}` });
  }

  // C-V mixer: a noise-burst "consonant" and the tone "vowel" from above, two consonant clips.
  const consonant = await renderClassicConsonant(cases.presetK, { sampleRate: SAMPLE_RATE });
  const cvCases: Record<string, CvMixParams> = {
    basic: {
      vowelOffsetMs: 100, vowelStretchPct: 100, vowelGain: 1, vowelVolume: [{ t: 0, v: 1 }, { t: 1, v: 1 }],
      consonantOffsetsMs: [50], consonantStretchPct: 100, consonantGain: 1, consonantVolume: [{ t: 0, v: 1 }, { t: 1, v: 1 }],
      eqBands: [],
    },
    stretchedShapedEq: {
      vowelOffsetMs: 150, vowelStretchPct: 140, vowelGain: 0.8, vowelVolume: [{ t: 0, v: 0 }, { t: 0.1, v: 0 }, { t: 0.2, v: 1 }, { t: 1, v: 1 }],
      consonantOffsetsMs: [50, 120], consonantStretchPct: 80, consonantGain: 1.2, consonantVolume: [{ t: 0, v: 0 }, { t: 0.05, v: 1.2 }, { t: 0.2, v: 0.4 }, { t: 1, v: 0 }],
      eqBands: [
        { on: true, type: 'highpass', freq: 100, q: 0.7, gain: 0 },
        { on: true, type: 'peaking', freq: 1000, q: 1, gain: 4 },
        { on: false, type: 'highshelf', freq: 8000, q: 0.7, gain: 0 },
      ],
    },
  };
  for (const [name, params] of Object.entries(cvCases)) {
    const consonants = params.consonantOffsetsMs.map(() => consonant);
    fingerprints[`cvMix.${name}`] = fingerprint(await renderCvMix(params, { vowel: source, consonants }));
    const again = fingerprint(await renderCvMix(params, { vowel: source, consonants }));
    checks.push({ name: `cvMix.${name} is deterministic`, ok: again.hash === fingerprints[`cvMix.${name}`].hash });
  }

  // Studio chain: every section on, and bypass.
  const studioBase: StudioChainParams = {
    bypassEffects: false, effectsEnabled: true, formantEnabled: true,
    pitchCents: 0, genderShift: 1, masterGain: 1,
    eqBands: [{ on: true, type: 'peaking', freq: 1500, q: 1, gain: 3 }],
    formant: { f1: 700, f2: 1200, f3: 2600, f4: 3500, resonance: 2 },
    singersFormant: { enabled: true, freq: 3200, gain: 8, q: 3 },
    compressor: { threshold: -24, ratio: 4, attack: 0.003, release: 0.25 },
    delay: { enabled: true, time: 0.2, feedback: 0.3 },
    reverb: { enabled: true, mix: 0.3, seed: 777 },
    volume: [{ t: 0, v: 0 }, { t: 0.2, v: 1 }, { t: 1, v: 0.5 }],
    levelCompensation: false,
    normalize: true,
  };
  const studioCases: Record<string, StudioChainParams> = {
    allSections: studioBase,
    pitchedNoReverb: { ...studioBase, pitchCents: 300, reverb: { ...studioBase.reverb, enabled: false }, normalize: false },
    bypass: { ...studioBase, bypassEffects: true },
    levelCompensated: { ...studioBase, levelCompensation: true, normalize: false, reverb: { ...studioBase.reverb, enabled: false } },
  };
  for (const [name, params] of Object.entries(studioCases)) {
    fingerprints[`studioChain.${name}`] = fingerprint((await renderStudioChain(source, params)).buffer);
  }
  const reverbA = fingerprint((await renderStudioChain(source, studioBase)).buffer);
  const reverbB = fingerprint((await renderStudioChain(source, { ...studioBase, reverb: { ...studioBase.reverb, seed: 778 } })).buffer);
  {
    const plain = await renderStudioChain(source, { ...studioCases.levelCompensated, levelCompensation: false });
    const matched = await renderStudioChain(source, studioCases.levelCompensated);
    const rms = (b: AudioBuffer, n: number) => { const d = b.getChannelData(0); let s = 0; for (let i = 0; i < n; i++) s += d[i] * d[i]; return 20 * Math.log10(Math.sqrt(s / n)); };
    const n = source.length;
    const before = Math.abs(rms(plain.buffer, n) - rms(source, n));
    const after = Math.abs(rms(matched.buffer, n) - rms(source, n));
    checks.push({ name: 'studioChain: level compensation brings output RMS to the source', ok: after < 1 && after < before, detail: `off ${before.toFixed(2)} dB, on ${after.toFixed(2)} dB, applied ${matched.levelCompensationDb.toFixed(2)} dB` });
    checks.push({ name: 'studioChain: level compensation off reports 0 dB', ok: plain.levelCompensationDb === 0 });
  }
  checks.push({ name: 'studioChain: same reverb seed is deterministic', ok: reverbA.hash === fingerprints['studioChain.allSections'].hash });
  checks.push({ name: 'studioChain: a new reverb seed changes the impulse', ok: reverbA.hash !== reverbB.hash });
  fingerprints['studioFormantFilter.default'] = fingerprint(await renderStudioFormantFilter(source, {
    genderShift: 1.1, formant: studioBase.formant, singersFormant: studioBase.singersFormant,
  }));


  // Tract timeline: a tongue sweep (a -> i) with gender/breath/gain curves, then with consonant segments.
  const tractFrames = (n: number): TractFrame[] => Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return {
      tract: { x: 0.2 + 0.6 * t, y: 0.7 - 0.4 * t, lips: 0.7, lipLen: 0.5, throat: 0.5, nasal: 0.2 * t },
      gender: 1 + 0.1 * t,
      breath: 0.05 * (1 - t),
      gain: t < 0.1 ? t * 10 : 1,
    };
  });
  const tractBase: TractRenderParams = {
    sampleRate: SAMPLE_RATE, durationSec: 0.6,
    source: { kind: 'blend', blend: { sawtooth: 0.6, sine: 0.2, square: 0.1, noise: 0.1 } },
    noiseColor: 'pink', noiseFile: null,
    frames: tractFrames(61),
    pitchCurve: Array.from({ length: 101 }, (_, i) => 180 + 40 * Math.sin(i / 100 * Math.PI)),
    intensity: 1, fadeOutSec: 0.05,
    consonantSegments: [],
    eqBands: [{ on: true, type: 'highpass', freq: 80, q: 0.7, gain: 0 }],
    seed: 2024,
  };
  const tractCases: Record<string, { params: TractRenderParams; sources?: TractRenderSources }> = {
    sweep: { params: tractBase },
    sweepBrownNoPitch: { params: { ...tractBase, noiseColor: 'brown', pitchCurve: null } },
    withSegments: {
      params: {
        ...tractBase,
        consonantSegments: [
          { start: 0.0, end: 0.06, freq: 2500, bw: 1200, gain: 0.4, attack: 0.004, release: 0.02 },
          { start: 0.45, end: 0.55, freq: 1800, bw: 800, gain: 0.3, attack: 0.006, release: 0.02, sourceName: 'custom' },
        ],
      },
      sources: { consonantBuffers: { custom: consonant } },
    },
    fileSource: { params: { ...tractBase, source: { kind: 'file', loop: true }, noiseFile: { loop: true } }, sources: { sourceBuffer: source, noiseBuffer: consonant } },
  };
  for (const [name, { params, sources }] of Object.entries(tractCases)) {
    const first = fingerprint(await renderTract(params, sources));
    const again = fingerprint(await renderTract(params, sources));
    fingerprints[`tract.${name}`] = first;
    checks.push({ name: `tract.${name} is deterministic`, ok: first.hash === again.hash });
  }
  // Segment-renderer consonants on the timeline: onset ㅋ leading into the vowel at 0.3 s, coda ㄴ from 0.45 s.
  const withSpecs: TractRenderParams = {
    ...tractBase,
    specConsonants: [
      { start: 0.1, end: 0.3, role: 'onset', spec: KOREAN_ONSETS['ㅋ'], gain: 1 },
      { start: 0.45, end: 0.58, role: 'coda', spec: KOREAN_CODAS['ㄴ'], gain: 1 },
    ],
  };
  const specOut = await renderTract(withSpecs);
  fingerprints['tract.specConsonants'] = fingerprint(specOut);
  checks.push({ name: 'tract.specConsonants is deterministic', ok: fingerprint(await renderTract(withSpecs)).hash === fingerprints['tract.specConsonants'].hash });
  {
    const d = specOut.getChannelData(0);
    const plain = (await renderTract(tractBase)).getChannelData(0);
    const win = (x: Float32Array, a: number, b: number) => {
      let s = 0;
      const i0 = Math.round(a * SAMPLE_RATE), i1 = Math.round(b * SAMPLE_RATE);
      for (let i = i0; i < i1; i++) s += x[i] * x[i];
      return 10 * Math.log10(s / Math.max(1, i1 - i0) + 1e-20);
    };
    // ㅋ = 40 ms closure + 10 ms burst + 70 ms aspiration ending at 0.3 s, so the closure is 0.18-0.22 s.
    const closure = win(d, 0.185, 0.215);
    const vowelThere = win(plain, 0.185, 0.215);
    checks.push({ name: 'tract: the vowel is ducked under an onset closure', ok: closure < vowelThere - 30, detail: `${closure.toFixed(1)} dB vs vowel ${vowelThere.toFixed(1)} dB` });
    const aspiration = win(d, 0.24, 0.29);
    checks.push({ name: 'tract: the onset\'s aspiration sounds before the vowel', ok: aspiration > closure + 20, detail: `${aspiration.toFixed(1)} dB` });
    checks.push({ name: 'tract: the vowel is untouched outside the consonants', ok: Math.abs(win(d, 0.32, 0.42) - win(plain, 0.32, 0.42)) < 0.01 });
    const coda = win(d, 0.47, 0.56);
    checks.push({ name: 'tract: the nasal coda fills its span', ok: Number.isFinite(coda) && coda > closure + 20, detail: `${coda.toFixed(1)} dB` });
  }

  const reseededTract = fingerprint(await renderTract({ ...tractBase, seed: 2025 }));
  checks.push({ name: 'tract: a new seed changes the noise', ok: reseededTract.hash !== fingerprints['tract.sweep'].hash });

  return { userAgent: navigator.userAgent, sampleRate: SAMPLE_RATE, fingerprints, checks };
}

(window as unknown as { __runWebRenderTests: typeof run }).__runWebRenderTests = run;
