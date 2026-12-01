import { renderPlaybackRate } from './playbackRate.js';
import { connectEqChain, sumInto, type EqBandParams, type VolumePoint } from './types.js';

/** The C-V mixer: one vowel clip plus consonant clips, each placed, stretched and volume-shaped. JSON-serializable. */
export interface CvMixParams {
  vowelOffsetMs: number;
  /** Length in percent of the original (100 = unchanged; tape-style, pitch follows). */
  vowelStretchPct: number;
  vowelGain: number;
  vowelVolume: VolumePoint[];
  /** One offset per consonant clip, in the same order as `CvMixSources.consonants`. */
  consonantOffsetsMs: number[];
  consonantStretchPct: number;
  consonantGain: number;
  consonantVolume: VolumePoint[];
  eqBands: EqBandParams[];
}

export interface CvMixSources {
  vowel: AudioBuffer;
  consonants: AudioBuffer[];
}

/** Rendered at the vowel's sample rate, 0.5 s longer than the last clip end. */
export async function renderCvMix(params: CvMixParams, sources: CvMixSources): Promise<AudioBuffer> {
  const v = sources.vowel;
  const vStretchFactor = Math.max(0.1, params.vowelStretchPct / 100);
  const cStretchFactor = Math.max(0.1, params.consonantStretchPct / 100);
  const vOffsetSec = params.vowelOffsetMs / 1000;

  let totalDur = vOffsetSec + v.duration * vStretchFactor;
  sources.consonants.forEach((buf, i) => {
    totalDur = Math.max(totalDur, (params.consonantOffsetsMs[i] ?? 0) / 1000 + buf.duration * cStretchFactor);
  });
  totalDur += 0.5;

  const offline = new OfflineAudioContext(1, Math.ceil(totalDur * v.sampleRate), v.sampleRate);
  const eqInput = offline.createGain();
  connectEqChain(offline, eqInput, params.eqBands).connect(offline.destination);
  const clips: AudioNode[] = [];

  const place = (clip: AudioBuffer, startT: number, gain: number, volume: VolumePoint[]) => {
    const src = offline.createBufferSource();
    src.buffer = clip;
    const g = offline.createGain();
    g.gain.setValueAtTime(volume[0].v * gain, startT);
    volume.forEach(p => g.gain.linearRampToValueAtTime(p.v * gain, startT + p.t * clip.duration));
    src.connect(g);
    clips.push(g);
    src.start(startT);
  };

  const processedV = await renderPlaybackRate(v, 1 / vStretchFactor);
  // The vowel's first automation point is set at t=0 (not at its offset), matching the original mixer.
  {
    const src = offline.createBufferSource();
    src.buffer = processedV;
    const g = offline.createGain();
    g.gain.setValueAtTime(params.vowelVolume[0].v * params.vowelGain, 0);
    params.vowelVolume.forEach(p => g.gain.linearRampToValueAtTime(p.v * params.vowelGain, vOffsetSec + p.t * processedV.duration));
    src.connect(g);
    clips.push(g);
    src.start(vOffsetSec);
  }

  for (let i = 0; i < sources.consonants.length; i++) {
    const processedC = await renderPlaybackRate(sources.consonants[i], 1 / cStretchFactor);
    place(processedC, Math.max(0, (params.consonantOffsetsMs[i] ?? 0) / 1000), params.consonantGain, params.consonantVolume);
  }

  sumInto(offline, clips, eqInput);
  return await offline.startRendering();
}
