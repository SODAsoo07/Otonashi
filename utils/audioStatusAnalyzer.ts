import { powerSpectrum } from '../packages/engine-renderer/src/fft';
import { measurePeak, measureRmsDb } from '../packages/engine-renderer/src/level';
import { detectYinPitch } from '../packages/engine-renderer/src/pitch';

export type AudioStatusStatKey = 'power' | 'brightness' | 'harmonics' | 'dynamics' | 'grit';

export type AudioStatusArchetypeKey =
  | 'silent'
  | 'powerhouse'
  | 'harmonicRich'
  | 'brightSpark'
  | 'expressive'
  | 'grittyTexture'
  | 'pureTone'
  | 'balanced';

export interface AudioStatusTheme {
  stroke: string;
  strokeDark: string;
  fill: string;
  softBg: string;
  text: string;
  glow: string;
  barStart: string;
  barEnd: string;
}

export const ARCHETYPE_THEMES: Record<AudioStatusArchetypeKey, AudioStatusTheme> = {
  silent: {
    stroke: '#64748b',
    strokeDark: '#475569',
    fill: 'rgba(100, 116, 139, 0.16)',
    softBg: '#f1f5f9',
    text: '#475569',
    glow: 'rgba(100, 116, 139, 0.12)',
    barStart: '#94a3b8',
    barEnd: '#64748b',
  },
  powerhouse: {
    stroke: '#e11d48',
    strokeDark: '#be123c',
    fill: 'rgba(225, 29, 72, 0.22)',
    softBg: '#fff1f2',
    text: '#be123c',
    glow: 'rgba(225, 29, 72, 0.14)',
    barStart: '#fb7185',
    barEnd: '#e11d48',
  },
  harmonicRich: {
    stroke: '#7c3aed',
    strokeDark: '#6d28d9',
    fill: 'rgba(124, 58, 237, 0.22)',
    softBg: '#f5f3ff',
    text: '#6d28d9',
    glow: 'rgba(124, 58, 237, 0.14)',
    barStart: '#a78bfa',
    barEnd: '#7c3aed',
  },
  brightSpark: {
    stroke: '#d97706',
    strokeDark: '#b45309',
    fill: 'rgba(245, 158, 11, 0.24)',
    softBg: '#fffbeb',
    text: '#b45309',
    glow: 'rgba(245, 158, 11, 0.16)',
    barStart: '#fbbf24',
    barEnd: '#f59e0b',
  },
  expressive: {
    stroke: '#0d9488',
    strokeDark: '#0f766e',
    fill: 'rgba(20, 184, 166, 0.22)',
    softBg: '#f0fdfa',
    text: '#0f766e',
    glow: 'rgba(20, 184, 166, 0.14)',
    barStart: '#2dd4bf',
    barEnd: '#0d9488',
  },
  grittyTexture: {
    stroke: '#ea580c',
    strokeDark: '#c2410c',
    fill: 'rgba(249, 115, 22, 0.22)',
    softBg: '#fff7ed',
    text: '#c2410c',
    glow: 'rgba(249, 115, 22, 0.14)',
    barStart: '#fb923c',
    barEnd: '#ea580c',
  },
  pureTone: {
    stroke: '#0284c7',
    strokeDark: '#0369a1',
    fill: 'rgba(14, 165, 233, 0.22)',
    softBg: '#f0f9ff',
    text: '#0369a1',
    glow: 'rgba(14, 165, 233, 0.14)',
    barStart: '#38bdf8',
    barEnd: '#0284c7',
  },
  balanced: {
    stroke: '#6366f1',
    strokeDark: '#4f46e5',
    fill: 'rgba(99, 102, 241, 0.24)',
    softBg: '#eef2ff',
    text: '#4338ca',
    glow: 'rgba(99, 102, 241, 0.14)',
    barStart: '#818cf8',
    barEnd: '#8b5cf6',
  },
};

