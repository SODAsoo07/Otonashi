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
import { renderTestPhrase, type RenderedTestPhrase, type TestPhraseOptions } from '../packages/engine-renderer/src/voicebank/testPhrase';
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
import type { EasyWorkerRequest, EasyWorkerResponse } from './easySynthWorker';

export interface AsyncBankBuildResult {
  buildId: number;
  check: VoicebankCheck;
  gain: number;
  lines: BuiltBankLine[];
}

export interface AsyncPrepareResult {
  preparedId: number;
  prepared: PreparedTandoku;
}

interface PendingJob {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onProgress?: (done: number, total: number) => void;
}

/**
 * Offloads Easy Mode's CPU-heavy synthesis (source analysis, whole-bank builds/checks,
 * WAV+FRQ encoding, and singing test-phrase rendering) to Web Workers so the UI thread
 * stays responsive and never triggers browser "Page Unresponsive" popups.
 */
export class EasySynthClient {
  private bankWorker: Worker | null = null;
  private phraseWorker: Worker | null = null;
  private phraseCancel: (() => void) | null = null;
  private adviseWorker: Worker | null = null;
  private adviseCancel: (() => void) | null = null;
  private nextJobId = 1;
  private nextPreparedId = 1;
  private nextBuildId = 1;
  private pending = new Map<number, PendingJob>();
  private fallbackBuilds = new Map<number, UnifiedVoicebankBuild>();

