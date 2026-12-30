import {
  DEFAULT_LIMITER_CEILING,
  UTAU_SAMPLE_RATE,
  applyPeakLimit,
  matchLevel,
  measurePeak,
  measureRmsDb,
  commonUtauGain,
  createPrng,
  dbToGain,
  downmixToMono,
  encodeWav16,
  peakOf,
  pitchShiftLengthPreservingPcm,
  prepareUtauPcm,
  randomSeed,
  resamplePcm,
  setLeadingSilence,
  detectFundamentalPitch,
  detectPitchCurve,
  buildFrqCurve,
  encodeFrq,
} from '../packages/engine-renderer/src/index.js';
import { interpolateKeyframes, sampleKeyframeTrack } from '../packages/engine-renderer/src/index.js';

let failures = 0;
function check(condition: unknown, message: string): void {
  if (condition) {
    console.log(`  ok  ${message}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${message}`);
  }
}

function sine(freq: number, sampleRate: number, seconds: number, amp = 0.5): Float32Array {
  const out = new Float32Array(Math.round(sampleRate * seconds));
  for (let i = 0; i < out.length; i += 1) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return out;
}

/** Amplitude of `freq` in `samples` (single-bin DFT over the middle half, away from edge effects). */
function toneAmplitude(samples: Float32Array, sampleRate: number, freq: number): number {
  const start = Math.floor(samples.length / 4);
  const end = Math.floor((samples.length * 3) / 4);
  let re = 0;
  let im = 0;
  for (let i = start; i < end; i += 1) {
    const phase = (2 * Math.PI * freq * i) / sampleRate;
    re += samples[i] * Math.cos(phase);
    im -= samples[i] * Math.sin(phase);
  }
  return (2 * Math.hypot(re, im)) / (end - start);
}

console.log('seeded noise');
{
  const a = createPrng(42);
  const b = createPrng(42);
  const c = createPrng(43);
  const seqA = Array.from({ length: 64 }, () => a.nextFloat());
  const seqB = Array.from({ length: 64 }, () => b.nextFloat());
  const seqC = Array.from({ length: 64 }, () => c.nextFloat());
  check(seqA.every((v, i) => v === seqB[i]), 'same seed gives the same sequence');
  check(seqA.some((v, i) => v !== seqC[i]), 'different seed gives a different sequence');
  const seeds = new Set(Array.from({ length: 100 }, () => randomSeed()));
  check([...seeds].every(s => Number.isInteger(s) && s > 0 && s <= 0xffffffff), 'randomSeed returns non-zero 32-bit integers');
  check(seeds.size > 95, 'randomSeed varies');
}

console.log('resample');
{
  const input = sine(1000, 48000, 0.5);
  const out = resamplePcm(input, 48000, 44100);
  check(out.length === Math.round(input.length * 44100 / 48000), `48k -> 44.1k length (${out.length})`);
  const amp = toneAmplitude(out, 44100, 1000);
  check(Math.abs(amp - 0.5) < 0.005, `1 kHz tone keeps its amplitude (${amp.toFixed(4)})`);

  // 23 kHz is above the 44.1k Nyquist (22.05 kHz). Without filtering it would fold down to 21.1 kHz.
  const high = resamplePcm(sine(23000, 48000, 0.5), 48000, 44100);
  const alias = toneAmplitude(high, 44100, 44100 - 23000);
  check(alias < 0.005, `content above the new Nyquist does not alias (${alias.toFixed(5)})`);

  const nearEdge = resamplePcm(sine(18000, 48000, 0.5), 48000, 44100);
  const kept = toneAmplitude(nearEdge, 44100, 18000);
  check(Math.abs(kept - 0.5) < 0.01, `18 kHz stays in the passband (${kept.toFixed(4)})`);

  const same = resamplePcm(input, 44100, 44100);
  check(same !== input && same.every((v, i) => v === input[i]), 'same rate returns an equal copy');

  const up = resamplePcm(sine(440, 22050, 0.5), 22050, 44100);
  check(Math.abs(toneAmplitude(up, 44100, 440) - 0.5) < 0.005, '22.05k -> 44.1k keeps a 440 Hz tone');
}

