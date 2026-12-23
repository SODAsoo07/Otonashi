import {
  BANK_FORMATS,
  prepareTandokuAsync,
  renderTandokuEntry,
  type MonoSource,
  type PreparedTandoku,
  type TandokuSettings,
  type VoicebankFile,
} from '../packages/engine-renderer/src/voicebank/build';
import { appendExtraPartsToFiles, buildExtraParts } from '../packages/engine-renderer/src/voicebank/extras';
import {
  buildMultiPitchRootMetaFiles,
  computeToneRangesForPitches,
  normalizeMultiPitchEntries,
  normalizePitchSuffix,
  packagePitchSubfolderFiles,
  sanitizePitchFolderName,
  type MultiPitchEntry,
} from '../packages/engine-renderer/src/voicebank/prefixMap';
import {
  applyTimbreToSettings,
  type SubbankEntry,
  type TimbrePreset,
} from '../packages/engine-renderer/src/voicebank/timbrePresets';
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
      type: 'exportMultiPitch';
      jobId: number;
      vowel: MonoSource;
      consonant?: MonoSource;
      extraVowelSources?: ExtraVowelSources;
      extraConsonantSources?: ExtraConsonantSources;
      settings: TandokuSettings;
      language: VoicebankLanguageId;
      format: EasyFormatId;
      includeCc?: boolean;
      baked?: Record<string, BakedEntry>;
      pitches: MultiPitchEntry[];
      /** Optional timbre variations (exported alongside base voicebank as OpenUtau subbanks / voice colors). */
      timbres?: TimbrePreset[];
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

    if (req.type === 'exportMultiPitch') {
      const normalizedPitches = normalizeMultiPitchEntries(req.pitches);
      const pitches = normalizedPitches.length > 0
        ? normalizedPitches
        : [{ label: 'Base', hz: req.settings.targetHz, suffix: '' }];
      const isSinglePitchBase = normalizedPitches.length < 2;
      const timbreLayers: Array<TimbrePreset | null> = [null, ...(req.timbres ?? [])];
      if (isSinglePitchBase && timbreLayers.length < 2) {
        throw new Error('Multi-pitch / timbre export requires at least 2 layers.');
      }

      const encoding: 'shift_jis' | 'utf-8' = req.language === 'ja' ? 'shift_jis' : 'utf-8';
      const metaKey = req.format === 'tandoku' && req.language === 'ko' ? 'ko-cv' : req.format;
      const meta = BANK_FORMATS[metaKey] ?? BANK_FORMATS.tandoku;
      const midPitchIdx = Math.floor(pitches.length / 2);
      const toneRanges = isSinglePitchBase
        ? [{ pitch: pitches[0], range: 'C1-B7' }]
        : computeToneRangesForPitches(pitches);
      const totalSteps = pitches.length * timbreLayers.length;
      let doneSteps = 0;

      const outPayload: Array<{ path: string; buffer: ArrayBuffer }> = [];
      const transferables: Transferable[] = [];
      const subbanks: SubbankEntry[] = [];
      let presampBytes: Uint8Array | undefined;
      let extraFiles: VoicebankFile[] = [];

      const transferredBuffers = new Set<ArrayBuffer>();
      const pushFile = (f: VoicebankFile) => {
        const bytes = f.bytes;
        let buffer: ArrayBuffer;
        if (
          bytes.byteOffset === 0
          && bytes.byteLength === bytes.buffer.byteLength
          && bytes.buffer instanceof ArrayBuffer
          && !transferredBuffers.has(bytes.buffer)
        ) {
          buffer = bytes.buffer;
        } else {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          buffer = copy.buffer;
        }
        transferredBuffers.add(buffer);
        outPayload.push({ path: f.path, buffer });
        transferables.push(buffer);
      };

      for (let ti = 0; ti < timbreLayers.length; ti++) {
        const timbre = timbreLayers[ti];
        const timbreSuffix = timbre ? `_${timbre.suffix}` : '';
        const baseTimbreSettings = applyTimbreToSettings(req.settings, timbre);

        for (let pi = 0; pi < pitches.length; pi++) {
          if (signal.cancelled) {
            post({ type: 'cancelled', jobId });
            return;
          }
          const pitch = pitches[pi];
          const pitchSuffix = isSinglePitchBase ? '' : normalizePitchSuffix(pitch);
          const combinedSuffix = `${pitchSuffix}${timbreSuffix}`;
          const folderName = isSinglePitchBase
            ? (timbre ? timbre.suffix : 'Base')
            : (timbre ? `${sanitizePitchFolderName(pitch)}_${timbre.suffix}` : sanitizePitchFolderName(pitch));
          const layerEntry: MultiPitchEntry = {
            label: folderName,
            hz: pitch.hz,
            suffix: combinedSuffix,
          };

          post({ type: 'progress', jobId, done: doneSteps, total: totalSteps });
          const layerSettings: TandokuSettings = {
            ...baseTimbreSettings,
            targetHz: pitch.hz,
            // Extras are generated once at the root folder so they are never duplicated per layer.
            includeExtras: false,
          };
          const prepared = await prepareTandokuAsync(
            req.vowel,
            req.consonant,
            layerSettings,
            req.extraVowelSources,
            req.extraConsonantSources,
            { signal },
          );
          if (!prepared || signal.cancelled) {
            post({ type: 'cancelled', jobId });
            return;
          }
          const built = await buildVoicebankUnifiedAsync({
            prepared,
            settings: layerSettings,
            language: req.language,
            format: req.format,
            includeCc: req.includeCc,
            baked: req.baked,
            options: { signal },
          });
          if (!built || signal.cancelled) {
            post({ type: 'cancelled', jobId });
            return;
          }
          const files = await built.files({ signal });
          if (!files || signal.cancelled) {
            post({ type: 'cancelled', jobId });
            return;
          }
          const packed = packagePitchSubfolderFiles(layerEntry, files, encoding);
          if (!presampBytes) {
            const hit = packed.rootMetaFiles.find(m => m.path.toLowerCase() === 'presamp.ini');
            if (hit) presampBytes = hit.bytes;
          }
          for (const f of packed.subfolderFiles) pushFile(f);

          subbanks.push({
            color: timbre ? timbre.suffix : '',
            suffix: combinedSuffix,
            toneRanges: [toneRanges[pi].range],
          });

          // Generate shared extras once at the root folder using the base timbre & middle pitch.
          if (req.settings.includeExtras && ti === 0 && pi === midPitchIdx) {
            const extras = buildExtraParts(prepared, layerSettings, req.language, new Set(), built.gain);
            extraFiles = appendExtraPartsToFiles([{ path: 'oto.ini', bytes: new Uint8Array(0) }], extras, layerSettings);
          }

          doneSteps += 1;
          post({ type: 'progress', jobId, done: doneSteps, total: totalSteps });
        }
      }

      // Root-only metadata: character.txt / character.yaml (with subbanks) / prefix.map / readme.txt / presamp.ini
      // Never written inside subfolders so OpenUtau recognizes the root voicebank folder.
      const timbreNames = timbreLayers.filter((t): t is TimbrePreset => t !== null).map(t => `${t.name}(${t.suffix})`).join(', ');
      const rootMeta = buildMultiPitchRootMetaFiles({
        name: req.settings.name,
        formatLabel: meta.label,
        encoding,
        phonemizer: meta.phonemizer,
        pitches,
        formantSummary: `Formant: ${req.settings.level}/5. Material: ${req.settings.material ?? 5 - req.settings.level}/5. Gender (formant scale): x${(req.settings.formantScale ?? 1).toFixed(2)}. Seed: ${req.settings.seed}.${timbreNames ? ` Voice colors: ${timbreNames}.` : ''}`,
        note: meta.note,
        presampBytes,
        subbanks: timbreLayers.length > 1 ? subbanks : undefined,
      });
      for (const f of rootMeta) pushFile(f);
      for (const f of extraFiles) pushFile(f);

      post({ type: 'files', jobId, files: outPayload }, transferables);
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
