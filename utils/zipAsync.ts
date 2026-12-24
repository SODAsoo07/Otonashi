import JSZip from 'jszip';
import type { ZipWorkerEntry } from './zipWorker';

export interface ZipFileInput {
  path: string;
  data: ArrayBuffer | Uint8Array | string;
  store?: boolean;
}

export interface BuildZipOptions {
  /** Compression level 0 (STORE) to 9. Defaults to 2 on mobile, 6 on desktop. */
  level?: number;
  /** MIME type of the returned Blob. */
  mimeType?: string;
}

const isCompactMobileViewport = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;

/**
 * Returns an owned copy of `data` as a standalone ArrayBuffer so transferring it
 * to a Web Worker never detaches caller-held buffers (e.g. cached icon bytes)
 * and keeps main-thread fallback inputs intact if the worker errors after postMessage.
 */
const toCopiedArrayBuffer = (data: ArrayBuffer | Uint8Array): ArrayBuffer => {
  if (data instanceof ArrayBuffer) return data.slice(0);
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy.buffer;
};

/**
 * Builds a ZIP Blob off the main thread in a short-lived Web Worker using Transferable buffers.
 * Automatically falls back to main-thread JSZip if Web Workers are unavailable.
 */
export async function buildZipBlobAsync(files: ZipFileInput[], options: BuildZipOptions = {}): Promise<Blob> {
  const level = options.level ?? (isCompactMobileViewport() ? 2 : 6);
  const mimeType = options.mimeType ?? 'application/zip';

  if (typeof Worker !== 'undefined') {
    try {
      const worker = new Worker(new URL('./zipWorker.ts', import.meta.url), { type: 'module' });
      try {
        const entries: ZipWorkerEntry[] = [];
        const transferables: Transferable[] = [];

        for (const f of files) {
          if (typeof f.data === 'string') {
            entries.push({ path: f.path, data: f.data, store: f.store });
          } else {
            const ab = toCopiedArrayBuffer(f.data);
            transferables.push(ab);
            entries.push({ path: f.path, data: ab, store: f.store });
          }
        }

        const resultBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
          worker.onmessage = (ev: MessageEvent<{ ok: boolean; buffer?: ArrayBuffer; error?: string }>) => {
            if (ev.data?.ok && ev.data.buffer) resolve(ev.data.buffer);
            else reject(new Error(ev.data?.error || 'ZIP worker failed'));
          };
          worker.onerror = err => reject(err.error ?? new Error(err.message || 'ZIP worker error'));
          worker.postMessage({ entries, level }, transferables);
        });

        return new Blob([resultBuffer], { type: mimeType });
      } finally {
        worker.terminate();
      }
    } catch (workerErr) {
      console.warn('ZIP worker unavailable, falling back to main thread', workerErr);
    }
  }

  const zip = new JSZip();
  for (const f of files) {
    zip.file(f.path, f.data, f.store ? { compression: 'STORE' } : undefined);
  }
  const useDeflate = level > 0;
  return await zip.generateAsync({
    type: 'blob',
    compression: useDeflate ? 'DEFLATE' : 'STORE',
    compressionOptions: useDeflate ? { level } : undefined,
  });
}