  private ensureBankWorker(): Worker | null {
    if (typeof Worker === 'undefined') return null;
    if (this.bankWorker) return this.bankWorker;
    try {
      const w = new Worker(new URL('./easySynthWorker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<EasyWorkerResponse>) => {
        const msg = ev.data;
        if (!msg) return;
        const job = this.pending.get(msg.jobId);
        if (!job) return;
        if (msg.type === 'progress') {
          job.onProgress?.(msg.done, msg.total);
          return;
        }
        this.pending.delete(msg.jobId);
        if (msg.type === 'error') {
          job.reject(new Error(msg.message));
        } else if (msg.type === 'cancelled') {
          job.resolve(null);
        } else {
          job.resolve(msg);
        }
      };
      w.onerror = err => {
        const error = err.error instanceof Error ? err.error : new Error(err.message || 'Easy synth worker failed');
        this.resetBankWorker(error);
      };
      this.bankWorker = w;
      return w;
    } catch (err) {
      console.warn('EasySynthWorker unavailable, falling back to async main thread:', err);
      return null;
    }
  }

  private resetBankWorker(error?: Error): void {
    if (this.bankWorker) {
      this.bankWorker.terminate();
      this.bankWorker = null;
    }
    const jobs = Array.from(this.pending.values());
    this.pending.clear();
    for (const job of jobs) {
      if (error) job.reject(error);
      else job.resolve(null);
    }
  }

  private runBankJob<T extends EasyWorkerResponse>(
    worker: Worker,
    req: EasyWorkerRequest,
    onProgress?: (done: number, total: number) => void,
    signal?: { cancelled: boolean },
  ): Promise<T | null> {
    const jobId = req.jobId;
    return new Promise<T | null>((resolve, reject) => {
      if (signal?.cancelled) {
        resolve(null);
        return;
      }
      this.pending.set(jobId, {
        resolve: v => resolve(v as T | null),
        reject,
        onProgress,
      });
      worker.postMessage(req);
    });
  }

  /** Signals the worker to abort an in-flight job cleanly. */
  cancelJob(jobId: number): void {
    if (this.bankWorker) {
      this.bankWorker.postMessage({ type: 'cancel', jobId } satisfies EasyWorkerRequest);
    }
  }

  /** Analyses and pitches default + per-vowel + per-consonant sources off the main thread. */
  async prepare(
    params: {
      vowel: MonoSource;
      consonant?: MonoSource;
      settings: TandokuSettings;
      extraVowelSources?: ExtraVowelSources;
      extraConsonantSources?: ExtraConsonantSources;
    },
    options: {
      signal?: { cancelled: boolean };
      onProgress?: (done: number, total: number) => void;
      onJobStart?: (jobId: number) => void;
    } = {},
  ): Promise<AsyncPrepareResult | null> {
    const preparedId = this.nextPreparedId++;
    const worker = this.ensureBankWorker();
    if (!worker) {
      const prepared = await prepareTandokuAsync(
        params.vowel,
        params.consonant,
        params.settings,
        params.extraVowelSources,
        params.extraConsonantSources,
        { signal: options.signal, onProgress: options.onProgress },
      );
      return !prepared || options.signal?.cancelled ? null : { preparedId, prepared };
    }

    const jobId = this.nextJobId++;
    options.onJobStart?.(jobId);
    const res = await this.runBankJob<Extract<EasyWorkerResponse, { type: 'prepared' }>>(
      worker,
      {
        type: 'prepare',
        jobId,
        preparedId,
        vowel: params.vowel,
        consonant: params.consonant,
        settings: params.settings,
        extraVowelSources: params.extraVowelSources,
        extraConsonantSources: params.extraConsonantSources,
      },
      options.onProgress,
      options.signal,
    );
    if (!res || options.signal?.cancelled) return null;
    return { preparedId: res.preparedId, prepared: res.prepared };
  }

  /** Builds and checks the whole voicebank for the active language and format in the background worker. */
  async buildBank(
    params: {
      preparedId: number;
      prepared: PreparedTandoku;
      settings: TandokuSettings;
      language: VoicebankLanguageId;
      format: EasyFormatId;
      includeCc?: boolean;
      baked?: Record<string, BakedEntry>;
      reportProgress?: boolean;
    },
    options: {
      signal?: { cancelled: boolean };
      onProgress?: (done: number, total: number) => void;
      onJobStart?: (jobId: number) => void;
    } = {},
  ): Promise<AsyncBankBuildResult | null> {
    const buildId = this.nextBuildId++;
    const worker = this.ensureBankWorker();
    if (!worker) {
      const r = await buildVoicebankUnifiedAsync({
        prepared: params.prepared,
        settings: params.settings,
        language: params.language,
        format: params.format,
        includeCc: params.includeCc,
        baked: params.baked,
        options: {
          signal: options.signal,
          onProgress: params.reportProgress ? options.onProgress : undefined,
        },
      });
      if (!r || options.signal?.cancelled) return null;
      this.fallbackBuilds.clear();
      this.fallbackBuilds.set(buildId, r);
      return { buildId, check: r.check, gain: r.gain, lines: r.lines };
    }

    const jobId = this.nextJobId++;
    options.onJobStart?.(jobId);
    const res = await this.runBankJob<Extract<EasyWorkerResponse, { type: 'built' }>>(
      worker,
      {
        type: 'build',
        jobId,
        buildId,
        preparedId: params.preparedId,
        preparedFallback: params.prepared,
        settings: params.settings,
        language: params.language,
        format: params.format,
        includeCc: params.includeCc,
        baked: params.baked,
        reportProgress: params.reportProgress,
      },
      options.onProgress,
      options.signal,
    );
    if (!res || options.signal?.cancelled) return null;
    return { buildId: res.buildId, check: res.check, gain: res.gain, lines: res.lines };
  }

  /** Encodes WAV + FRQ + metadata files for a cached build inside the background worker. */
  async exportFiles(
    buildId: number,
    options: {
      signal?: { cancelled: boolean };
      onProgress?: (done: number, total: number) => void;
    } = {},
  ): Promise<VoicebankFile[] | null> {
    const worker = this.ensureBankWorker();
    if (!worker) {
      const build = this.fallbackBuilds.get(buildId);
      if (!build) return null;
      return build.files({ signal: options.signal, onProgress: options.onProgress });
    }

    const jobId = this.nextJobId++;
    const res = await this.runBankJob<Extract<EasyWorkerResponse, { type: 'files' }>>(
      worker,
      { type: 'exportFiles', jobId, buildId },
      options.onProgress,
      options.signal,
    );
    if (!res || options.signal?.cancelled) return null;
    return res.files.map(f => ({ path: f.path, bytes: new Uint8Array(f.buffer) }));
  }

  /** Cancels any in-flight singing test-phrase render immediately. */
  cancelTestPhrase(): void {
    if (this.phraseWorker) {
      this.phraseWorker.terminate();
      this.phraseWorker = null;
    }
    if (this.phraseCancel) {
      const done = this.phraseCancel;
      this.phraseCancel = null;
      done();
    }
  }

  /** Lists file paths and byte sizes of a cached build without transferring audio buffers. */
  async listExportFiles(
    buildId: number,
    options: {
      signal?: { cancelled: boolean };
      onProgress?: (done: number, total: number) => void;
    } = {},
  ): Promise<Array<{ path: string; sizeBytes: number; kind: 'wav' | 'frq' | 'meta' }> | null> {
    const worker = this.ensureBankWorker();
    if (!worker) {
      const build = this.fallbackBuilds.get(buildId);
      if (!build) return null;
      const files = await build.files({ signal: options.signal, onProgress: options.onProgress });
      if (!files || options.signal?.cancelled) return null;
      return files.map(f => ({
        path: f.path,
        sizeBytes: f.bytes.byteLength,
        kind: (f.path.toLowerCase().endsWith('.wav') ? 'wav' : f.path.toLowerCase().endsWith('.frq') ? 'frq' : 'meta') as 'wav' | 'frq' | 'meta',
      }));
    }
    const jobId = this.nextJobId++;
    const res = await this.runBankJob<Extract<EasyWorkerResponse, { type: 'fileList' }>>(
      worker,
      { type: 'listExportFiles', jobId, buildId },
      options.onProgress,
      options.signal,
    );
    if (!res || options.signal?.cancelled) return null;
    return res.entries;
  }

  /** Fetches a single file's bytes from a cached build for auditioning or individual download. */
  async getExportFile(
    buildId: number,
    path: string,
    signal?: { cancelled: boolean },
  ): Promise<VoicebankFile | null> {
    const worker = this.ensureBankWorker();
    if (!worker) {
      const build = this.fallbackBuilds.get(buildId);
      if (!build) return null;
      const files = await build.files({ signal });
      if (!files || signal?.cancelled) return null;
      return files.find(f => f.path === path) ?? null;
    }
    const jobId = this.nextJobId++;
    const res = await this.runBankJob<Extract<EasyWorkerResponse, { type: 'singleFile' }>>(
      worker,
      { type: 'getExportFile', jobId, buildId, path },
      undefined,
      signal,
    );
    if (!res || signal?.cancelled) return null;
    return { path: res.path, bytes: new Uint8Array(res.buffer) };
  }

  /**
   * Renders the Twinkle Twinkle Little Star (or custom/preset) test phrase in its own dedicated worker lane
   * so it starts immediately even while a whole-bank check is running in the background.
   */
  async renderTestPhrase(
    prepared: PreparedTandoku,
    settings: TandokuSettings,
    language: VoicebankLanguageId,
    baked?: Record<string, BakedEntry>,
    options?: TestPhraseOptions,
  ): Promise<RenderedTestPhrase | null> {
    this.cancelTestPhrase();
    if (typeof Worker === 'undefined') {
      return renderTestPhrase(prepared, settings, language, baked, options);
    }

    return new Promise<RenderedTestPhrase | null>((resolve, reject) => {
      let worker: Worker;
      try {
        worker = new Worker(new URL('./easySynthWorker.ts', import.meta.url), { type: 'module' });
      } catch {
        resolve(renderTestPhrase(prepared, settings, language, baked, options));
        return;
      }
      this.phraseWorker = worker;
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (this.phraseWorker === worker) this.phraseWorker = null;
        if (this.phraseCancel === onCancel) this.phraseCancel = null;
        worker.terminate();
        fn();
      };
      const onCancel = () => finish(() => resolve(null));
      this.phraseCancel = onCancel;
      const jobId = this.nextJobId++;

      worker.onmessage = (ev: MessageEvent<EasyWorkerResponse>) => {
        const msg = ev.data;
        if (!msg || msg.jobId !== jobId) return;
        if (msg.type === 'testPhrase') {
          finish(() => resolve({
            samples: msg.samples,
            sampleRate: msg.sampleRate,
            lyrics: msg.lyrics,
            durationSec: msg.durationSec,
          }));
        } else if (msg.type === 'cancelled') {
          finish(() => resolve(null));
        } else if (msg.type === 'error') {
          finish(() => reject(new Error(msg.message)));
        }
      };

      worker.onerror = err => {
        finish(() => reject(err.error instanceof Error ? err.error : new Error(err.message || 'Test phrase worker failed')));
      };

      worker.postMessage({
        type: 'renderTestPhrase',
        jobId,
        prepared,
        settings,
        language,
        baked,
        options,
      } satisfies EasyWorkerRequest);
    });
  }

