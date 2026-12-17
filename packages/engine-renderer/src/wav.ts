import { createPrng } from './oscillator.js';
import type { PcmBuffer } from './types.js';

function writeString(view: DataView, offset: number, value: string): void {
  for (let i = 0; i < value.length; i += 1) {
    view.setUint8(offset + i, value.charCodeAt(i));
  }
}

function clampSample(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  return Math.max(-1, Math.min(1, sample));
}

export function encodeWav16(pcm: PcmBuffer): Uint8Array {
  const channelCount = pcm.channels.length;
  const sampleRate = pcm.sampleRate;
  const samples = pcm.channels[0].length;
  const bytesPerSample = 2;
  const blockAlign = channelCount * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataBytes = samples * blockAlign;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  // Deterministic ±1 LSB TPDF dithering on non-silent samples eliminates correlated quantization
  // distortion on fade-outs and quiet aspiration tails while keeping digital silence bit-exact 0
  // and preserving byte-for-byte deterministic voicebank exports.
  const prng = createPrng(0x5eed1601);
  let offset = 44;
  for (let i = 0; i < samples; i += 1) {
    for (let ch = 0; ch < channelCount; ch += 1) {
      const value = clampSample(pcm.channels[ch][i]);
      let intValue = 0;
      if (Math.abs(value) > 1e-6) {
        const tpdf = prng.nextFloat() - prng.nextFloat(); // triangular [-1, +1] LSB
        const scaled = (value < 0 ? value * 32768 : value * 32767) + tpdf;
        intValue = Math.max(-32768, Math.min(32767, Math.round(scaled)));
      }
      view.setInt16(offset, intValue, true);
      offset += 2;
    }
  }

  return new Uint8Array(buffer);
}
