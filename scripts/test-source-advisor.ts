/**
 * Source Advisor & One-Click Fix verification:
 * - Classification of voice-rich, tonal-sparse, percussive-short, noisy-unpitched, and silent sources
 * - Vowel & consonant ranking across mixed rack candidates
 * - Non-destructive silence trimming and clipping/quiet peak normalization
 * - One-click fix plan: default sliders only, opt-in pitch & trim separation, idempotency,
 *   and protection of manual `sourceHz` / `rawVowelDirect` (Step 0)
 */
import {
  DEFAULT_TANDOKU_SETTINGS,
  analyzeSourceProfile,
  applyTrimAndNormalize,
  buildOneClickFixPlan,
  clarityPresetSettingsPatch,
  matchClarityBalanceStep,
  peakOf,
  recommendSources,
  snapToBasePitch,
  type TandokuSettings,
} from '../packages/engine-renderer/src/index.js';

let failures = 0;
function check(condition: unknown, message: string): void {
  if (condition) console.log(`  ok  ${message}`);
  else {
    failures += 1;
    console.error(`  FAIL ${message}`);
  }
}

const SR = 44100;

function richVoice(f0 = 261.63, durationSec = 0.9, gain = 0.25, leadSec = 0.02, tailSec = 0.05): Float32Array {
  const lead = Math.round(leadSec * SR);
  const body = Math.round(durationSec * SR);
  const tail = Math.round(tailSec * SR);
  const out = new Float32Array(lead + body + tail);
  for (let i = 0; i < body; i++) {
    const t = i / SR;
    let v = 0;
    for (let h = 1; h <= 16; h++) {
      const hz = h * f0;
      if (hz > SR * 0.4) break;
      v += Math.sin(2 * Math.PI * hz * t) / Math.pow(h, 0.55);
    }
    const env = Math.min(1, t / 0.015) * Math.min(1, (durationSec - t) / 0.03);
    out[lead + i] = v * env * gain * 0.45;
  }
  return out;
}

function sparseSine(f0 = 440, durationSec = 0.8): Float32Array {
  const n = Math.round(durationSec * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const env = Math.min(1, t / 0.01) * Math.min(1, (durationSec - t) / 0.03);
    out[i] = 0.3 * env * Math.sin(2 * Math.PI * f0 * t);
  }
  return out;
}

function percussiveHit(): Float32Array {
  const n = Math.round(0.28 * SR);
  const out = new Float32Array(n);
  let seed = 17;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const env = Math.exp(-t * 28);
    out[i] = env * (0.55 * Math.sin(2 * Math.PI * 190 * t) + 0.35 * rnd());
  }
  return out;
}

function brightNoise(durationSec = 0.25): Float32Array {
  const n = Math.round(durationSec * SR);
  const out = new Float32Array(n);
  let seed = 42;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const cur = rnd();
    // Simple high-pass tilt so spectral centroid is high (> 2 kHz).
    out[i] = (cur - 0.85 * prev) * 0.25;
    prev = cur;
  }
  return out;
}

function silentBuf(durationSec = 0.5): Float32Array {
  return new Float32Array(Math.round(durationSec * SR));
}

function clippedVoice(): Float32Array {
  const base = richVoice(261.63, 0.7, 0.9);
  for (let i = 0; i < base.length; i++) {
    base[i] = Math.max(-1, Math.min(1, base[i] * 3.2));
  }
  return base;
}

console.log('1) Source classification & scoring');
const voiceP = analyzeSourceProfile({ id: 'voice', name: 'voice_a.wav', samples: richVoice(261.63), sampleRate: SR }, 261.63);
const sineP = analyzeSourceProfile({ id: 'sine', name: 'bell_sine.wav', samples: sparseSine(440), sampleRate: SR }, 261.63);
const hitP = analyzeSourceProfile({ id: 'hit', name: 'cup_tap.wav', samples: percussiveHit(), sampleRate: SR }, 261.63);
const noiseP = analyzeSourceProfile({ id: 'noise', name: 'hiss.wav', samples: brightNoise(), sampleRate: SR }, 261.63);
const silentP = analyzeSourceProfile({ id: 'silent', name: 'empty.wav', samples: silentBuf(), sampleRate: SR }, 261.63);

