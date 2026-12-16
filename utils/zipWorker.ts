import JSZip from 'jszip';

export interface ZipWorkerEntry {
  path: string;
  data: ArrayBuffer | string;
  store?: boolean;
}

export interface ZipWorkerRequest {
  entries: ZipWorkerEntry[];
  level: number;
}

self.onmessage = async (e: MessageEvent<ZipWorkerRequest>) => {
  try {
    const { entries, level } = e.data;
    const zip = new JSZip();
    for (const entry of entries) {
      zip.file(entry.path, entry.data, entry.store ? { compression: 'STORE' } : undefined);
    }
    const useDeflate = level > 0;
    const buffer = await zip.generateAsync({
      type: 'arraybuffer',
      compression: useDeflate ? 'DEFLATE' : 'STORE',
      compressionOptions: useDeflate ? { level } : undefined,
    });
    (self as unknown as Worker).postMessage({ ok: true, buffer }, [buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
