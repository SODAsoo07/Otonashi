/**
 * Timbre presets & OpenUtau subbanks verification:
 * - Exactly 3 built-in default presets: Power, Soft, Falsetto
 * - Custom preset sanitization (bounds clamping, suffix safety, dedupe, built-in ID protection)
 * - Non-destructive applyTimbreToSettings
 * - OpenUtau character.yaml `subbanks:` YAML generation
 */
import {
  BUILT_IN_TIMBRE_PRESETS,
  DEFAULT_TANDOKU_SETTINGS,
  JAPANESE_VOWEL_FORMANTS,
  applyTimbreToSettings,
  buildMultiPitchRootMetaFiles,
  findTimbrePreset,
  formatSubbanksYaml,
  listAllTimbrePresets,
  prepareVowelSource,
  renderVowel,
  analyzeSource,
  sanitizeTimbrePresets,
  sanitizeTimbreSet,
  spectrumFeatures,
} from '../packages/engine-renderer/src/index.js';

let failures = 0;
function check(condition: unknown, message: string): void {
  if (condition) console.log(`  ok  ${message}`);
  else {
    failures += 1;
    console.error(`  FAIL ${message}`);
  }
}

console.log('1) Built-in default presets');
check(BUILT_IN_TIMBRE_PRESETS.length === 3, `has exactly 3 built-in presets (got ${BUILT_IN_TIMBRE_PRESETS.length})`);
check(
  BUILT_IN_TIMBRE_PRESETS.map(p => p.id).join(',') === 'power,soft,falsetto',
  'built-in preset IDs are power, soft, falsetto',
);
check(
  BUILT_IN_TIMBRE_PRESETS.every(p => p.builtIn === true),
  'all 3 built-ins are marked builtIn=true',
);

console.log('2) Custom preset sanitization & merging');
const custom = sanitizeTimbrePresets([
  { id: 'power', name: 'Override attempt', suffix: 'X', overrides: { level: 0 } },
  { id: 'whisper', name: '위스퍼', suffix: 'Whisper!! 1', overrides: { level: 9, formantScale: 2.5, consonantGainDb: -25 } },
  { id: 'whisper', name: 'Dup', suffix: 'Dup', overrides: {} },
  { id: '', name: 'Empty id', suffix: 'Bad', overrides: {} },
]);
check(custom.length === 1, `drops built-in override, duplicate, and invalid id (got ${custom.length})`);
check(custom[0].suffix === 'Whisper1', `sanitizes suffix safely (got ${custom[0].suffix})`);
check(custom[0].overrides.level === 5 && custom[0].overrides.formantScale === 1.35 && custom[0].overrides.consonantGainDb === -12, 'clamps numeric overrides to safe ranges');
check(listAllTimbrePresets(custom).length === 4, 'listAllTimbrePresets merges 3 built-in + 1 custom');
check(findTimbrePreset('whisper', custom)?.name === '위스퍼', 'findTimbrePreset resolves custom preset');

console.log('3) Non-destructive settings application & falsetto DSP verification');
const power = findTimbrePreset('power')!;
const falsetto = findTimbrePreset('falsetto')!;
const base = { ...DEFAULT_TANDOKU_SETTINGS };
const applied = applyTimbreToSettings(base, power);
check(applied.formantScale === 1.03 && applied.consonantGainDb === 2 && applied.level === 4 && applied.vowelTiltDb === 2.5, 'applies calibrated power overrides');
check(falsetto.overrides.formantScale === 1.0 && falsetto.overrides.vowelTiltDb === -10.5 && falsetto.overrides.vowelBreathiness === 0.28, 'falsetto uses H1 tilt + formant-filtered attack/release breathiness');
check(base.level === 3 && base.formantScale === undefined && base.vowelTiltDb === undefined, 'original settings remain unchanged');
check(applyTimbreToSettings(base, null) === base, 'null preset returns base unchanged');