export interface AudioStatusResult {
  scores: Record<AudioStatusStatKey, number>;
  raw: {
    duration: number;
    sampleRate: number;
    channels: number;
    rmsDb: number;
    peakDb: number;
    crestDb: number;
    rmsStdDb: number;
    centroidHz: number;
    pitchHz: number | null;
    noteName: string | null;
    harmonicRatio: number;
    spectralFlatness: number;
    zeroCrossingRate: number;
  };
  archetype: AudioStatusArchetypeKey;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function clamp(v: number, min = 0, max = 100): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function mapRange(value: number, inMin: number, inMax: number): number {
  if (!Number.isFinite(value) || inMax === inMin) return 0;
  return clamp(((value - inMin) / (inMax - inMin)) * 100);
}

function freqToNoteName(hz: number): string {
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  const note = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${note}${octave}`;
}

/**
 * Downmixes an AudioBuffer into separate mono analysis chunks so very long clips
 * stay responsive without introducing artificial splice clicks between chunks.
 */
function extractAnalysisChunks(buffer: AudioBuffer, maxSamples = 44100 * 10): Float32Array[] {
  const length = buffer.length;
  const chCount = buffer.numberOfChannels;
  if (length === 0 || chCount === 0) return [];

  const invCh = 1 / chCount;
  if (length <= maxSamples) {
    const mono = new Float32Array(length);
    for (let c = 0; c < chCount; c++) {
      const ch = buffer.getChannelData(c);
      for (let i = 0; i < length; i++) mono[i] += ch[i] * invCh;
    }
    return [mono];
  }

  const chunkCount = 10;
  const chunkLen = Math.floor(maxSamples / chunkCount);
  const maxStart = Math.max(0, length - chunkLen);
  const chunks: Float32Array[] = [];
  for (let k = 0; k < chunkCount; k++) {
    const srcStart = Math.round((k / Math.max(1, chunkCount - 1)) * maxStart);
    const chunk = new Float32Array(chunkLen);
    for (let c = 0; c < chCount; c++) {
      const ch = buffer.getChannelData(c);
      for (let i = 0; i < chunkLen; i++) {
        chunk[i] += ch[srcStart + i] * invCh;
      }
    }
    chunks.push(chunk);
  }
  return chunks;
}

function chooseFftSize(length: number): number {
  if (length >= 4096) return 4096;
  if (length >= 2048) return 2048;
  return 1024;
}

function computePitchSample(chunks: Float32Array[], sampleRate: number): Float32Array {
  // Find the loudest window up to 1.5s within any chunk so leading silence doesn't fool pitch detection
  // and chunk boundaries are never crossed.
  const targetLen = Math.round(sampleRate * 1.5);
  let bestSlice = chunks[0];
  let bestEnergy = -1;

  for (const chunk of chunks) {
    const winLen = Math.min(chunk.length, targetLen);
    if (winLen < 2) continue;
    const hop = Math.max(1, Math.round(sampleRate * 0.25));
    for (let start = 0; start + winLen <= chunk.length; start += hop) {
      let e = 0;
      const step = 4;
      let count = 0;
      for (let i = start; i < start + winLen; i += step) {
        const s = chunk[i];
        e += s * s;
        count++;
      }
      const meanE = count > 0 ? e / count : 0;
      if (meanE > bestEnergy) {
        bestEnergy = meanE;
        bestSlice = chunk.subarray(start, start + winLen);
      }
    }
    // Also check tail if chunk is slightly longer than winLen and hop skipped the very end
    if (chunk.length > winLen) {
      const tailStart = chunk.length - winLen;
      let e = 0;
      const step = 4;
      let count = 0;
      for (let i = tailStart; i < chunk.length; i += step) {
        const s = chunk[i];
        e += s * s;
        count++;
      }
      const meanE = count > 0 ? e / count : 0;
      if (meanE > bestEnergy) {
        bestEnergy = meanE;
        bestSlice = chunk.subarray(tailStart, chunk.length);
      }
    }
  }
  return bestSlice;
}

function computeAveragedPowerSpectrum(chunks: Float32Array[], fftSize: number): Float64Array {
  const out = new Float64Array((fftSize >> 1) + 1);
  let totalWeight = 0;
  for (const chunk of chunks) {
    if (chunk.length === 0) continue;
    const s = powerSpectrum(chunk, fftSize);
    const weight = chunk.length;
    for (let k = 0; k < out.length; k++) out[k] += s[k] * weight;
    totalWeight += weight;
  }
  if (totalWeight > 0) {
    const inv = 1 / totalWeight;
    for (let k = 0; k < out.length; k++) out[k] *= inv;
  }
  return out;
}

function computeFrameRmsStdDb(chunks: Float32Array[], sampleRate: number): number {
  const frameSize = Math.max(256, Math.round(sampleRate * 0.05)); // 50ms frames
  const dbs: number[] = [];

  for (const chunk of chunks) {
    if (chunk.length < frameSize) continue;
    for (let start = 0; start + frameSize <= chunk.length; start += frameSize) {
      let sumSq = 0;
      for (let i = start; i < start + frameSize; i++) {
        sumSq += chunk[i] * chunk[i];
      }
      const rms = Math.sqrt(sumSq / frameSize);
      if (rms > 1e-5) {
        dbs.push(20 * Math.log10(rms));
      }
    }
  }
  if (dbs.length < 2) return 0;

  let mean = 0;
  for (const d of dbs) mean += d;
  mean /= dbs.length;

  let variance = 0;
  for (const d of dbs) {
    const diff = d - mean;
    variance += diff * diff;
  }
  return Math.sqrt(variance / dbs.length);
}

/**
 * Sample-rate normalized zero-crossing rate in crossings per second (Hz).
 * Avoids bias between e.g. 22.05 kHz and 48 kHz recordings of the same sound.
 */
function computeZcrHz(chunks: Float32Array[], sampleRate: number): number {
  let crossings = 0;
  let pairs = 0;
  for (const chunk of chunks) {
    if (chunk.length < 2) continue;
    let prev = chunk[0];
    for (let i = 1; i < chunk.length; i++) {
      const cur = chunk[i];
      if ((prev >= 0 && cur < 0) || (prev < 0 && cur >= 0)) crossings++;
      prev = cur;
    }
    pairs += chunk.length - 1;
  }
  if (pairs === 0) return 0;
  return (crossings / pairs) * sampleRate;
}

function measureChunksRmsDb(chunks: Float32Array[]): number {
  let sumSq = 0;
  let totalSamples = 0;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++) sumSq += c[i] * c[i];
    totalSamples += c.length;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, totalSamples));
  if (!Number.isFinite(rms) || rms <= 1e-12) return -120;
  return 20 * Math.log10(rms);
}

function measureChunksPeak(chunks: Float32Array[]): number {
  let peak = 0;
  for (const c of chunks) {
    const p = measurePeak([c]);
    if (p > peak) peak = p;
  }
  return peak;
}

function pickArchetype(scores: Record<AudioStatusStatKey, number>, isSilent: boolean): AudioStatusArchetypeKey {
  if (isSilent) return 'silent';
  if (scores.grit < 25 && scores.harmonics < 40 && scores.dynamics < 45) {
    return 'pureTone';
  }
  const entries: Array<[AudioStatusStatKey, number]> = [
    ['power', scores.power],
    ['brightness', scores.brightness],
    ['harmonics', scores.harmonics],
    ['dynamics', scores.dynamics],
    ['grit', scores.grit],
  ];
  entries.sort((a, b) => b[1] - a[1]);
  const [topKey, topVal] = entries[0];
  const spread = topVal - entries[entries.length - 1][1];
  if (spread <= 20) return 'balanced';
  if (topKey === 'harmonics') return 'harmonicRich';
  if (topKey === 'power') return 'powerhouse';
  if (topKey === 'brightness') return 'brightSpark';
  if (topKey === 'dynamics') return 'expressive';
  return 'grittyTexture';
}

export function analyzeAudioStatus(buffer: AudioBuffer): AudioStatusResult {
  const channels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const duration = buffer.duration;

  if (buffer.length === 0 || channels === 0) {
    return {
      scores: { power: 0, brightness: 0, harmonics: 0, dynamics: 0, grit: 0 },
      raw: {
        duration,
        sampleRate,
        channels,
        rmsDb: -120,
        peakDb: -120,
        crestDb: 0,
        rmsStdDb: 0,
        centroidHz: 0,
        pitchHz: null,
        noteName: null,
        harmonicRatio: 0,
        spectralFlatness: 0,
        zeroCrossingRate: 0,
      },
      archetype: 'silent',
    };
  }

  const chunks = extractAnalysisChunks(buffer);
  const rmsDb = chunks.length === 1 ? measureRmsDb([chunks[0]]) : measureChunksRmsDb(chunks);
  const peak = measureChunksPeak(chunks);
  const peakDb = peak > 1e-12 ? 20 * Math.log10(peak) : -120;
  const crestDb = Math.max(0, peakDb - rmsDb);
  const rmsStdDb = computeFrameRmsStdDb(chunks, sampleRate);
  const zcrHz = computeZcrHz(chunks, sampleRate);

  if (rmsDb <= -72 || peak <= 1e-4) {
    return {
      scores: { power: 0, brightness: 0, harmonics: 0, dynamics: 0, grit: 0 },
      raw: {
        duration,
        sampleRate,
        channels,
        rmsDb,
        peakDb,
        crestDb: 0,
        rmsStdDb: 0,
        centroidHz: 0,
        pitchHz: null,
        noteName: null,
        harmonicRatio: 0,
        spectralFlatness: 0,
        zeroCrossingRate: zcrHz,
      },
      archetype: 'silent',
    };
  }

  const fftSize = chooseFftSize(chunks[0]?.length ?? 1024);
  const spec = computeAveragedPowerSpectrum(chunks, fftSize);
  const binHz = sampleRate / fftSize;
  const nyquist = sampleRate * 0.5;

  // Spectral centroid & flatness (skip DC bin 0)
  let totalPower = 0;
  let weightedFreq = 0;
  let logSum = 0;
  let validBins = 0;
  const minBin = 1;
  const maxBin = spec.length - 1;
  for (let k = minBin; k <= maxBin; k++) {
    const p = spec[k];
    const safeP = Math.max(p, 1e-20);
    totalPower += p;
    weightedFreq += p * (k * binHz);
    logSum += Math.log(safeP);
    validBins++;
  }

  const centroidHz = totalPower > 0 ? weightedFreq / totalPower : 0;
  const arithMean = validBins > 0 ? totalPower / validBins : 0;
  const geoMean = validBins > 0 ? Math.exp(logSum / validBins) : 0;
  const spectralFlatness = arithMean > 1e-20 ? clamp(geoMean / arithMean, 0, 1) : 0;

  // Pitch & Harmonics (배음) computed on the same loudest window so changing notes don't smear harmonics
  const pitchSlice = computePitchSample(chunks, sampleRate);
  const pitchHz = detectYinPitch(pitchSlice, sampleRate, { minHz: 55, maxHz: 1100, threshold: 0.2 });

  let harmonicRatio = 0;
  let harmonicsScore = 0;

  if (pitchHz !== null) {
    const hFftSize = chooseFftSize(pitchSlice.length);
    const hSpec = powerSpectrum(pitchSlice, hFftSize);
    const hBinHz = sampleRate / hFftSize;
    const hMaxBin = hSpec.length - 1;

    let hTotalPower = 0;
    for (let k = 1; k <= hMaxBin; k++) hTotalPower += hSpec[k];

    if (hTotalPower > 0) {
      const maxHarmonic = Math.min(14, Math.floor(nyquist / pitchHz));
      let f1Energy = 0;
      let upperHarmonicEnergy = 0;
      let harmonicTotalEnergy = 0;

      for (let h = 1; h <= maxHarmonic; h++) {
        const targetFreq = h * pitchHz;
        const bwHz = Math.max(hBinHz * 1.5, targetFreq * 0.045);
        const lo = Math.max(1, Math.floor((targetFreq - bwHz) / hBinHz));
        const hi = Math.min(hMaxBin, Math.ceil((targetFreq + bwHz) / hBinHz));
        let bandE = 0;
        for (let k = lo; k <= hi; k++) bandE += hSpec[k];
        if (h === 1) f1Energy = bandE;
        else upperHarmonicEnergy += bandE;
        harmonicTotalEnergy += bandE;
      }

      const tonalPurity = clamp(harmonicTotalEnergy / hTotalPower, 0, 1);
      const overtoneBalance = harmonicTotalEnergy > 0
        ? clamp(upperHarmonicEnergy / (f1Energy + upperHarmonicEnergy), 0, 1)
        : 0;
      harmonicRatio = tonalPurity;
      harmonicsScore = clamp(
        tonalPurity * 45 + Math.pow(overtoneBalance, 0.7) * 55 * Math.min(1, tonalPurity * 1.4),
      );
    }
  } else {
    // Unpitched/noisy fallback: tonal energy ratio derived from inverse flatness.
    const tonality = 1 - Math.pow(spectralFlatness, 0.35);
    harmonicRatio = clamp(tonality * 0.5, 0, 1);
    harmonicsScore = clamp(tonality * 35);
  }

  // Normalized 0..100 stat scores
  const powerScore = clamp(
    mapRange(rmsDb, -42, -8) * 0.72 + mapRange(peakDb, -30, -0.5) * 0.28,
  );
  const brightnessScore = mapRange(
    Math.log10(Math.max(100, centroidHz)),
    Math.log10(200),
    Math.log10(5200),
  );
  const dynamicsScore = clamp(
    mapRange(crestDb, 3, 22) * 0.55 + mapRange(rmsStdDb, 0.5, 11) * 0.45,
  );
  // ZCR in Hz: ~440 Hz (0.01 @ 44.1kHz) to ~10,500 Hz (0.24 @ 44.1kHz)
  const gritScore = clamp(
    mapRange(Math.pow(spectralFlatness, 0.28), 0.12, 0.78) * 0.65 +
    mapRange(zcrHz, 440, 10500) * 0.35,
  );

  const scores: Record<AudioStatusStatKey, number> = {
    power: Math.round(powerScore),
    brightness: Math.round(brightnessScore),
    harmonics: Math.round(harmonicsScore),
    dynamics: Math.round(dynamicsScore),
    grit: Math.round(gritScore),
  };

  return {
    scores,
    raw: {
      duration,
      sampleRate,
      channels,
      rmsDb,
      peakDb,
      crestDb,
      rmsStdDb,
      centroidHz,
      pitchHz,
      noteName: pitchHz !== null ? freqToNoteName(pitchHz) : null,
      harmonicRatio,
      spectralFlatness,
      zeroCrossingRate: zcrHz,
    },
    archetype: pickArchetype(scores, false),
  };
}
