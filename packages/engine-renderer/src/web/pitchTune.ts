import { pitchShiftLengthPreservingPcm } from '../pitchShift.js';
import { renderPlaybackRate } from './playbackRate.js';

export type PitchTuneMode = 'high_quality' | 'length_preserve';

/** Retune a whole file from its detected F0 to a target pitch. JSON-serializable. */
export interface PitchTuneParams {
  /** Detected fundamental of the source, Hz. */
  sourceHz: number;
  /** Target pitch, Hz. */
  targetHz: number;
  /**
   * high_quality: resample (playback rate), so the length changes by 1/ratio.
   * length_preserve: overlap-add stretch + resample, same length as the input.
   */
  mode: PitchTuneMode;
}

export async function renderPitchTune(buffer: AudioBuffer, params: PitchTuneParams): Promise<AudioBuffer> {
  if (!(params.sourceHz > 0) || !(params.targetHz > 0)) throw new Error('pitch tune needs a detected and a target pitch');
  const ratio = params.targetHz / params.sourceHz;

  if (params.mode === 'length_preserve') {
    const out = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, length: buffer.length, sampleRate: buffer.sampleRate });
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      out.copyToChannel(pitchShiftLengthPreservingPcm(buffer.getChannelData(c), buffer.sampleRate, ratio), c);
    }
    return out;
  }

  return await renderPlaybackRate(buffer, ratio);
}