// Render modal vs tilt-only vs breathy falsetto and verify both acoustic dimensions independently.
const sr = 44100;
const pcm = new Float32Array(Math.round(sr * 0.7));
for (let i = 0; i < pcm.length; i++) {
  const t = i / sr;
  let v = 0;
  for (let h = 1; h <= 16; h++) v += Math.sin(2 * Math.PI * 261.63 * h * t) / Math.pow(h, 0.55);
  pcm[i] = v * 0.12;
}
const vSrc = prepareVowelSource(pcm, analyzeSource(pcm, sr), 261.63);
const sliceSteady = (buf: Float32Array) => buf.subarray(Math.round(sr * 0.1), Math.round(sr * 0.35));
const modalSpec = spectrumFeatures(sliceSteady(renderVowel(vSrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 3, withAttack: false, loopOffset: 0, rmsDb: -18 })), sr);
const tiltedSpec = spectrumFeatures(sliceSteady(renderVowel(vSrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 2, material: 5, tiltDb: -10.5, breathiness: 0, withAttack: false, loopOffset: 0, rmsDb: -21 })), sr);
const falsettoNoTilt = renderVowel(vSrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 2, material: 5, tiltDb: -10.5, breathiness: 0, withAttack: false, loopOffset: 0, rmsDb: -21 });
const falsettoAir = renderVowel(vSrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 2, material: 5, tiltDb: -10.5, breathiness: 0.28, withAttack: false, loopOffset: 0, rmsDb: -21 });
const customBreathSpec = spectrumFeatures(sliceSteady(falsettoAir), sr);
// Verify attack/release breath is louder than steady middle breath.
const segRmsDiff = (fromMs: number, toMs: number) => {
  const a = Math.round((fromMs / 1000) * sr);
  const b = Math.round((toMs / 1000) * sr);
  let s = 0;
  for (let i = a; i < b; i++) {
    const d = falsettoAir[i] - falsettoNoTilt[i];
    s += d * d;
  }
  return Math.sqrt(s / Math.max(1, b - a));
};
const onsetBreathRms = segRmsDiff(10, 60);
const midBreathRms = segRmsDiff(160, 240);
const releaseBreathRms = segRmsDiff(330, 380);
const lowMidBand = (s: typeof modalSpec) => s.bandsDb[0] + s.bandsDb[1];
const upperHarmBand = (s: typeof modalSpec) => s.bandsDb[4] + s.bandsDb[5]; // 2..4 kHz
check(
  upperHarmBand(tiltedSpec) - lowMidBand(tiltedSpec) < upperHarmBand(modalSpec) - lowMidBand(modalSpec) - 8,
  `falsetto tiltDb attenuates 2-4 kHz upper harmonics vs H1/low band (${(upperHarmBand(tiltedSpec) - lowMidBand(tiltedSpec)).toFixed(1)} vs ${(upperHarmBand(modalSpec) - lowMidBand(modalSpec)).toFixed(1)} dB)`,
);
check(
  customBreathSpec.bandsDb[7] < -45,
  `formant-filtered falsetto breath keeps 5-6.5 kHz hiss suppressed (${customBreathSpec.bandsDb[7].toFixed(1)} dB)`,
);
check(
  onsetBreathRms > midBreathRms * 1.5 && releaseBreathRms > midBreathRms * 1.2,
  `breath concentrates on onset/release over steady middle (onset=${onsetBreathRms.toFixed(5)} mid=${midBreathRms.toFixed(5)} rel=${releaseBreathRms.toFixed(5)})`,
);

// Verify A(1-5) extended DSP effects measurably alter spectrum/energy.
const nasalSpec = spectrumFeatures(sliceSteady(renderVowel(vSrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 3, tone: { nasality: 0.8 }, withAttack: false, loopOffset: 0, rmsDb: -18 })), sr);
check(nasalSpec.bandsDb[2] < modalSpec.bandsDb[2] - 1.5, `nasality carves ~1 kHz anti-formant notch (${nasalSpec.bandsDb[2].toFixed(1)} < ${modalSpec.bandsDb[2].toFixed(1)} dB)`);

const presenceSpec = spectrumFeatures(sliceSteady(renderVowel(vSrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 3, tone: { presenceDb: 5 }, withAttack: false, loopOffset: 0, rmsDb: -18 })), sr);
check(presenceSpec.bandsDb[5] > modalSpec.bandsDb[5] + 2, `presenceDb lifts 3-4 kHz singer formant band (${presenceSpec.bandsDb[5].toFixed(1)} > ${modalSpec.bandsDb[5].toFixed(1)} dB)`);

const lpfSpec = spectrumFeatures(sliceSteady(renderVowel(vSrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 3, tone: { lpfEnabled: true }, withAttack: false, loopOffset: 0, rmsDb: -18 })), sr);
check(lpfSpec.centroidHz < modalSpec.centroidHz, `LPF checkbox softens spectral centroid (${lpfSpec.centroidHz.toFixed(0)} < ${modalSpec.centroidHz.toFixed(0)} Hz)`);

const h1Spec = spectrumFeatures(sliceSteady(renderVowel(vSrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 3, tone: { h1BoostDb: 6 }, withAttack: false, loopOffset: 0, rmsDb: -18 })), sr);
check(h1Spec.bandsDb[0] > modalSpec.bandsDb[0] + 0.5, `independent H1 boost strengthens low fundamental band (${h1Spec.bandsDb[0].toFixed(1)} > ${modalSpec.bandsDb[0].toFixed(1)} dB)`);

const driveOut = renderVowel(vSrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 3, tone: { drive: 0.7 }, withAttack: false, loopOffset: 0, rmsDb: -18 });
const modalOutRef = renderVowel(vSrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 3, withAttack: false, loopOffset: 0, rmsDb: -18 });
let maxDriveDiff = 0;
for (let i = 0; i < driveOut.length; i++) maxDriveDiff = Math.max(maxDriveDiff, Math.abs(driveOut[i] - modalOutRef[i]));
check(maxDriveDiff > 0.01, `soft drive saturation modifies waveform cleanly (maxDiff=${maxDriveDiff.toFixed(3)})`);

