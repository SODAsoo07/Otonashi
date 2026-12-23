import {
  prepareTandokuAsync,
  renderTandokuEntry,
  type MonoSource,
  type PreparedTandoku,
  type TandokuSettings,
  type VoicebankFile,
} from '../packages/engine-renderer/src/voicebank/build';
import type { BakedEntry } from '../packages/engine-renderer/src/voicebank/bake';
import type { VoicebankCheck } from '../packages/engine-renderer/src/voicebank/check';
import {
  buildVoicebankUnifiedAsync,
  type BuiltBankLine,
  type UnifiedVoicebankBuild,
} from '../packages/engine-renderer/src/voicebank/formatAdapter';
import type { TandokuEntry } from '../packages/engine-renderer/src/voicebank/japanese';
import type { EasyFormatId, VoicebankLanguageId } from '../packages/engine-renderer/src/voicebank/languageAdapter';
import type { ExtraConsonantSources, ExtraVowelSources } from '../packages/engine-renderer/src/voicebank/sourceManager';
import { renderTestPhrase, type TestPhraseOptions } from '../packages/engine-renderer/src/voicebank/testPhrase';
import { gainForPeak, peakOf, UTAU_SAMPLE_RATE } from '../packages/engine-renderer/src/utauPcm';
import {
  extractVoicebankSources,
  type ExtractedVoicebank,
  type ExtractVoicebankOptions,
} from '../packages/engine-renderer/src/voicebank/voicebankExtractor';
import {
  recommendSources,
  type SourceCandidateInput,
  type SourceRecommendation,
} from '../packages/engine-renderer/src/voicebank/sourceAdvisor';

export type EasyWorkerRequest =
  | {
      type: 'prepare';
      jobId: number;
      preparedId: number;
      vowel: MonoSource;
      consonant?: MonoSource;
      settings: TandokuSettings;
      extraVowelSources?: ExtraVowelSources;
      extraConsonantSources?: ExtraConsonantSources;
    }
  | {
      type: 'build';
      jobId: number;
      buildId: number;
      preparedId: number;
      preparedFallback?: PreparedTandoku;
      settings: TandokuSettings;
      language: VoicebankLanguageId;
      format: EasyFormatId;
      includeCc?: boolean;
      baked?: Record<string, BakedEntry>;
      reportProgress?: boolean;
    }
  | {
      type: 'exportFiles';
      jobId: number;
      buildId: number;
    }
  | {
      type: 'listExportFiles';
      jobId: number;
      buildId: number;
    }
  | {
      type: 'getExportFile';
      jobId: number;
      buildId: number;
      path: string;
    }
  | {
      type: 'renderTestPhrase';
      jobId: number;
      prepared: PreparedTandoku;
      settings: TandokuSettings;
      language: VoicebankLanguageId;
      baked?: Record<string, BakedEntry>;
      options?: TestPhraseOptions;
    }
  | {
      type: 'renderRow';
      jobId: number;
      prepared: PreparedTandoku;
      entries: TandokuEntry[];
      settings: TandokuSettings;
      baked?: Record<string, BakedEntry>;
      gain?: number;
    }
  | {
      type: 'extractVoicebank';
      jobId: number;
      options: ExtractVoicebankOptions;
    }
  | {
      type: 'adviseSources';
      jobId: number;
      inputs: SourceCandidateInput[];
      targetHz: number;
      currentVowelId: string | null;
      currentConsonantId: string | null;
    }
  | {
      type: 'cancel';
      jobId: number;
    };

export type EasyWorkerResponse =
  | { type: 'progress'; jobId: number; done: number; total: number }
  | { type: 'prepared'; jobId: number; preparedId: number; prepared: PreparedTandoku }
  | { type: 'built'; jobId: number; buildId: number; check: VoicebankCheck; gain: number; lines: BuiltBankLine[] }
  | { type: 'cancelled'; jobId: number }
  | { type: 'files'; jobId: number; files: Array<{ path: string; buffer: ArrayBuffer }> }
  | { type: 'fileList'; jobId: number; entries: Array<{ path: string; sizeBytes: number; kind: 'wav' | 'frq' | 'meta' }> }
  | { type: 'singleFile'; jobId: number; path: string; buffer: ArrayBuffer }
  | { type: 'testPhrase'; jobId: number; samples: Float32Array; sampleRate: number; lyrics: string; durationSec: number }
  | { type: 'rowAudio'; jobId: number; samples: Float32Array }
  | { type: 'extractedVoicebank'; jobId: number; extracted: ExtractedVoicebank }
  | { type: 'sourceAdvice'; jobId: number; recommendation: SourceRecommendation }
  | { type: 'error'; jobId: number; message: string };