console.log('downmix and normalize');
{
  const left = new Float32Array([1, 0.5, -1]);
  const right = new Float32Array([0, 0.5, 1]);
  const mono = downmixToMono([left, right]);
  check(mono[0] === 0.5 && mono[1] === 0.5 && mono[2] === 0, 'stereo averages to mono');

  const quiet = { sampleRate: UTAU_SAMPLE_RATE, channels: [sine(500, UTAU_SAMPLE_RATE, 0.2, 0.1)] };
  const pcm = prepareUtauPcm(quiet);
  check(pcm.sampleRate === 44100 && pcm.channels.length === 1, 'output is 44.1k mono');
  check(Math.abs(peakOf(pcm.channels[0]) - dbToGain(-1)) < 1e-6, 'single file is peak normalized to -1 dBFS');

  const loud = { sampleRate: 48000, channels: [sine(500, 48000, 0.2, 0.8)] };
  const soft = { sampleRate: 48000, channels: [sine(500, 48000, 0.2, 0.2)] };
  const gain = commonUtauGain([loud, soft]);
  const loudOut = peakOf(prepareUtauPcm(loud, { gain }).channels[0]);
  const softOut = peakOf(prepareUtauPcm(soft, { gain }).channels[0]);
  check(Math.abs(loudOut - dbToGain(-1)) < 1e-3, 'common gain puts the loudest file at -1 dBFS');
  check(Math.abs(loudOut / softOut - 4) < 0.01, `common gain keeps the 4:1 level ratio (${(loudOut / softOut).toFixed(3)})`);

  const silent = prepareUtauPcm({ sampleRate: 44100, channels: [new Float32Array(100)] });
  check(silent.channels[0].every(v => v === 0), 'silence stays silent (no divide by zero)');
}

console.log('leading silence');
{
  const sr = 44100;
  const body = sine(300, sr, 0.1, 0.5);
  const padded = new Float32Array(sr * 0.3 + body.length);
  padded.set(body, sr * 0.3);
  const fixed = setLeadingSilence(padded, sr, 100);
  const firstLoud = fixed.findIndex(v => Math.abs(v) > dbToGain(-50));
  check(Math.abs(firstLoud - sr * 0.1) <= 1, `300 ms lead-in trimmed to 100 ms (onset at ${firstLoud})`);

  const tight = setLeadingSilence(body, sr, 100);
  check(tight.length > body.length, 'missing lead-in is padded');

  const viaPrepare = prepareUtauPcm({ sampleRate: sr, channels: [padded] }, { leadingSilenceMs: 50 });
  const onset = viaPrepare.channels[0].findIndex(v => Math.abs(v) > dbToGain(-50));
  check(Math.abs(onset - sr * 0.05) <= 1, 'prepareUtauPcm applies leadingSilenceMs');
}

console.log('pitch shift (length preserving)');
{
  const sr = 44100;
  const input = sine(220, sr, 1, 0.5);
  const up = pitchShiftLengthPreservingPcm(input, sr, 2);
  check(up.length === input.length, 'output keeps the input length');
  const at440 = toneAmplitude(up, sr, 440);
  const at220 = toneAmplitude(up, sr, 220);
  check(at440 > 0.2 && at440 > at220 * 5, `220 Hz x2 lands on 440 Hz (440: ${at440.toFixed(3)}, 220: ${at220.toFixed(3)})`);
  const down = pitchShiftLengthPreservingPcm(input, sr, 0.5);
  check(toneAmplitude(down, sr, 110) > 0.2, '220 Hz x0.5 lands on 110 Hz');
  // Regression: the original stretched the wrong way and left most of the output silent.
  for (const ratio of [2, 0.5, 1.5]) {
    const out = pitchShiftLengthPreservingPcm(input, sr, ratio);
    const tail = out.subarray(Math.floor(out.length * 0.8), Math.floor(out.length * 0.9));
    check(peakOf(tail) > 0.2, `ratio ${ratio}: sound continues to the end (peak at 80-90%: ${peakOf(tail).toFixed(3)})`);
  }
  const same = pitchShiftLengthPreservingPcm(input, sr, 1.005);
  check(same !== input && same.every((v, i) => v === input[i]), 'ratios within 1% return an unchanged copy');
}

