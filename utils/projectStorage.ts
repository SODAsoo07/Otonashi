import JSZip from 'jszip';
import type { UIConfig } from '../types';
import type { EasyRecipe } from '../components/easy/recipe';
import type { ParsedOtoEntry } from '../packages/engine-renderer/src/voicebank/otoParser';

export interface EasyPackageState {
  includeSampleWav?: boolean;
  iconFilename?: string;
  iconBase64?: string;
}

export const MAX_ICON_BASE64_LENGTH = 512 * 1024;

export type ProjectTabId = 'editor' | 'generator' | 'consonant' | 'sim' | 'vocoder' | 'timbre';
export type ProjectAppMode = 'easy' | 'advanced' | 'oto';

export interface AdvancedTabHandle<T = Record<string, unknown>> {
  /** Returns serializable tab state if modified from defaults, or null if untouched. */
  exportState: () => T | null;
  /** Restores saved state, or resets to defaults when null/undefined. */
  importState: (state: T | null | undefined) => void;
}

export interface AdvancedTabsProjectState {
  editor?: Record<string, unknown>;
  generator?: Record<string, unknown>;
  consonant?: Record<string, unknown>;
  sim?: Record<string, unknown>;
  vocoder?: Record<string, unknown>;
}

export interface LegacyProjectFileData {
  id: string;
  name: string;
  data: string;
}

export interface LegacySerializedProjectData {
  version: string;
  timestamp?: number;
  files: LegacyProjectFileData[];
  ui?: UIConfig;
  activeFileId?: string | null;
  activeTab?: ProjectTabId;
  fileCounter?: number;
  appMode?: ProjectAppMode;
  easyRecipe?: EasyRecipe;
  easyPackage?: EasyPackageState;
  otoOverrides?: Record<string, ParsedOtoEntry>;
  advancedTabs?: AdvancedTabsProjectState;
}

export interface PackedProjectFileData {
  id: string;
  name: string;
  path: string;
}

export interface PackedSerializedProjectData {
  version: string;
  format: 'otz';
  timestamp?: number;
  files: PackedProjectFileData[];
  ui?: UIConfig;
  activeFileId?: string | null;
  activeTab?: ProjectTabId;
  fileCounter?: number;
  appMode?: ProjectAppMode;
  easyRecipe?: EasyRecipe;
  easyPackage?: EasyPackageState;
  otoOverrides?: Record<string, ParsedOtoEntry>;
  advancedTabs?: AdvancedTabsProjectState;
}

export interface IncrementalAutosaveRecord {
  kind: 'incremental-v2';
  manifest: PackedSerializedProjectData;
  audioKeys: Record<string, string>;
}

export type AutosavePayload = string | Blob | ArrayBuffer | IncrementalAutosaveRecord;

export const isIncrementalAutosave = (raw: unknown): raw is IncrementalAutosaveRecord =>
  isPlainObject(raw) && raw.kind === 'incremental-v2' && isPlainObject(raw.manifest) && isPlainObject(raw.audioKeys);

export const PROJECT_VERSION = '1.8';
export const AUTOSAVE_KEY = 'otonashi_autosave_v1';
export const AUTOSAVE_DB = 'otonashi_autosave_db';
export const AUTOSAVE_DB_VERSION = 2;
export const AUTOSAVE_STORE = 'sessions';
export const AUTOSAVE_AUDIO_STORE = 'audio_blobs';
export const AUTOSAVE_RECORD_ID = 'latest';
export const AUTOSAVE_INTERVAL_MS = 10000;
export const AUTOSAVE_OTZ_PREFIX = 'OTZB64:';
export const MAX_LOCALSTORAGE_AUTOSAVE_BYTES = 3 * 1024 * 1024;

export const MAX_UPLOAD_FILES = 50;
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_TOTAL_UPLOAD_BYTES = 500 * 1024 * 1024;
export const MAX_PROJECT_BYTES = 500 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 1000;
export const MAX_ZIP_ENTRY_BYTES = 150 * 1024 * 1024;
export const MAX_ZIP_TOTAL_BYTES = 700 * 1024 * 1024;
export const MAX_MANIFEST_BYTES = 20 * 1024 * 1024;