check(voiceP.kind === 'voice-rich', `rich voice classified as voice-rich (got ${voiceP.kind})`);
check(sineP.kind === 'tonal-sparse', `sparse sine classified as tonal-sparse (got ${sineP.kind})`);
check(hitP.kind === 'percussive-short', `short hit classified as percussive-short (got ${hitP.kind})`);
check(noiseP.kind === 'noisy-unpitched', `bright noise classified as noisy-unpitched (got ${noiseP.kind})`);
check(silentP.kind === 'silent', `silent buffer classified as silent (got ${silentP.kind})`);
check(voiceP.vowelScore > sineP.vowelScore && sineP.vowelScore > noiseP.vowelScore, `vowel score order voice(${voiceP.vowelScore}) > sine(${sineP.vowelScore}) > noise(${noiseP.vowelScore})`);
check(noiseP.consonantScore > voiceP.consonantScore, `consonant score noise(${noiseP.consonantScore}) > voice(${voiceP.consonantScore})`);
check(silentP.vowelScore === 0 && silentP.consonantScore === 0, 'silent scores are 0');

console.log('2) Recommendation ranking');
const candidates = [
  { id: 'silent', name: 'empty.wav', samples: silentBuf(), sampleRate: SR },
  { id: 'noise', name: 'hiss.wav', samples: brightNoise(), sampleRate: SR },
  { id: 'voice', name: 'voice_a.wav', samples: richVoice(261.63), sampleRate: SR },
  { id: 'hit', name: 'cup_tap.wav', samples: percussiveHit(), sampleRate: SR },
];
const recSwap = recommendSources(candidates, { targetHz: 261.63, currentVowelId: 'noise', currentConsonantId: null });
check(recSwap.bestVowelId === 'voice', `bestVowelId is voice (got ${recSwap.bestVowelId})`);
check(recSwap.bestConsonantId === 'hit', `excludes current vowel source from consonant candidates (got ${recSwap.bestConsonantId})`);
check(recSwap.currentVowelBetterCandidateId === 'voice', 'flags better vowel candidate when noise is selected');

const recBest = recommendSources(candidates, { targetHz: 261.63, currentVowelId: 'voice', currentConsonantId: null });
check(recBest.bestVowelId === 'voice', `bestVowelId remains voice (got ${recBest.bestVowelId})`);
check(recBest.bestConsonantId === 'noise', `bestConsonantId is noise when voice is vowel (got ${recBest.bestConsonantId})`);
check(recBest.currentConsonantCandidateId === 'noise', 'recommends distinct consonant candidate when unset');

console.log('3) Trim & normalize suggestions (non-destructive)');
const padded = richVoice(261.63, 0.6, 0.25, 0.4, 0.5);
const paddedP = analyzeSourceProfile({ id: 'pad', name: 'padded.wav', samples: padded, sampleRate: SR }, 261.63);
check(paddedP.trimSuggestion !== null, 'suggests trimming long leading/trailing silence');
if (paddedP.trimSuggestion) {
  const trimmed = applyTrimAndNormalize(padded, SR, paddedP.trimSuggestion);
  check(trimmed.length < padded.length * 0.7, `trimmed buffer shorter (${trimmed.length} < ${Math.round(padded.length * 0.7)})`);
  check(padded.length === Math.round((0.4 + 0.6 + 0.5) * SR), 'original buffer untouched');
}
const clipped = clippedVoice();
const clippedP = analyzeSourceProfile({ id: 'clip', name: 'clipped.wav', samples: clipped, sampleRate: SR }, 261.63);
check(clippedP.clipRatio > 0.001 && clippedP.trimSuggestion?.normalizePeak === true, 'flags clipped source for peak normalization');
if (clippedP.trimSuggestion) {
  const norm = applyTrimAndNormalize(clipped, SR, clippedP.trimSuggestion, -1);
  check(peakOf(norm) < 0.92 && peakOf(norm) > 0.85, `normalized peak near -1 dBFS (got ${peakOf(norm).toFixed(3)})`);
}

