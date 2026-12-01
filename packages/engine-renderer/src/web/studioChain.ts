import { matchLevel } from '../level.js';
import { createPrng } from '../oscillator.js';
import { connectEqChain, type EqBandParams, type FormantBankParams, type SingersFormantParams, type VolumePoint } from './types.js';

/** The studio tab's real-time chain, rendered offline. JSON-serializable. */
export interface StudioChainParams {
  /** Skips EQ, formant, compressor and effects; only volume automation and master gain remain. */
  bypassEffects: boolean;
  /** "Effects" section: EQ, pitch (playback rate), compressor, delay, reverb. */
  effectsEnabled: boolean;
  /** "Formant" section: gender shift, F1-F4 bank, singer's formant. */
  formantEnabled: boolean;
  pitchCents: number;
  genderShift: number;
  masterGain: number;
  eqBands: EqBandParams[];
  formant: FormantBankParams;
  singersFormant: SingersFormantParams;
  compressor: { threshold: number; ratio: number; attack: number; release: number };
  delay: { enabled: boolean; time: number; feedback: number };
  reverb: { enabled: boolean; mix: number; seed: number };
  volume: VolumePoint[];
  /**
   * Match the output RMS to the source (over the source's length, ±12 dB) and peak-limit to
   * -1 dBFS, so processing changes tone rather than loudness. Not applied with `bypassEffects`.
   */
  levelCompensation: boolean;
  /** Peak-normalize the result to -0.5 dBFS (after level compensation). */
  normalize: boolean;
}

export interface StudioChainResult {
  buffer: AudioBuffer;
  /** Gain level compensation applied, in dB (0 when off or bypassed). */
  levelCompensationDb: number;
}

const impulseCache = new Map<string, { left: Float32Array; right: Float32Array }>();

/** Stereo noise impulse with a squared decay, 2 s long. Same rate + seed = same impulse. */
export function createReverbImpulse(sampleRate: number, seed: number): { left: Float32Array; right: Float32Array } {
  const key = `${sampleRate}:${seed}`;
  const cached = impulseCache.get(key);
  if (cached) return cached;
  const length = Math.floor(sampleRate * 2.0);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const prng = createPrng(seed);
  for (let j = 0; j < length; j++) {
    const decay = Math.pow(1 - j / length, 2.0);
    left[j] = prng.nextFloat() * decay;
    right[j] = prng.nextFloat() * decay;
  }
  const impulse = { left, right };
  if (impulseCache.size > 8) impulseCache.clear();
  impulseCache.set(key, impulse);
  return impulse;
}

/** Gender-shift peak + F1-F4 peaking bank. Returns the last node. */
function connectFormantBank(ctx: BaseAudioContext, input: AudioNode, genderShift: number, formant: FormantBankParams): AudioNode {
  const fShift = ctx.createBiquadFilter();
  fShift.type = 'peaking';
  fShift.frequency.value = 1000 * genderShift;
  fShift.gain.value = 6;
  input.connect(fShift);
  let last: AudioNode = fShift;
  [formant.f1, formant.f2, formant.f3, formant.f4].forEach((freq, idx) => {
    const f = ctx.createBiquadFilter();
    f.type = 'peaking';
    f.frequency.value = freq;
    f.Q.value = formant.resonance;
    f.gain.value = 12 - idx * 2;
    last.connect(f);
    last = f;
  });
  return last;
}

function connectSingersFormant(ctx: BaseAudioContext, input: AudioNode, sf: SingersFormantParams): AudioNode {
  if (!sf.enabled) return input;
  const f = ctx.createBiquadFilter();
  f.type = 'peaking';
  f.frequency.value = sf.freq;
  f.gain.value = sf.gain;
  f.Q.value = sf.q;
  input.connect(f);
  return f;
}