export class ProjectStorageError extends Error {
  code:
    | 'PROJECT_TOO_LARGE'
    | 'TOO_MANY_ENTRIES'
    | 'ENTRY_TOO_LARGE'
    | 'TOTAL_UNCOMPRESSED_TOO_LARGE'
    | 'INVALID_MANIFEST'
    | 'INVALID_LEGACY_PROJECT'
    | 'INVALID_AUDIO_PAYLOAD';

  constructor(code: ProjectStorageError['code'], message: string) {
    super(message);
    this.name = 'ProjectStorageError';
    this.code = code;
  }
}

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const clampNumber = (n: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, n));

const isHexColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#(?:[0-9a-fA-F]{3}){1,2}$/.test(value);

const isLengthUnit = (value: unknown, min: number, max: number): value is string => {
  if (typeof value !== 'string') return false;
  const matched = value.match(/^(\d+(?:\.\d+)?)rem$/);
  if (!matched) return false;
  const parsed = Number(matched[1]);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max;
};

export const sanitizeUiConfig = (ui: unknown): UIConfig | undefined => {
  if (!isPlainObject(ui)) return undefined;
  const rawWidth = typeof ui.sidebarWidth === 'number' && Number.isFinite(ui.sidebarWidth)
    ? Math.round(ui.sidebarWidth)
    : 256;
  return {
    primaryColor: isHexColor(ui.primaryColor) ? ui.primaryColor : '#209ad6',
    accentColor: isHexColor(ui.accentColor) ? ui.accentColor : '#ec4899',
    bgColor: isHexColor(ui.bgColor) ? ui.bgColor : '#f8f8f6',
    panelRadius: isLengthUnit(ui.panelRadius, 0.25, 4) ? ui.panelRadius : '1.5rem',
    headerHeight: isLengthUnit(ui.headerHeight, 2.5, 6) ? ui.headerHeight : '3.5rem',
    sidebarWidth: clampNumber(rawWidth, 200, 600),
  };
};

export const sanitizeAdvancedTabsState = (raw: unknown): AdvancedTabsProjectState | undefined => {
  if (!isPlainObject(raw)) return undefined;
  const out: AdvancedTabsProjectState = {};
  const keys: ProjectTabId[] = ['editor', 'generator', 'consonant', 'sim', 'vocoder'];
  for (const key of keys) {
    const val = raw[key];
    if (isPlainObject(val) && Object.keys(val).length > 0) {
      out[key] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

export const sanitizeOtoOverrides = (raw: unknown): Record<string, ParsedOtoEntry> | undefined => {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, ParsedOtoEntry> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!key || !isPlainObject(val)) continue;
    if (typeof val.filename !== 'string' || typeof val.alias !== 'string') continue;
    if (
      typeof val.offsetMs !== 'number' || !Number.isFinite(val.offsetMs) ||
      typeof val.consonantMs !== 'number' || !Number.isFinite(val.consonantMs) ||
      typeof val.cutoffMs !== 'number' || !Number.isFinite(val.cutoffMs) ||
      typeof val.preutterMs !== 'number' || !Number.isFinite(val.preutterMs) ||
      typeof val.overlapMs !== 'number' || !Number.isFinite(val.overlapMs)
    ) {
      continue;
    }
    out[key] = {
      folder: typeof val.folder === 'string' ? val.folder : '',
      filename: val.filename,
      alias: val.alias,
      offsetMs: val.offsetMs,
      consonantMs: val.consonantMs,
      cutoffMs: val.cutoffMs,
      preutterMs: val.preutterMs,
      overlapMs: val.overlapMs,
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

export const sanitizeEasyPackage = (raw: unknown): EasyPackageState | undefined => {
  if (!isPlainObject(raw)) return undefined;
  const out: EasyPackageState = {};
  if (typeof raw.includeSampleWav === 'boolean') {
    out.includeSampleWav = raw.includeSampleWav;
  }
  if (typeof raw.iconBase64 === 'string' && raw.iconBase64.length > 0 && raw.iconBase64.length <= MAX_ICON_BASE64_LENGTH) {
    out.iconBase64 = raw.iconBase64;
    const rawName = typeof raw.iconFilename === 'string' ? raw.iconFilename.trim() : '';
    const safeName = rawName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    out.iconFilename = safeName && safeName.length <= 128 ? safeName : 'icon.png';
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

export const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    let piece = '';
    for (let j = 0; j < chunk.length; j++) piece += String.fromCharCode(chunk[j]);
    binary += piece;
  }
  return btoa(binary);
};

export const base64ToArrayBuffer = (base64: string): ArrayBuffer => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
};

/** Decodes a data:audio/...;base64,... URL directly without relying on fetch() / CSP. */
export const decodeAudioDataUrl = (dataUrl: string): ArrayBuffer => {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:audio/')) {
    throw new ProjectStorageError('INVALID_AUDIO_PAYLOAD', 'Invalid legacy audio payload');
  }
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new ProjectStorageError('INVALID_AUDIO_PAYLOAD', 'Malformed legacy audio data URL');
  }
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  if (!header.includes(';base64')) {
    throw new ProjectStorageError('INVALID_AUDIO_PAYLOAD', 'Legacy audio data URL must be base64 encoded');
  }
  return base64ToArrayBuffer(body);
};

/** Checks ZIP magic bytes (PK\x03\x04 or empty archive PK\x05\x06). */
export const isZipBuffer = (buffer: ArrayBuffer): boolean => {
  if (buffer.byteLength < 4) return false;
  const b = new Uint8Array(buffer, 0, 4);
  return b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 0x03 && b[3] === 0x04) || (b[2] === 0x05 && b[3] === 0x06));
};