console.log('level matching');
{
  const ref = [sine(300, 44100, 0.2, 0.25)];
  const loud = [sine(300, 44100, 0.2, 0.8)]; // ~10 dB louder, inside the ±12 dB range
  const result = matchLevel(ref, loud);
  check(Math.abs(measureRmsDb(loud) - measureRmsDb(ref)) < 0.01, `processed RMS matches the reference (${result.levelDb.toFixed(2)} dB)`);
  const far = [sine(300, 44100, 0.2, 0.001)];
  check(Math.abs(matchLevel(ref, far).levelDb - 12) < 1e-9, 'compensation is clamped to +12 dB');
  const hot = [sine(300, 44100, 0.2, 1.5)];
  const limiterDb = applyPeakLimit(hot);
  check(Math.abs(measurePeak(hot) - DEFAULT_LIMITER_CEILING) < 1e-6 && limiterDb < 0, 'peak limiter brings peaks to -1 dBFS');
  check(applyPeakLimit([sine(300, 44100, 0.1, 0.5)]) === 0, 'peak limiter leaves quiet audio alone');
}

console.log('pitch detection and frq');
{
  const sr = 44100;
  const tone = sine(220, sr, 0.5, 0.5);
  const f0 = detectFundamentalPitch(tone, sr);
  check(f0 !== null && Math.abs(f0 - 220) < 3, `whole-clip F0 of a 220 Hz tone (${f0?.toFixed(1)})`);
  check(detectFundamentalPitch(new Float32Array(sr), sr) === null, 'silence has no F0');

  const curve = detectPitchCurve(tone, sr, 30, 256);
  const voiced = curve.filter(p => p.f0 > 0);
  check(curve.length === Math.ceil((tone.length - Math.floor(sr * 0.03)) / 256), `one frame per 256 samples (${curve.length})`);
  check(voiced.length === curve.length && voiced.every(p => Math.abs(p.f0 - 220) < 5), 'every frame of a steady tone reads ~220 Hz');

  const gapped = new Float32Array(tone.length);
  gapped.set(tone.subarray(0, sr * 0.2));
  gapped.set(tone.subarray(sr * 0.3), sr * 0.3);
  const raw = detectPitchCurve(gapped, sr, 30, 256);
  const filled = detectPitchCurve(gapped, sr, 30, 256, true);
  check(raw.some(p => p.f0 === 0) && filled.every(p => p.f0 > 0), 'interpolation fills the silent gap');
  check(detectPitchCurve(gapped, sr, 30, 256, false, 300).every(p => p.f0 === 300), 'forcePitch sets every frame');

  const frq = encodeFrq(curve, 256);
  const view = new DataView(frq);
  const magic = String.fromCharCode(...new Uint8Array(frq, 0, 8));
  check(magic === 'FREQ0003' && view.getInt32(8, true) === 256 && view.getInt32(36, true) === curve.length, 'frq header: magic, step, frame count');
  check(Math.abs(view.getFloat64(12, true) - 220) < 5 && frq.byteLength === 40 + curve.length * 16, `frq average F0 and size (${view.getFloat64(12, true).toFixed(1)} Hz)`);
  check(view.getFloat64(40, true) === curve[0].f0 && view.getFloat64(48, true) === curve[0].amp, 'frq frame 0 holds F0 then amplitude');

  // Voiced/unvoiced-aware buildFrqCurve: full WAV coverage, 0 on silence/noise, accurate pitch on voiced span.
  const prng = createPrng(42);
  const mixed = new Float32Array(sr); // 1.0 s: [0..0.2s] silence, [0.2..0.4s] HF noise, [0.4..0.8s] 261.63 Hz, [0.8..1.0s] silence
  let prevNoise = 0;
  for (let i = Math.round(sr * 0.2); i < Math.round(sr * 0.4); i++) {
    const w = prng.nextFloat() * 2 - 1;
    // Differentiated noise simulates high-frequency unvoiced frication (/s/).
    mixed[i] = (w - prevNoise) * 0.15;
    prevNoise = w;
  }
  for (let i = Math.round(sr * 0.4); i < Math.round(sr * 0.8); i++) {
    mixed[i] = 0.4 * Math.sin((2 * Math.PI * 261.63 * i) / sr);
  }
  const vuCurve = buildFrqCurve(mixed, sr, { stepSamples: 256, targetHz: 261.63 });
  check(vuCurve.length === Math.ceil(mixed.length / 256), `buildFrqCurve covers full WAV length (${vuCurve.length} frames)`);
  const leadSilent = vuCurve.filter(p => p.t < 0.18);
  const tailSilent = vuCurve.filter(p => p.t > 0.83);
  const hfNoise = vuCurve.filter(p => p.t > 0.23 && p.t < 0.37);
  const toneSpan = vuCurve.filter(p => p.t > 0.43 && p.t < 0.77);
  check(leadSilent.every(p => p.f0 === 0 && p.amp === 0), 'buildFrqCurve keeps leading silence at f0=0, amp=0');
  check(tailSilent.every(p => p.f0 === 0 && p.amp === 0), 'buildFrqCurve keeps trailing silence at f0=0, amp=0');
  check(hfNoise.every(p => p.f0 === 0), 'buildFrqCurve keeps unvoiced high-frequency noise at f0=0');
  check(toneSpan.every(p => Math.abs(p.f0 - 261.63) < 2), 'buildFrqCurve tracks voiced pitch accurately (~261.63 Hz)');
  const forcedCurve = buildFrqCurve(mixed, sr, { stepSamples: 256, forceAudiblePitch: 300 });
  check(
    forcedCurve.filter(p => p.t < 0.18).every(p => p.f0 === 0 && p.amp === 0)
    && forcedCurve.filter(p => p.t > 0.43 && p.t < 0.77).every(p => p.f0 === 300),
    'forceAudiblePitch sets audible frames while keeping digital silence at f0=0, amp=0',
  );
  const unvoicedCurve = buildFrqCurve(tone, sr, { stepSamples: 256, unvoiced: true });
  check(unvoicedCurve.every(p => p.f0 === 0) && unvoicedCurve.some(p => p.amp > 1000), 'unvoiced flag zeroes f0 while keeping canonical 16-bit amplitude');
}