console.log('4) One-click fix plan: defaults, opt-ins, idempotency, safety guards');
const farSine = analyzeSourceProfile({ id: 'far', name: 'high_bell.wav', samples: sparseSine(523.25), sampleRate: SR }, 261.63);
const startSettings: TandokuSettings = {
  ...DEFAULT_TANDOKU_SETTINGS,
  ...clarityPresetSettingsPatch(1),
  vowelMode: 'stretch',
  flattenPitch: false,
  targetHz: 261.63,
};
const planDefault = buildOneClickFixPlan(farSine, startSettings);
check(planDefault.defaultChanged === true, 'default settings patch reports change');
check(planDefault.recommendedClarityStep === 3, `sparse tonal recommends clarity 3 (got ${planDefault.recommendedClarityStep})`);
check(planDefault.recommendedVowelMode === 'loop', 'sustained source recommends loop');
check(planDefault.settingsPatch.flattenPitch === true, 're-enables flattenPitch when auto sourceHz');
check(planDefault.settingsPatch.targetHz === undefined, 'does NOT include targetHz in default patch');
check(planDefault.pitchPatch !== null && Math.abs((planDefault.pitchPatch.targetHz ?? 0) - 523.25) < 2, 'exposes opt-in pitchPatch near C5');

const afterDefault: TandokuSettings = { ...startSettings, ...planDefault.settingsPatch };
const planAgain = buildOneClickFixPlan(farSine, afterDefault);
check(planAgain.defaultChanged === false, 'default one-click fix is idempotent');
check(matchClarityBalanceStep(afterDefault) === 3, 'applied patch matches clarity step 3');

const planWithPitch = buildOneClickFixPlan(farSine, startSettings, { includePitch: true });
check(planWithPitch.settingsPatch.targetHz !== undefined, 'includes targetHz when includePitch=true');

// Respect Raw Direct (Step 0) on rich vocal sources.
const rawDirectSettings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, ...clarityPresetSettingsPatch(0) };
const rawPlan = buildOneClickFixPlan(voiceP, rawDirectSettings);
check(rawPlan.recommendedClarityStep === 0 && rawPlan.defaultChanged === false, 'preserves Step 0 rawVowelDirect on voice-rich source');

// Respect manual sourceHz override (no pitch or flattenPitch override).
const manualPitchSettings: TandokuSettings = { ...DEFAULT_TANDOKU_SETTINGS, sourceHz: 220, flattenPitch: false };
const manualPlan = buildOneClickFixPlan(farSine, manualPitchSettings);
check(manualPlan.pitchPatch === null && manualPlan.settingsPatch.flattenPitch === undefined, 'skips pitch & flattenPitch when manual sourceHz is set');

// Percussive short source recommends stretch.
const hitPlan = buildOneClickFixPlan(hitP, { ...DEFAULT_TANDOKU_SETTINGS, vowelMode: 'loop' });
check(hitPlan.recommendedVowelMode === 'stretch' && hitPlan.settingsPatch.vowelMode === 'stretch', 'short percussive source recommends stretch');

// Snap helper octave folding.
const snappedLow = snapToBasePitch(110);
check(snappedLow.hz >= 130 && snappedLow.hz <= 1050, `snapped low pitch folded into C3..C6 (${snappedLow.label} ${snappedLow.hz} Hz)`);

if (failures > 0) {
  console.error(`\n${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log('\nAll sourceAdvisor checks passed.');