/** Safe path check inside a ZIP archive (no absolute paths or traversal). */
export const isSafeZipPath = (path: unknown): path is string => {
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) return false;
  if (path.startsWith('/') || path.startsWith('\\') || path.includes('\0')) return false;
  const parts = path.split(/[\\/]/);
  return !parts.some(p => p === '..');
};

/** Sanitizes a file ID to a safe ZIP path segment so audio/<safe>.wav never collides or traverses. */
export const safeZipAudioPath = (id: string, index: number, usedPaths: Set<string>): string => {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '_') || `file_${index}`;
  let candidate = `audio/${cleaned}.wav`;
  let suffix = 1;
  while (usedPaths.has(candidate)) {
    candidate = `audio/${cleaned}_${suffix++}.wav`;
  }
  usedPaths.add(candidate);
  return candidate;
};

/**
 * Checks whether all channels in a multi-channel AudioBuffer are identical within 16-bit PCM tolerance.
 * Exits on the very first differing sample for genuine stereo audio (nanoseconds).
 */
const isDualMonoChannels = (channels: Float32Array[], frameCount: number): boolean => {
  if (channels.length <= 1) return true;
  const ch0 = channels[0];
  const eps = 1 / 65536;
  for (let c = 1; c < channels.length; c++) {
    const ch = channels[c];
    for (let i = 0; i < frameCount; i++) {
      const a = ch0[i];
      const b = ch[i];
      if (Math.abs(a - b) > eps && !(Number.isNaN(a) && Number.isNaN(b))) {
        return false;
      }
    }
  }
  return true;
};

/**
 * Encodes an AudioBuffer as 16-bit interleaved PCM WAV while preserving sampleRate and true stereo.
 * Automatically collapses identical dual-mono channels (L === R) to 1-channel mono for 50% size savings with zero quality loss.
 */
export const encodeProjectWav = (buffer: AudioBuffer): ArrayBuffer => {
  const rawChannels = Math.max(1, buffer.numberOfChannels);
  const frameCount = buffer.length;
  const channels: Float32Array[] = [];
  for (let c = 0; c < rawChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }
  const numChannels = rawChannels > 1 && isDualMonoChannels(channels, frameCount) ? 1 : rawChannels;
  const bytesPerSample = 2;
  const dataSize = frameCount * numChannels * bytesPerSample;
  const totalSize = 44 + dataSize;
  const out = new ArrayBuffer(totalSize);
  const view = new DataView(out);

  let pos = 0;
  const writeU32 = (v: number) => { view.setUint32(pos, v, true); pos += 4; };
  const writeU16 = (v: number) => { view.setUint16(pos, v, true); pos += 2; };

  writeU32(0x46464952); // 'RIFF'
  writeU32(totalSize - 8);
  writeU32(0x45564157); // 'WAVE'
  writeU32(0x20746d66); // 'fmt '
  writeU32(16);
  writeU16(1); // PCM
  writeU16(numChannels);
  writeU32(Math.round(buffer.sampleRate));
  writeU32(Math.round(buffer.sampleRate) * numChannels * bytesPerSample);
  writeU16(numChannels * bytesPerSample);
  writeU16(16);
  writeU32(0x61746164); // 'data'
  writeU32(dataSize);

  for (let i = 0; i < frameCount; i++) {
    for (let c = 0; c < numChannels; c++) {
      const raw = channels[c][i];
      const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
      const sample = (clamped < 0 ? clamped * 32768 : clamped * 32767) | 0;
      view.setInt16(pos, sample, true);
      pos += 2;
    }
  }

  return out;
};

