import {
  prepareTandokuAsync,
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
import type { EasyFormatId, VoicebankLanguageId } from '../packages/engine-renderer/src/voicebank/languageAdapter';
import type { ExtraConsonantSources, ExtraVowelSources } from '../packages/engine-renderer/src/voicebank/sourceManager';
import { renderTestPhrase } from '../packages/engine-renderer/src/voicebank/testPhrase';
import {
  extractVoicebankSources,
  type ExtractedVoicebank,
  type ExtractVoicebankOptions,
} from '../packages/engine-renderer/src/voicebank/voicebankExtractor';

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
      type: 'renderTestPhrase';
      jobId: number;
      prepared: PreparedTandoku;
      settings: TandokuSettings;
      language: VoicebankLanguageId;
    }
  | {
      type: 'extractVoicebank';
      jobId: number;
      options: ExtractVoicebankOptions;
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
  | { type: 'testPhrase'; jobId: number; samples: Float32Array; sampleRate: number; lyrics: string; durationSec: number }
  | { type: 'extractedVoicebank'; jobId: number; extracted: ExtractedVoicebank }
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

    if (req.type === 'renderTestPhrase') {
      const rendered = renderTestPhrase(req.prepared, req.settings, req.language);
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

    if (req.type === 'extractVoicebank') {
      const extracted = extractVoicebankSources(req.options);
      if (signal.cancelled) {
        post({ type: 'cancelled', jobId });
        return;
      }
      post({ type: 'extractedVoicebank', jobId, extracted });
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