let cachedPrepared: { id: number; value: PreparedTandoku } | null = null;
let cachedBuild: { id: number; value: UnifiedVoicebankBuild } | null = null;
const activeSignals = new Map<number, { cancelled: boolean }>();

const post = (msg: EasyWorkerResponse, transfer?: Transferable[]) => {
  if (transfer && transfer.length > 0) {
    (self as unknown as Worker).postMessage(msg, transfer);
  } else {
    (self as unknown as Worker).postMessage(msg);
  }
};

self.onmessage = async (event: MessageEvent<EasyWorkerRequest>) => {
  const req = event.data;
  if (!req) return;

  if (req.type === 'cancel') {
    const sig = activeSignals.get(req.jobId);
    if (sig) sig.cancelled = true;
    return;
  }

  const jobId = req.jobId;
  const signal = { cancelled: false };
  activeSignals.set(jobId, signal);

  try {
    if (req.type === 'prepare') {
      const prepared = await prepareTandokuAsync(
        req.vowel,
        req.consonant,
        req.settings,
        req.extraVowelSources,
        req.extraConsonantSources,
        {
          signal,
          onProgress: (done, total) => post({ type: 'progress', jobId, done, total }),
        },
      );
      if (!prepared || signal.cancelled) {
        post({ type: 'cancelled', jobId });
        return;
      }
      cachedPrepared = { id: req.preparedId, value: prepared };
      cachedBuild = null;
      // Structured-clone without transferring so cachedPrepared stays valid in this worker.
      post({ type: 'prepared', jobId, preparedId: req.preparedId, prepared });
      return;
    }

    if (req.type === 'build') {
      const prepared = cachedPrepared?.id === req.preparedId
        ? cachedPrepared.value
        : req.preparedFallback;
      if (!prepared) {
        throw new Error('Prepared voicebank state not found in worker.');
      }
      if (cachedPrepared?.id !== req.preparedId) {
        cachedPrepared = { id: req.preparedId, value: prepared };
      }

      const result = await buildVoicebankUnifiedAsync({
        prepared,
        settings: req.settings,
        language: req.language,
        format: req.format,
        includeCc: req.includeCc,
        baked: req.baked,
        options: {
          signal,
          onProgress: req.reportProgress
            ? (done, total) => post({ type: 'progress', jobId, done, total })
            : undefined,
        },
      });

      if (!result || signal.cancelled) {
        post({ type: 'cancelled', jobId });
        return;
      }

      cachedBuild = { id: req.buildId, value: result };
      post({
        type: 'built',
        jobId,
        buildId: req.buildId,
        check: result.check,
        gain: result.gain,
        lines: result.lines,
      });
      return;
    }

    if (req.type === 'exportFiles') {
      if (!cachedBuild || cachedBuild.id !== req.buildId) {
        throw new Error('Built voicebank not found in worker cache.');
      }
      const files: VoicebankFile[] | null = await cachedBuild.value.files({
        signal,
        onProgress: (done, total) => post({ type: 'progress', jobId, done, total }),
      });
      if (!files || signal.cancelled) {
        post({ type: 'cancelled', jobId });
        return;
      }
      const payload: Array<{ path: string; buffer: ArrayBuffer }> = [];
      const transferables: Transferable[] = [];
      for (const f of files) {
        // Slice into a standalone transferable ArrayBuffer so cached files remain reusable if re-exported.
        const copy = new Uint8Array(f.bytes.byteLength);
        copy.set(f.bytes);
        payload.push({ path: f.path, buffer: copy.buffer });
        transferables.push(copy.buffer);
      }
      post({ type: 'files', jobId, files: payload }, transferables);
      return;
    }

    if (req.type === 'listExportFiles') {
      if (!cachedBuild || cachedBuild.id !== req.buildId) {
        throw new Error('Built voicebank not found in worker cache.');
      }
      const files: VoicebankFile[] | null = await cachedBuild.value.files({
        signal,
        onProgress: (done, total) => post({ type: 'progress', jobId, done, total }),
      });
      if (!files || signal.cancelled) {
        post({ type: 'cancelled', jobId });
        return;
      }
      const entries = files.map(f => ({
        path: f.path,
        sizeBytes: f.bytes.byteLength,
        kind: (f.path.toLowerCase().endsWith('.wav') ? 'wav' : f.path.toLowerCase().endsWith('.frq') ? 'frq' : 'meta') as 'wav' | 'frq' | 'meta',
      }));
      post({ type: 'fileList', jobId, entries });
      return;
    }

    if (req.type === 'getExportFile') {
      if (!cachedBuild || cachedBuild.id !== req.buildId) {
        throw new Error('Built voicebank not found in worker cache.');
      }
      const files: VoicebankFile[] | null = await cachedBuild.value.files({ signal });
      if (!files || signal.cancelled) {
        post({ type: 'cancelled', jobId });
        return;
      }
      const target = files.find(f => f.path === req.path);
      if (!target) {
        throw new Error(`Export file not found: ${req.path}`);
      }
      const copy = new Uint8Array(target.bytes.byteLength);
      copy.set(target.bytes);
      post({ type: 'singleFile', jobId, path: target.path, buffer: copy.buffer }, [copy.buffer]);
      return;
    }

    if (req.type === 'renderTestPhrase') {
      const rendered = renderTestPhrase(req.prepared, req.settings, req.language, req.baked, req.options);
      if (signal.cancelled) {
        post({ type: 'cancelled', jobId });
        return;
      }
      post(
        {
          type: 'testPhrase',
          jobId,
          samples: rendered.samples,
          sampleRate: rendered.sampleRate,
          lyrics: rendered.lyrics,
          durationSec: rendered.durationSec,
        },
        [rendered.samples.buffer],
      );
      return;
    }

    if (req.type === 'renderRow') {
      const trimmed: Float32Array[] = [];
      for (const entry of req.entries) {
        if (signal.cancelled) {
          post({ type: 'cancelled', jobId });
          return;
        }
        const r = renderTandokuEntry(req.prepared, entry, req.settings, req.baked?.[entry.alias]);
        const g = req.gain ?? gainForPeak(peakOf(r.samples), -1);
        for (let i = 0; i < r.samples.length; i++) r.samples[i] *= g;
        const start = Math.max(0, Math.round(((req.settings.leadMs - 10) / 1000) * UTAU_SAMPLE_RATE));
        const end = r.samples.length - Math.round((req.settings.tailMs / 1000) * UTAU_SAMPLE_RATE);
        trimmed.push(r.samples.subarray(start, Math.max(start, end)));
      }
      const gap = Math.round(0.06 * UTAU_SAMPLE_RATE);
      const total = trimmed.reduce((a, x) => a + x.length + gap, 0);
      const out = new Float32Array(Math.max(1, total));
      let at = 0;
      for (const x of trimmed) {
        out.set(x, at);
        at += x.length + gap;
      }
      post({ type: 'rowAudio', jobId, samples: out }, [out.buffer]);
      return;
    }

    if (req.type === 'extractVoicebank') {
      const extracted = extractVoicebankSources(req.options);
      if (signal.cancelled) {
        post({ type: 'cancelled', jobId });
        return;
      }
      post({ type: 'extractedVoicebank', jobId, extracted });
      return;
    }

    if (req.type === 'adviseSources') {
      const recommendation = recommendSources(req.inputs, {
        targetHz: req.targetHz,
        currentVowelId: req.currentVowelId,
        currentConsonantId: req.currentConsonantId,
      });
      if (signal.cancelled) {
        post({ type: 'cancelled', jobId });
        return;
      }
      post({ type: 'sourceAdvice', jobId, recommendation });
      return;
    }
  } catch (err) {
    post({
      type: 'error',
      jobId,
      message: err instanceof Error ? err.message : String(err),
    });
  } finally {
    activeSignals.delete(jobId);
  }
};