/** Validates and parses a legacy JSON project payload (rejects unrelated JSON files). */
export const validateLegacyProjectData = (raw: unknown): LegacySerializedProjectData => {
  if (!isPlainObject(raw)) {
    throw new ProjectStorageError('INVALID_LEGACY_PROJECT', 'Legacy project must be a JSON object');
  }
  if (!Array.isArray(raw.files)) {
    throw new ProjectStorageError('INVALID_LEGACY_PROJECT', 'Missing files array in project JSON');
  }
  const hasProjectMarker =
    typeof raw.version === 'string' ||
    isPlainObject(raw.ui) ||
    isPlainObject(raw.easyRecipe);
  if (!hasProjectMarker) {
    throw new ProjectStorageError('INVALID_LEGACY_PROJECT', 'Unrecognized JSON file format');
  }
  if (raw.files.length > MAX_ZIP_ENTRIES) {
    throw new ProjectStorageError('TOO_MANY_ENTRIES', 'Too many audio files in project');
  }
  for (const item of raw.files) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.data !== 'string') {
      throw new ProjectStorageError('INVALID_LEGACY_PROJECT', 'Invalid file entry in legacy project');
    }
  }
  return raw as unknown as LegacySerializedProjectData;
};

/** Reads ONLY project.json from an .otz binary without decompressing audio entries. */
export const readPackedManifestOnly = async (
  binary: Blob | ArrayBuffer,
): Promise<{ manifest: PackedSerializedProjectData; zip: JSZip }> => {
  const zip = await JSZip.loadAsync(binary);
  const entries = Object.values(zip.files).filter(entry => !entry.dir);
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new ProjectStorageError('TOO_MANY_ENTRIES', `Archive has too many entries (${entries.length})`);
  }
  const manifestEntry = zip.file('project.json');
  if (!manifestEntry) {
    throw new ProjectStorageError('INVALID_MANIFEST', 'Missing project.json manifest');
  }
  const manifestBytes = await manifestEntry.async('uint8array');
  if (manifestBytes.byteLength > MAX_MANIFEST_BYTES) {
    throw new ProjectStorageError('ENTRY_TOO_LARGE', 'Project manifest is too large');
  }
  const manifestText = new TextDecoder('utf-8').decode(manifestBytes);
  const parsed: unknown = JSON.parse(manifestText);
  if (!isPlainObject(parsed) || parsed.format !== 'otz' || !Array.isArray(parsed.files)) {
    throw new ProjectStorageError('INVALID_MANIFEST', 'Invalid .otz project manifest');
  }
  return { manifest: parsed as unknown as PackedSerializedProjectData, zip };
};

export interface ExtractedPackedAudio {
  id: string;
  name: string;
  bytes: ArrayBuffer;
}

/**
 * Single-pass extraction of audio entries referenced by manifest.files with size-limit checks.
 * Avoids decompressing the entire archive multiple times.
 */