// Negative drive softens upper harmonics & spectral centroid.
const negDriveSpec = spectrumFeatures(sliceSteady(renderVowel(vSrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 3, tone: { drive: -0.8 }, withAttack: false, loopOffset: 0, rmsDb: -18 })), sr);
check(negDriveSpec.centroidHz < modalSpec.centroidHz - 80, `negative drive softens glottal edge (${negDriveSpec.centroidHz.toFixed(0)} < ${modalSpec.centroidHz.toFixed(0)} Hz)`);

// Negative breathiness (comb de-breath) reduces uncorrelated >900 Hz noise on a noisy pitched source.
const noisyPcm = new Float32Array(Math.round(sr * 0.7));
let rng = 9;
const nextRnd = () => ((rng = (rng * 16807) % 2147483647) / 2147483647) * 2 - 1;
for (let i = 0; i < noisyPcm.length; i++) {
  const t = i / sr;
  let v = 0;
  for (let h = 1; h <= 14; h++) v += Math.sin(2 * Math.PI * 261.63 * h * t) / Math.pow(h, 0.65);
  noisyPcm[i] = v * 0.1 + nextRnd() * 0.04;
}
const noisySrc = prepareVowelSource(noisyPcm, analyzeSource(noisyPcm, sr), 261.63);
const noisyBaseSpec = spectrumFeatures(sliceSteady(renderVowel(noisySrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 3, breathiness: 0, withAttack: false, loopOffset: 0, rmsDb: -18 })), sr);
const debreathSpec = spectrumFeatures(sliceSteady(renderVowel(noisySrc, { durationMs: 400, formants: JAPANESE_VOWEL_FORMANTS.a, level: 3, breathiness: -0.9, withAttack: false, loopOffset: 0, rmsDb: -18 })), sr);
check(debreathSpec.bandsDb[7] < noisyBaseSpec.bandsDb[7] - 1.5, `negative breathiness suppresses >900 Hz uncorrelated noise (${debreathSpec.bandsDb[7].toFixed(1)} < ${noisyBaseSpec.bandsDb[7].toFixed(1)} dB)`);

// Verify negative values survive sanitization.
const negSan = sanitizeTimbrePresets([{ id: 'clean-soft', name: 'CleanSoft', suffix: 'CleanSoft', overrides: { vowelBreathiness: -0.6, vowelDrive: -0.5 } }]);
check(negSan.length === 1 && negSan[0].overrides.vowelBreathiness === -0.6 && negSan[0].overrides.vowelDrive === -0.5, 'sanitizeTimbrePresets preserves negative breathiness and drive');

// Verify B(7-8) toggle preset mapping in applyTimbreToSettings.
const presetToggle = applyTimbreToSettings(
  { ...DEFAULT_TANDOKU_SETTINGS, vowelMs: 500, flattenPitch: true },
  {
    id: 't1',
    name: 'Test',
    suffix: 'Test',
    overrides: {
      transitionPreset: 'soft',
      attackSoftness: 'soft',
      vowelLengthPreset: 'long',
      flattenPitch: false,
      vowelHpfEnabled: true,
      vowelLpfEnabled: true,
    },
  },
);
check(
  presetToggle.transitionScale === 1.35
    && presetToggle.vowelTone?.fadeInMs === 28
    && presetToggle.vowelMs === 600
    && presetToggle.flattenPitch === false
    && presetToggle.vowelTone?.hpfEnabled === true
    && presetToggle.vowelTone?.lpfEnabled === true,
  'applyTimbreToSettings maps all B(7-8) toggles and HPF/LPF checkboxes',
);

console.log('4) TimbreSet config & subbanks YAML');
const set = sanitizeTimbreSet({
  enabled: true,
  activePresetId: 'whisper',
  selectedPresetIds: ['power', 'whisper', 'nonexistent'],
  customPresets: custom,
});
check(set !== undefined && set.enabled === true && set.selectedPresetIds.join(',') === 'power,whisper', 'sanitizeTimbreSet filters unknown IDs');

const yaml = formatSubbanksYaml([
  { color: '', suffix: '_C4', toneRanges: ['C1-D4'] },
  { color: 'Power', suffix: '_C4_Power', toneRanges: ['C1-D4'] },
]);
check(yaml.includes('subbanks:') && yaml.includes('color: "Power"') && yaml.includes('suffix: "_C4_Power"') && yaml.includes('- C1-D4'), 'formats OpenUtau subbanks YAML cleanly');

const meta = buildMultiPitchRootMetaFiles({
  name: 'test-bank',
  formatLabel: 'Tandoku',
  encoding: 'utf-8',
  phonemizer: 'OpenUtau.Plugin.Builtin.KoreanCVPhonemizer',
  pitches: [{ label: 'C4', hz: 261.63 }, { label: 'F4', hz: 349.23 }],
  formantSummary: 'Formant: 3/5.',
  subbanks: [{ color: 'Power', suffix: '_C4_Power', toneRanges: ['C1-D4'] }],
});
const charYaml = new TextDecoder().decode(meta.find(f => f.path === 'character.yaml')!.bytes);
check(charYaml.includes('subbanks:') && charYaml.includes('color: "Power"'), 'buildMultiPitchRootMetaFiles writes subbanks into root character.yaml');

if (failures > 0) {
  console.error(`\n${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log('\nAll timbrePresets checks passed.');