console.log('keyframe tracks');
{
  const pts = [{ t: 0.2, v: 0.2 }, { t: 0.5, v: 0.9 }, { t: 0.8, v: 0.1 }];
  const linear = { points: pts, min: 0, max: 1 };
  check(sampleKeyframeTrack(linear, 0) === 0.2 && sampleKeyframeTrack(linear, 1) === 0.1, 'values hold flat before the first and after the last key');
  check(Math.abs(sampleKeyframeTrack(linear, 0.35) - 0.55) < 1e-12, 'linear interpolates between keys');
  check(sampleKeyframeTrack({ ...linear, interpolation: 'step' }, 0.49) === 0.2, 'step holds the previous key');
  const curve = sampleKeyframeTrack({ points: [{ t: 0, v: 0 }, { t: 0.5, v: 1 }, { t: 1, v: 0 }], min: 0, max: 1, interpolation: 'curve' }, 0.45);
  check(curve >= 0 && curve <= 1, `curve overshoot is clamped to the range (${curve.toFixed(3)})`);
  check(sampleKeyframeTrack({ points: [], min: 0.3, max: 1 }, 0.5) === 0.3, 'an empty track reads as its minimum');
  check(Math.abs(interpolateKeyframes(pts, 'linear', 0.5) - 0.9) < 1e-12, 'interpolateKeyframes passes through the keys');
}

console.log('wav encoding');
{
  const pcm = prepareUtauPcm({ sampleRate: 48000, channels: [sine(440, 48000, 0.1), sine(440, 48000, 0.1)] });
  const wav = encodeWav16(pcm);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  check(view.getUint16(22, true) === 1, 'WAV header: 1 channel');
  check(view.getUint32(24, true) === 44100, 'WAV header: 44100 Hz');
  check(view.getUint16(34, true) === 16, 'WAV header: 16 bit');
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall M0 foundation checks passed');