export const extractPackedAudioEntries = async (
  manifest: PackedSerializedProjectData,
  zip: JSZip,
): Promise<{ entries: ExtractedPackedAudio[]; missingNames: string[] }> => {
  const extracted: ExtractedPackedAudio[] = [];
  const missingNames: string[] = [];
  const seenIds = new Set<string>();
  let totalUncompressed = 0;

  for (let i = 0; i < manifest.files.length; i++) {
    const item = manifest.files[i];
    if (!isPlainObject(item)) {
      throw new ProjectStorageError('INVALID_MANIFEST', 'Invalid file record in manifest');
    }
    const rawId = typeof item.id === 'string' && item.id.trim().length > 0 ? item.id : `file_${i}`;
    let id = rawId;
    let dup = 1;
    while (seenIds.has(id)) {
      id = `${rawId}_${dup++}`;
    }
    seenIds.add(id);

    const name = typeof item.name === 'string' && item.name.trim().length > 0 ? item.name : `${id}.wav`;
    if (!isSafeZipPath(item.path)) {
      missingNames.push(name);
      continue;
    }

    const entry = zip.file(item.path);
    if (!entry || entry.dir) {
      missingNames.push(name);
      continue;
    }

    const arrayBuffer = await entry.async('arraybuffer');
    if (arrayBuffer.byteLength > MAX_ZIP_ENTRY_BYTES) {
      throw new ProjectStorageError('ENTRY_TOO_LARGE', `Audio entry "${name}" exceeds size limit`);
    }
    totalUncompressed += arrayBuffer.byteLength;
    if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) {
      throw new ProjectStorageError('TOTAL_UNCOMPRESSED_TOO_LARGE', 'Project uncompressed size exceeds limit');
    }

    extracted.push({ id, name, bytes: arrayBuffer });
  }

  return { entries: extracted, missingNames };
};