  /**
   * Renders a full grid row (e.g. 17 Korean syllables) in the dedicated preview worker lane so
   * row playback never blocks the main thread and cancels immediately if superseded.
   */
  async renderRow(
    prepared: PreparedTandoku,
    entries: TandokuEntry[],
    settings: TandokuSettings,
    baked: Record<string, BakedEntry>,
    gain?: number,
  ): Promise<Float32Array | null> {
    this.cancelTestPhrase();
    const renderSyncFallback = () => {
      const trimmed = entries.map(entry => {
        const r = renderTandokuEntry(prepared, entry, settings, baked[entry.alias]);
        const g = gain ?? gainForPeak(peakOf(r.samples), -1);
        for (let i = 0; i < r.samples.length; i++) r.samples[i] *= g;
        const start = Math.max(0, Math.round(((settings.leadMs - 10) / 1000) * UTAU_SAMPLE_RATE));
        const end = r.samples.length - Math.round((settings.tailMs / 1000) * UTAU_SAMPLE_RATE);
        return r.samples.subarray(start, Math.max(start, end));
      });
      const gap = Math.round(0.06 * UTAU_SAMPLE_RATE);
      const total = trimmed.reduce((a, x) => a + x.length + gap, 0);
      const out = new Float32Array(Math.max(1, total));
      let at = 0;
      for (const x of trimmed) { out.set(x, at); at += x.length + gap; }
      return out;
    };

    if (typeof Worker === 'undefined') return renderSyncFallback();

    return new Promise<Float32Array | null>((resolve, reject) => {
      let worker: Worker;
      try {
        worker = new Worker(new URL('./easySynthWorker.ts', import.meta.url), { type: 'module' });
      } catch {
        resolve(renderSyncFallback());
        return;
      }
      this.phraseWorker = worker;
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (this.phraseWorker === worker) this.phraseWorker = null;
        if (this.phraseCancel === onCancel) this.phraseCancel = null;
        worker.terminate();
        fn();
      };
      const onCancel = () => finish(() => resolve(null));
      this.phraseCancel = onCancel;
      const jobId = this.nextJobId++;

      // Pass only the baked entries actually referenced by this row to keep postMessage tiny.
      const rowBaked: Record<string, BakedEntry> = {};
      for (const e of entries) {
        if (baked[e.alias]) rowBaked[e.alias] = baked[e.alias];
      }

      worker.onmessage = (ev: MessageEvent<EasyWorkerResponse>) => {
        const msg = ev.data;
        if (!msg || msg.jobId !== jobId) return;
        if (msg.type === 'rowAudio') {
          finish(() => resolve(msg.samples));
        } else if (msg.type === 'cancelled') {
          finish(() => resolve(null));
        } else if (msg.type === 'error') {
          finish(() => reject(new Error(msg.message)));
        }
      };

      worker.onerror = err => {
        finish(() => reject(err.error instanceof Error ? err.error : new Error(err.message || 'Row render worker failed')));
      };

      worker.postMessage({
        type: 'renderRow',
        jobId,
        prepared,
        entries,
        settings,
        baked: rowBaked,
        gain,
      } satisfies EasyWorkerRequest);
    });
  }

  /** Cancels any in-flight source advisor scan. */
  cancelAdviseSources(): void {
    if (this.adviseWorker) {
      this.adviseWorker.terminate();
      this.adviseWorker = null;
    }
    if (this.adviseCancel) {
      const done = this.adviseCancel;
      this.adviseCancel = null;
      done();
    }
  }

  /**
   * Analyses rack audio files in a dedicated worker to rank vowel/consonant source candidates
   * and compute non-destructive optimization suggestions without blocking the UI or bank cache.
   */
  async adviseSources(
    inputs: SourceCandidateInput[],
    options: { targetHz: number; currentVowelId: string | null; currentConsonantId: string | null },
    signal?: { cancelled: boolean },
  ): Promise<SourceRecommendation | null> {
    this.cancelAdviseSources();
    if (signal?.cancelled) return null;
    if (inputs.length === 0) {
      return {
        profiles: [],
        bestVowelId: null,
        bestConsonantId: null,
        currentVowelBetterCandidateId: null,
        currentConsonantCandidateId: null,
      };
    }
    if (typeof Worker === 'undefined') {
      return recommendSources(inputs, options);
    }
    return new Promise<SourceRecommendation | null>((resolve, reject) => {
      let worker: Worker;
      try {
        worker = new Worker(new URL('./easySynthWorker.ts', import.meta.url), { type: 'module' });
      } catch {
        resolve(recommendSources(inputs, options));
        return;
      }
      this.adviseWorker = worker;
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (this.adviseWorker === worker) this.adviseWorker = null;
        if (this.adviseCancel === onCancel) this.adviseCancel = null;
        worker.terminate();
        fn();
      };
      const onCancel = () => finish(() => resolve(null));
      this.adviseCancel = onCancel;
      const jobId = this.nextJobId++;

      worker.onmessage = (ev: MessageEvent<EasyWorkerResponse>) => {
        const msg = ev.data;
        if (!msg || msg.jobId !== jobId) return;
        if (msg.type === 'sourceAdvice') {
          finish(() => resolve(signal?.cancelled ? null : msg.recommendation));
        } else if (msg.type === 'cancelled') {
          finish(() => resolve(null));
        } else if (msg.type === 'error') {
          finish(() => reject(new Error(msg.message)));
        }
      };
      worker.onerror = err => {
        finish(() => reject(err.error instanceof Error ? err.error : new Error(err.message || 'Source advisor worker failed')));
      };

      // Clone slices so transferable postMessage avoids duplicating memory while preserving caller buffers.
      const clonedInputs: SourceCandidateInput[] = [];
      const transferables: Transferable[] = [];
      for (const item of inputs) {
        const copy = item.samples.slice();
        clonedInputs.push({ id: item.id, name: item.name, samples: copy, sampleRate: item.sampleRate });
        transferables.push(copy.buffer);
      }

      worker.postMessage(
        {
          type: 'adviseSources',
          jobId,
          inputs: clonedInputs,
          targetHz: options.targetHz,
          currentVowelId: options.currentVowelId,
          currentConsonantId: options.currentConsonantId,
        } satisfies EasyWorkerRequest,
        transferables,
      );
    });
  }

  /** Terminates all background workers (call on component unmount). */
  dispose(): void {
    this.cancelAdviseSources();
    this.cancelTestPhrase();
    this.resetBankWorker();
    this.fallbackBuilds.clear();
  }
}

