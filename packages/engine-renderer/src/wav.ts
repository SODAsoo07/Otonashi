import { createPrng } from './oscillator.js';
import type { PcmBuffer } from './types.js';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function writeString(view: DataView, offset: number, value: string): void {
  for (let i = 0; i < value.length; i += 1) {
    view.setUint8(offset + i, value.charCodeAt(i));
  }
}

function clampSample(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  return sample < -1 ? -1 : sample > 1 ? 1 : sample;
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
  if (IS_LITTLE_ENDIAN && channelCount === 1) {
    const ch0 = pcm.channels[0];
    const out16 = new Int16Array(buffer, 44, samples);
    for (let i = 0; i < samples; i += 1) {
      const value = clampSample(ch0[i]);
      if (value > 1e-6 || value < -1e-6) {
        const tpdf = prng.nextFloat() - prng.nextFloat(); // triangular [-1, +1] LSB
        const scaled = (value < 0 ? value * 32768 : value * 32767) + tpdf;
        const r = Math.round(scaled);
        out16[i] = r < -32768 ? -32768 : r > 32767 ? 32767 : r;
      }
    }
    return new Uint8Array(buffer);
  }

  let offset = 44;
  for (let i = 0; i < samples; i += 1) {
    for (let ch = 0; ch < channelCount; ch += 1) {
      const value = clampSample(pcm.channels[ch][i]);
      let intValue = 0;
      if (value > 1e-6 || value < -1e-6) {
        const tpdf = prng.nextFloat() - prng.nextFloat(); // triangular [-1, +1] LSB
        const scaled = (value < 0 ? value * 32768 : value * 32767) + tpdf;
        const r = Math.round(scaled);
        intValue = r < -32768 ? -32768 : r > 32767 ? 32767 : r;
      }
      view.setInt16(offset, intValue, true);
      offset += 2;
    }
  }

  return new Uint8Array(buffer);
}