/** Opens IndexedDB (v2 with incremental audio_blobs store), runs `fn`, and always closes the DB connection cleanly. */
const withAutosaveDb = async <T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T> => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(AUTOSAVE_DB, AUTOSAVE_DB_VERSION);
    req.onupgradeneeded = () => {
      const upgraded = req.result;
      if (!upgraded.objectStoreNames.contains(AUTOSAVE_STORE)) {
        upgraded.createObjectStore(AUTOSAVE_STORE);
      }
      if (!upgraded.objectStoreNames.contains(AUTOSAVE_AUDIO_STORE)) {
        upgraded.createObjectStore(AUTOSAVE_AUDIO_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await fn(db);
  } finally {
    db.close();
  }
};

export interface IncrementalAudioInput {
  id: string;
  key: string;
  getBytes: () => ArrayBuffer;
}

export interface IncrementalAutosaveResult {
  status: 'saved' | 'aborted' | 'failed';
  reason?: 'entry_too_large' | 'quota' | 'other';
}

export interface AutosaveWriteOptions {
  isStale?: () => boolean;
}

const isQuotaError = (err: unknown): boolean => {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name;
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
};

// Serializes IDB autosave writes and clears so an earlier in-flight write can never overwrite a later discard/clear.
let autosaveOpChain: Promise<unknown> = Promise.resolve();
const enqueueAutosaveOp = <T>(op: () => Promise<T>): Promise<T> => {
  const next = autosaveOpChain.then(op, op);
  autosaveOpChain = next.then(() => undefined, () => undefined);
  return next;
};

/**
 * Incrementally writes autosave manifest + ONLY newly added/edited WAV blobs to IndexedDB.
 * Unchanged rack files are never re-encoded or rewritten, eliminating mobile GC spikes.
 */
export const writeIncrementalAutosave = async (
  manifest: PackedSerializedProjectData,
  audioInputs: IncrementalAudioInput[],
  options: AutosaveWriteOptions = {},
): Promise<IncrementalAutosaveResult> =>
  enqueueAutosaveOp(async () => {
    if (options.isStale?.()) {
      return { status: 'aborted' };
    }
    try {
      let aborted = false;
      await withAutosaveDb(
        db =>
          new Promise<void>((resolve, reject) => {
            if (options.isStale?.()) {
              aborted = true;
              resolve();
              return;
            }
            const tx = db.transaction([AUTOSAVE_STORE, AUTOSAVE_AUDIO_STORE], 'readwrite');
            const sessionStore = tx.objectStore(AUTOSAVE_STORE);
            const audioStore = tx.objectStore(AUTOSAVE_AUDIO_STORE);

            const keysReq = audioStore.getAllKeys();
            keysReq.onerror = () => {
              try { tx.abort(); } catch { /* ignore */ }
              reject(keysReq.error);
            };
            keysReq.onsuccess = () => {
              try {
                if (options.isStale?.()) {
                  aborted = true;
                  tx.abort();
                  resolve();
                  return;
                }
                const existing = new Set((keysReq.result as IDBValidKey[]).map(String));
                const desired = new Set<string>();
                const audioKeys: Record<string, string> = {};

                for (const input of audioInputs) {
                  desired.add(input.key);
                  audioKeys[input.id] = input.key;
                  if (!existing.has(input.key)) {
                    const bytes = input.getBytes();
                    if (bytes.byteLength > MAX_ZIP_ENTRY_BYTES) {
                      throw new ProjectStorageError(
                        'ENTRY_TOO_LARGE',
                        `Audio entry "${input.id}" exceeds autosave size limit`,
                      );
                    }
                    audioStore.put(bytes, input.key);
                  }
                }

                for (const oldKey of existing) {
                  if (!desired.has(oldKey)) {
                    audioStore.delete(oldKey);
                  }
                }

                const record: IncrementalAutosaveRecord = {
                  kind: 'incremental-v2',
                  manifest,
                  audioKeys,
                };
                sessionStore.put(record, AUTOSAVE_RECORD_ID);
              } catch (err) {
                try { tx.abort(); } catch { /* ignore */ }
                reject(err);
              }
            };

            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => {
              if (aborted) resolve();
              else reject(tx.error ?? new Error('IDB incremental write aborted'));
            };
          }),
      );
      if (aborted || options.isStale?.()) {
        return { status: 'aborted' };
      }
      try {
        localStorage.removeItem(AUTOSAVE_KEY);
      } catch {
        /* ignore */
      }
      return { status: 'saved' };
    } catch (err) {
      if (err instanceof ProjectStorageError && err.code === 'ENTRY_TOO_LARGE') {
        return { status: 'failed', reason: 'entry_too_large' };
      }
      if (isQuotaError(err)) {
        return { status: 'failed', reason: 'quota' };
      }
      return { status: 'failed', reason: 'other' };
    }
  });

/** Reads all audio blobs referenced by an IncrementalAutosaveRecord in a single readonly IDB transaction. */
export const readIncrementalAutosaveAudio = async (
  record: IncrementalAutosaveRecord,
): Promise<{ entries: ExtractedPackedAudio[]; missingNames: string[] }> => {
  const manifest = record.manifest;
  const manifestFiles = Array.isArray(manifest.files) ? manifest.files : [];
  const rawBlobs = await withAutosaveDb(
    db =>
      new Promise<Map<string, ArrayBuffer>>((resolve, reject) => {
        const tx = db.transaction(AUTOSAVE_AUDIO_STORE, 'readonly');
        const store = tx.objectStore(AUTOSAVE_AUDIO_STORE);
        const result = new Map<string, ArrayBuffer>();
        const uniqueKeys = new Set<string>();
        for (const item of manifestFiles) {
          const key = isPlainObject(item) && typeof item.id === 'string' ? record.audioKeys[item.id] : undefined;
          if (key) uniqueKeys.add(key);
        }
        for (const key of uniqueKeys) {
          const req = store.get(key);
          req.onsuccess = () => {
            if (req.result instanceof ArrayBuffer) {
              result.set(key, req.result);
            }
          };
        }
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('IDB audio read aborted'));
      }),
  );

  const entries: ExtractedPackedAudio[] = [];
  const missingNames: string[] = [];
  const seenIds = new Set<string>();
  let totalUncompressed = 0;

  for (let i = 0; i < manifestFiles.length; i++) {
    const item = manifestFiles[i];
    if (!isPlainObject(item)) continue;
    const rawId = typeof item.id === 'string' && item.id.trim().length > 0 ? item.id : `file_${i}`;
    let id = rawId;
    let dup = 1;
    while (seenIds.has(id)) id = `${rawId}_${dup++}`;
    seenIds.add(id);
    const name = typeof item.name === 'string' && item.name.trim().length > 0 ? item.name : `${id}.wav`;
    const key = record.audioKeys[rawId];
    const bytes = key ? rawBlobs.get(key) : undefined;
    if (!bytes) {
      missingNames.push(name);
      continue;
    }
    if (bytes.byteLength > MAX_ZIP_ENTRY_BYTES) {
      throw new ProjectStorageError('ENTRY_TOO_LARGE', `Audio entry "${name}" exceeds size limit`);
    }
    totalUncompressed += bytes.byteLength;
    if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) {
      throw new ProjectStorageError('TOTAL_UNCOMPRESSED_TOO_LARGE', 'Autosave exceeds uncompressed size limit');
    }
    entries.push({ id, name, bytes });
  }

  return { entries, missingNames };
};