export async function renderStudioChain(buf: AudioBuffer, p: StudioChainParams): Promise<StudioChainResult> {
  const effectsOn = !p.bypassEffects && p.effectsEnabled;
  const renderDur = buf.duration + (effectsOn && p.delay.enabled ? 2 : 0) + (effectsOn && p.reverb.enabled ? 3 : 0);
  const offline = new OfflineAudioContext(buf.numberOfChannels, Math.ceil(renderDur * buf.sampleRate), buf.sampleRate);

  const finalOutput = offline.createGain();
  finalOutput.gain.value = p.masterGain;

  const inputNode = offline.createGain();

  if (!p.bypassEffects) {
    let processed: AudioNode = p.effectsEnabled ? connectEqChain(offline, inputNode, p.eqBands) : inputNode;

    if (p.formantEnabled) processed = connectFormantBank(offline, processed, p.genderShift, p.formant);

    if (p.effectsEnabled) {
      const compressor = offline.createDynamicsCompressor();
      compressor.threshold.value = p.compressor.threshold;
      compressor.ratio.value = p.compressor.ratio;
      compressor.attack.value = p.compressor.attack;
      compressor.release.value = p.compressor.release;
      processed.connect(compressor);
      processed = compressor;
    }

    if (p.formantEnabled) processed = connectSingersFormant(offline, processed, p.singersFormant);

    if (p.effectsEnabled) {
      const dryGain = offline.createGain();
      const effectMerge = offline.createGain();
      processed.connect(dryGain);
      dryGain.connect(finalOutput);

      if (p.delay.enabled && p.delay.time > 0) {
        const delay = offline.createDelay();
        delay.delayTime.value = p.delay.time;
        const fb = offline.createGain();
        fb.gain.value = p.delay.feedback;
        const delayOut = offline.createGain();
        delayOut.gain.value = 0.5;
        processed.connect(delay);
        delay.connect(fb);
        fb.connect(delay);
        delay.connect(delayOut);
        delayOut.connect(effectMerge);
      }

      if (p.reverb.enabled && p.reverb.mix > 0) {
        const { left, right } = createReverbImpulse(offline.sampleRate, p.reverb.seed);
        const impulse = offline.createBuffer(2, left.length, offline.sampleRate);
        impulse.getChannelData(0).set(left);
        impulse.getChannelData(1).set(right);
        const reverbConv = offline.createConvolver();
        reverbConv.buffer = impulse;
        const revGain = offline.createGain();
        revGain.gain.value = p.reverb.mix;
        processed.connect(reverbConv);
        reverbConv.connect(revGain);
        revGain.connect(effectMerge);
      }

      effectMerge.connect(finalOutput);
    } else {
      processed.connect(finalOutput);
    }
  } else {
    inputNode.connect(finalOutput);
  }

  const src = offline.createBufferSource();
  src.buffer = buf;
  if (effectsOn && p.pitchCents !== 0) src.playbackRate.value = Math.pow(2, p.pitchCents / 1200);

  const autoGain = offline.createGain();
  if (p.volume.length > 0) {
    autoGain.gain.setValueAtTime(p.volume[0].v, 0);
    p.volume.forEach(pt => autoGain.gain.linearRampToValueAtTime(pt.v, pt.t * buf.duration));
  }

  src.connect(autoGain);
  autoGain.connect(inputNode);
  src.start(0);
  finalOutput.connect(offline.destination);
  const rendered = await offline.startRendering();

  let levelCompensationDb = 0;
  if (p.levelCompensation && !p.bypassEffects) {
    const channels = (b: AudioBuffer) => Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i));
    levelCompensationDb = matchLevel(channels(buf), channels(rendered), buf.length).totalDb;
  }

  if (p.normalize) {
    let peak = 0;
    for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
      const data = rendered.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        const abs = Math.abs(data[i]);
        if (abs > peak) peak = abs;
      }
    }
    if (peak > 0) {
      const normGain = 0.944 / peak; // -0.5 dBFS
      for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
        const data = rendered.getChannelData(ch);
        for (let i = 0; i < data.length; i++) data[i] *= normGain;
      }
    }
  }
  return { buffer: rendered, levelCompensationDb };
}

/** The studio's destructive "Apply Formant" filter: gender shift + F1-F4 bank + singer's formant. */
export interface StudioFormantFilterParams {
  genderShift: number;
  formant: FormantBankParams;
  singersFormant: SingersFormantParams;
}

export async function renderStudioFormantFilter(buf: AudioBuffer, p: StudioFormantFilterParams): Promise<AudioBuffer> {
  const offline = new OfflineAudioContext(buf.numberOfChannels, buf.length, buf.sampleRate);
  const src = offline.createBufferSource();
  src.buffer = buf;
  const last = connectSingersFormant(offline, connectFormantBank(offline, src, p.genderShift, p.formant), p.singersFormant);
  last.connect(offline.destination);
  src.start(0);
  return await offline.startRendering();
}
