import { createPrng } from '../oscillator.js';

/**
 * Web Audio renderers live under `src/web/`: they need `OfflineAudioContext`, so they run in the
 * browser/Electron only and are excluded from the Node engine build (tsconfig.engine.json).
 */

export interface ClassicFilterParams {
  on: boolean;
  freq: number;
  q: number;
}

export interface ClassicEqBand {
  on: boolean;
  type: BiquadFilterType;
  freq: number;
  q: number;
  gain: number;
}

/** The consonant generator tab's "classic" model: one burst + one filtered noise/tone body. JSON-serializable. */
export interface ClassicConsonantParams {
  durationMs: number;
  attackMs: number;
  decayMs: number;
  /** 0..1, fraction of `gain` held after decay. */
  sustain: number;
  releaseMs: number;
  gain: number;
  noiseType: 'white' | 'pink';
  baseSource: 'synth' | 'file';
  /** 0 = noise only, 1 = tone only (synth source). */
  sourceMix: number;
  voiceFreq: number;
  voiceWave: OscillatorType;
  hpFilter: ClassicFilterParams;
  lpFilter: ClassicFilterParams;
  bpFilter: ClassicFilterParams;
  eqBands: ClassicEqBand[];
  transient: {
    on: boolean;
    gain: number;
    freq: number;
    decayMs: number;
  };
  /** Noise seed. Same params + seed = same samples. */
  seed: number;
}

export interface ClassicConsonantRenderOptions {
  sampleRate: number;
  /** Used when `baseSource === 'file'`. Audio data is passed separately so params stay serializable. */
  sourceBuffer?: AudioBuffer | null;
}

export async function renderClassicConsonant(params: ClassicConsonantParams, options: ClassicConsonantRenderOptions): Promise<AudioBuffer> {
  const totalDurationSec = params.durationMs / 1000;
  const sr = options.sampleRate;
  const offline = new OfflineAudioContext(1, Math.ceil(totalDurationSec * sr), sr);
  const finalMix = offline.createGain();
  const prng = createPrng(params.seed);
  const noise = () => prng.nextFloat();

  // 1. Transient (burst)
  if (params.transient.on) {
    const tDur = params.transient.decayMs / 1000;
    const tBufSize = Math.ceil(tDur * sr);
    const tBuf = offline.createBuffer(1, tBufSize, sr);
    const tData = tBuf.getChannelData(0);
    for (let i = 0; i < tBufSize; i++) tData[i] = noise();

    const tSrc = offline.createBufferSource();
    tSrc.buffer = tBuf;

    const tFilter = offline.createBiquadFilter();
    tFilter.type = 'bandpass';
    tFilter.frequency.value = params.transient.freq;
    tFilter.Q.value = 1.0;

    const tAmp = offline.createGain();
    tAmp.gain.setValueAtTime(params.transient.gain, 0);
    tAmp.gain.exponentialRampToValueAtTime(0.01, tDur);

    tSrc.connect(tFilter);
    tFilter.connect(tAmp);
    tAmp.connect(finalMix);
    tSrc.start(0);
  }

  // 2. Body (noise + tone, or a file)
  const sourceMixNode = offline.createGain();

  if (params.baseSource === 'file') {
    if (options.sourceBuffer) {
      const src = offline.createBufferSource();
      src.buffer = options.sourceBuffer;
      src.connect(sourceMixNode);
      src.start(0);
    }
  } else {
    if (params.sourceMix < 1.0) {
      const bufferSize = sr * totalDurationSec;
      const buffer = offline.createBuffer(1, bufferSize, sr);
      const data = buffer.getChannelData(0);
      if (params.noiseType === 'white') {
        for (let i = 0; i < bufferSize; i++) data[i] = noise();
      } else {
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < bufferSize; i++) {
          const white = noise();
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          data[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
          data[i] *= 0.11;
          b6 = white * 0.115926;
        }
      }
      const noiseSrc = offline.createBufferSource();
      noiseSrc.buffer = buffer;
      const noiseGain = offline.createGain();
      noiseGain.gain.value = 1.0 - params.sourceMix;
      noiseSrc.connect(noiseGain);
      noiseGain.connect(sourceMixNode);
      noiseSrc.start(0);
    }
    if (params.sourceMix > 0.0) {
      const osc = offline.createOscillator();
      osc.type = params.voiceWave;
      osc.frequency.value = params.voiceFreq;
      const oscGain = offline.createGain();
      oscGain.gain.value = params.sourceMix;
      osc.connect(oscGain);
      oscGain.connect(sourceMixNode);
      osc.start(0);
    }
  }

  // Filter chain: HP -> LP -> BP
  let currentNode: AudioNode = sourceMixNode;
  const chain: Array<[BiquadFilterType, ClassicFilterParams]> = [
    ['highpass', params.hpFilter],
    ['lowpass', params.lpFilter],
    ['bandpass', params.bpFilter],
  ];
  for (const [type, filter] of chain) {
    if (!filter.on) continue;
    const f = offline.createBiquadFilter();
    f.type = type;
    f.frequency.value = filter.freq;
    f.Q.value = filter.q;
    currentNode.connect(f);
    currentNode = f;
  }

  // ADSR
  const amp = offline.createGain();
  const t0 = 0, tAtt = params.attackMs / 1000, tDec = params.decayMs / 1000, tRel = params.releaseMs / 1000;
  const decayEndTime = t0 + tAtt + tDec;
  const releaseStartTime = Math.max(decayEndTime, totalDurationSec - tRel);

  amp.gain.setValueAtTime(0, t0);
  amp.gain.linearRampToValueAtTime(params.gain, t0 + tAtt);
  amp.gain.linearRampToValueAtTime(params.gain * params.sustain, decayEndTime);
  amp.gain.setValueAtTime(params.gain * params.sustain, releaseStartTime);
  amp.gain.linearRampToValueAtTime(0, totalDurationSec);

  currentNode.connect(amp);
  amp.connect(finalMix);

  // Master EQ
  let eqNode: AudioNode = finalMix;
  for (const b of params.eqBands) {
    if (!b.on) continue;
    const f = offline.createBiquadFilter();
    f.type = b.type;
    f.frequency.value = b.freq;
    f.Q.value = b.q;
    f.gain.value = b.gain;
    eqNode.connect(f);
    eqNode = f;
  }

  eqNode.connect(offline.destination);
  return await offline.startRendering();
}
