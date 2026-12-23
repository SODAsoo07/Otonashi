/**
 * Multi-pitch memory & timing benchmark (starting from 2 pitches).
 * Measures prepare + build + encode time, peak RSS / heapUsed, file count, and uncompressed size
 * across representative voicebank formats when built sequentially with per-pitch reference release.
 */
import {
  DEFAULT_TANDOKU_SETTINGS,
  buildMultiPitchRootMetaFiles,
  buildVoicebankUnifiedAsync,
  generateMultiPitchSuggestions,
  packagePitchSubfolderFiles,
  prepareTandoku,
  type EasyFormatId,
  type MonoSource,
  type VoicebankLanguageId,
} from '../packages/engine-renderer/src/index.js';

const SR = 44100;

function makeTestSource(): MonoSource {
  const n = Math.round(SR * 1.1);
  const samples = new Float32Array(n);
  const f0 = 261.63;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let v = 0;
    for (let h = 1; h <= 14; h++) {
      v += Math.sin(2 * Math.PI * f0 * h * t) / Math.pow(h, 0.55);
    }
    const env = Math.min(1, t / 0.02) * Math.min(1, (1.1 - t) / 0.04);
    samples[i] = v * env * 0.12;
  }
  return { samples, sampleRate: SR };
}

interface BenchCase {
  label: string;
  language: VoicebankLanguageId;
  format: EasyFormatId;
  pitchCount: 2 | 3;
}

const cases: BenchCase[] = [
  { label: 'ja/tandoku 2p', language: 'ja', format: 'tandoku', pitchCount: 2 },
  { label: 'ja/tandoku 3p', language: 'ja', format: 'tandoku', pitchCount: 3 },
  { label: 'ja/cvvc 2p', language: 'ja', format: 'cvvc', pitchCount: 2 },
  { label: 'ko/ko-cvvc 2p', language: 'ko', format: 'ko-cvvc', pitchCount: 2 },
  { label: 'en/arpasing 2p', language: 'en', format: 'arpasing', pitchCount: 2 },
];

const mb = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);

async function run() {
  const src = makeTestSource();
  console.log('Multi-pitch sequential benchmark (with per-pitch release):');
  console.log('case            | prep ms | build ms | encode ms | total ms | files | raw MB | peak RSS MB | peak Heap MB');
  console.log('----------------+---------+----------+-----------+----------+-------+--------+-------------+-------------');

  for (const c of cases) {
    if (global.gc) global.gc();
    const pitches = generateMultiPitchSuggestions(261.63, c.pitchCount);
    const encoding = c.language === 'ja' ? 'shift_jis' : 'utf-8';
    let prepMs = 0;
    let buildMs = 0;
    let encodeMs = 0;
    let totalFiles = 0;
    let totalBytes = 0;
    let peakRss = process.memoryUsage().rss;
    let peakHeap = process.memoryUsage().heapUsed;

    const sampleMem = () => {
      const m = process.memoryUsage();
      if (m.rss > peakRss) peakRss = m.rss;
      if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
    };

    for (const p of pitches) {
      const settings = { ...DEFAULT_TANDOKU_SETTINGS, targetHz: p.hz, includeExtras: false };
      const t0 = performance.now();
      const prepared = prepareTandoku(src, undefined, settings);
      const t1 = performance.now();
      prepMs += t1 - t0;

      const built = await buildVoicebankUnifiedAsync({
        prepared,
        settings,
        language: c.language,
        format: c.format,
      });
      const t2 = performance.now();
      buildMs += t2 - t1;
      sampleMem();

      if (built) {
        const files = await built.files();
        const t3 = performance.now();
        encodeMs += t3 - t2;
        if (files) {
          const packed = packagePitchSubfolderFiles(p, files, encoding);
          totalFiles += packed.subfolderFiles.length;
          for (const f of packed.subfolderFiles) totalBytes += f.bytes.byteLength;
        }
        sampleMem();
      }
    }

    const rootMeta = buildMultiPitchRootMetaFiles({
      name: `bench-${c.format}`,
      formatLabel: c.format,
      encoding,
      phonemizer: 'OpenUtau.Plugin.Builtin.JapaneseCVVCPhonemizer',
      pitches,
      formantSummary: 'bench',
    });
    totalFiles += rootMeta.length;
    for (const f of rootMeta) totalBytes += f.bytes.byteLength;
    sampleMem();

    const totalMs = prepMs + buildMs + encodeMs;
    console.log(
      `${c.label.padEnd(15)} | ${prepMs.toFixed(0).padStart(7)} | ${buildMs.toFixed(0).padStart(8)} | ${encodeMs.toFixed(0).padStart(9)} | ${totalMs.toFixed(0).padStart(8)} | ${String(totalFiles).padStart(5)} | ${mb(totalBytes).padStart(6)} | ${mb(peakRss).padStart(11)} | ${mb(peakHeap).padStart(12)}`,
    );
  }
}

void run();