/**
 * Extracts vowels, consonants, and preserved CV entries from an imported UTAU archive
 * inside a short-lived Web Worker so 100+ WAV analysis never freezes the browser UI.
 */
export async function extractVoicebankAsync(
  options: ExtractVoicebankOptions,
  signal?: { cancelled: boolean },
): Promise<ExtractedVoicebank | null> {
  if (signal?.cancelled) return null;
  if (typeof Worker === 'undefined') {
    return extractVoicebankSources(options);
  }
  return new Promise<ExtractedVoicebank | null>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./easySynthWorker.ts', import.meta.url), { type: 'module' });
    } catch (err) {
      console.warn('Voicebank extraction worker unavailable, falling back to main thread:', err);
      resolve(extractVoicebankSources(options));
      return;
    }
    const jobId = 1;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      fn();
    };
    worker.onmessage = (ev: MessageEvent<EasyWorkerResponse>) => {
      const msg = ev.data;
      if (!msg || msg.jobId !== jobId) return;
      if (msg.type === 'extractedVoicebank') {
        finish(() => resolve(signal?.cancelled ? null : msg.extracted));
      } else if (msg.type === 'cancelled') {
        finish(() => resolve(null));
      } else if (msg.type === 'error') {
        finish(() => reject(new Error(msg.message)));
      }
    };
    worker.onerror = err => {
      finish(() => reject(err.error instanceof Error ? err.error : new Error(err.message || 'Voicebank extraction worker failed')));
    };
    worker.postMessage({ type: 'extractVoicebank', jobId, options } satisfies EasyWorkerRequest);
  });
}