export const readAutosavePayload = async (): Promise<AutosavePayload | null> => {
  try {
    const fromDb = await withAutosaveDb(
      db =>
        new Promise<AutosavePayload | null>((resolve, reject) => {
          const tx = db.transaction(AUTOSAVE_STORE, 'readonly');
          const store = tx.objectStore(AUTOSAVE_STORE);
          const req = store.get(AUTOSAVE_RECORD_ID);
          req.onsuccess = () => resolve((req.result as AutosavePayload | undefined) ?? null);
          req.onerror = () => reject(req.error);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error ?? new Error('IDB read aborted'));
        }),
    );
    if (fromDb) return fromDb;
  } catch {
    // Fall through to localStorage fallback
  }
  try {
    return localStorage.getItem(AUTOSAVE_KEY);
  } catch {
    return null;
  }
};

export const writeAutosavePayload = async (
  payload: string | Blob | ArrayBuffer,
  options: AutosaveWriteOptions = {},
): Promise<boolean> =>
  enqueueAutosaveOp(async () => {
    if (options.isStale?.()) return false;
    try {
      let aborted = false;
      await withAutosaveDb(
        db =>
          new Promise<void>((resolve, reject) => {
            if (options.isStale?.()) {
              aborted = true;
              resolve();
              return;
            }
            const tx = db.transaction(AUTOSAVE_STORE, 'readwrite');
            tx.objectStore(AUTOSAVE_STORE).put(payload, AUTOSAVE_RECORD_ID);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error ?? new Error('IDB write aborted'));
          }),
      );
      if (aborted || options.isStale?.()) return false;
      // Clean up any stale fallback copy so localStorage quota isn't wasted.
      try {
        localStorage.removeItem(AUTOSAVE_KEY);
      } catch {
        /* ignore */
      }
      return true;
    } catch {
      if (options.isStale?.()) return false;
      // Fallback to localStorage only for reasonably small payloads
      if (typeof payload === 'string') {
        if (payload.length <= MAX_LOCALSTORAGE_AUTOSAVE_BYTES) {
          localStorage.setItem(AUTOSAVE_KEY, payload);
        }
        return true;
      }
      const byteSize = payload instanceof Blob ? payload.size : payload.byteLength;
      if (byteSize > MAX_LOCALSTORAGE_AUTOSAVE_BYTES) {
        throw new ProjectStorageError('PROJECT_TOO_LARGE', 'Autosave payload too large for localStorage fallback');
      }
      const arr = payload instanceof Blob ? await payload.arrayBuffer() : payload;
      if (options.isStale?.()) return false;
      localStorage.setItem(AUTOSAVE_KEY, `${AUTOSAVE_OTZ_PREFIX}${arrayBufferToBase64(arr)}`);
      return true;
    }
  });

/** Clears autosave from both IndexedDB (manifest + audio blobs) and localStorage without ever throwing. */
export const clearAutosavePayload = async (): Promise<void> =>
  enqueueAutosaveOp(async () => {
    try {
      await withAutosaveDb(
        db =>
          new Promise<void>((resolve, reject) => {
            const stores = db.objectStoreNames.contains(AUTOSAVE_AUDIO_STORE)
              ? [AUTOSAVE_STORE, AUTOSAVE_AUDIO_STORE]
              : [AUTOSAVE_STORE];
            const tx = db.transaction(stores, 'readwrite');
            tx.objectStore(AUTOSAVE_STORE).delete(AUTOSAVE_RECORD_ID);
            if (stores.includes(AUTOSAVE_AUDIO_STORE)) {
              tx.objectStore(AUTOSAVE_AUDIO_STORE).clear();
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error ?? new Error('IDB delete aborted'));
          }),
      );
    } catch {
      /* ignore IDB failure so caller isn't trapped */
    }
    try {
      localStorage.removeItem(AUTOSAVE_KEY);
    } catch {
      /* ignore */
    }
  });

/** Triggers a safe file download with deferred Blob URL cleanup (safe for Electron & mobile WebViews). */
export const triggerBlobDownload = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
};

/** Deep equality check for JSON-serializable tab state comparison against defaults. */
export const jsonEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!jsonEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object') {
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA).filter(k => objA[k] !== undefined);
    const keysB = Object.keys(objB).filter(k => objB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(objB, k)) return false;
      if (!jsonEqual(objA[k], objB[k])) return false;
    }
    return true;
  }
  return false;
};
