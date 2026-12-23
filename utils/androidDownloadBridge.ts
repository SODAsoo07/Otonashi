interface OtonashiAndroidDownloadBridge {
  saveBase64File: (filename: string, mimeType: string, base64Data: string) => void;
  beginChunkedSave?: (filename: string, mimeType: string) => string;
  appendChunk?: (id: string, base64Chunk: string) => boolean;
  finishChunkedSave?: (id: string) => boolean;
  cancelChunkedSave?: (id: string) => void;
}

export interface AndroidDownloadEventDetail {
  ok: boolean;
  filename: string;
  location?: string;
  error?: string;
}

declare global {
  interface Window {
    OtonashiAndroidDownload?: OtonashiAndroidDownloadBridge;
  }
}

const CHUNK_BYTES = 256 * 1024;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, i + step);
    let piece = '';
    for (let j = 0; j < slice.length; j++) {
      piece += String.fromCharCode(slice[j]);
    }
    binary += piece;
  }
  return btoa(binary);
}

function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function dispatchDownloadEvent(detail: AndroidDownloadEventDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<AndroidDownloadEventDetail>('otonashi-android-download', { detail }));
}

const blobToBase64Payload = async (blob: Blob): Promise<{ mimeType: string; base64: string }> => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return {
    mimeType: blob.type || 'application/octet-stream',
    base64: bytesToBase64(bytes),
  };
};

async function saveBlobViaBridge(
  bridge: OtonashiAndroidDownloadBridge,
  filename: string,
  blob: Blob,
): Promise<void> {
  const mimeType = blob.type || 'application/octet-stream';
  const canChunk =
    typeof bridge.beginChunkedSave === 'function' &&
    typeof bridge.appendChunk === 'function' &&
    typeof bridge.finishChunkedSave === 'function';

  if (canChunk) {
    const streamId = bridge.beginChunkedSave!(filename, mimeType);
    if (!streamId) {
      throw new Error('Failed to start Android download stream');
    }
    try {
      for (let offset = 0; offset < blob.size; offset += CHUNK_BYTES) {
        const chunkBlob = blob.slice(offset, offset + CHUNK_BYTES);
        const chunkBytes = new Uint8Array(await chunkBlob.arrayBuffer());
        const ok = bridge.appendChunk!(streamId, bytesToBase64(chunkBytes));
        if (!ok) {
          throw new Error('Failed to write Android download chunk');
        }
        // Yield briefly on large archives so the UI stays responsive.
        if (offset > 0 && offset % (CHUNK_BYTES * 8) === 0) {
          await new Promise(resolve => window.setTimeout(resolve, 0));
        }
      }
      if (!bridge.finishChunkedSave!(streamId)) {
        throw new Error('Failed to finalize Android download');
      }
      return;
    } catch (err) {
      try {
        bridge.cancelChunkedSave?.(streamId);
      } catch {
        // Ignore cleanup failure.
      }
      throw err;
    }
  }

  const { base64 } = await blobToBase64Payload(blob);
  bridge.saveBase64File(filename, mimeType, base64);
}

/**
 * Intercepts `<a download>` blob/data clicks inside the Android Capacitor WebView
 * and streams them to the native MediaStore Downloads bridge in chunks to avoid OOM
 * on large multi-pitch/timbre voicebank ZIPs. No-op on web/desktop.
 */
export function installAndroidDownloadBridge(): void {
  if (typeof window === 'undefined' || !window.OtonashiAndroidDownload) {
    return;
  }

  const bridge = window.OtonashiAndroidDownload;
  const blobRegistry = new Map<string, Blob>();
  const activeSaves = new Set<string>();
  const pendingRevokes = new Set<string>();
  const origCreateObjectURL = URL.createObjectURL.bind(URL);
  const origRevokeObjectURL = URL.revokeObjectURL.bind(URL);

  const releaseUrl = (url: string) => {
    blobRegistry.delete(url);
    pendingRevokes.delete(url);
    origRevokeObjectURL(url);
  };

  URL.createObjectURL = ((obj: Blob | MediaSource) => {
    const url = origCreateObjectURL(obj);
    if (obj instanceof Blob) {
      blobRegistry.set(url, obj);
    }
    return url;
  }) as typeof URL.createObjectURL;

  URL.revokeObjectURL = ((url: string) => {
    if (activeSaves.has(url)) {
      pendingRevokes.add(url);
      return;
    }
    releaseUrl(url);
  }) as typeof URL.revokeObjectURL;

  const origAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function patchedAnchorClick(this: HTMLAnchorElement) {
    const href = this.getAttribute('href') || this.href || '';
    const filename = this.download;

    if (filename && (href.startsWith('blob:') || href.startsWith('data:'))) {
      const isBlob = href.startsWith('blob:');
      if (isBlob) activeSaves.add(href);

      void (async () => {
        try {
          if (href.startsWith('data:')) {
            const commaIdx = href.indexOf(',');
            const header = commaIdx >= 0 ? href.slice(5, commaIdx) : '';
            const mimeType = header.split(';')[0] || 'application/octet-stream';
            const isBase64 = header.includes(';base64');
            const payload = commaIdx >= 0 ? href.slice(commaIdx + 1) : '';
            const base64 = isBase64 ? payload : utf8ToBase64(decodeURIComponent(payload));
            bridge.saveBase64File(filename, mimeType, base64);
            return;
          }

          const blob = blobRegistry.get(href) ?? (await (await fetch(href)).blob());
          await saveBlobViaBridge(bridge, filename, blob);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error('[OtonashiAndroidDownload] Failed to export file:', err);
          dispatchDownloadEvent({ ok: false, filename, error: message });
        } finally {
          if (isBlob) {
            activeSaves.delete(href);
            if (pendingRevokes.has(href)) {
              releaseUrl(href);
            } else {
              blobRegistry.delete(href);
            }
          }
        }
      })();
      return;
    }

    return origAnchorClick.call(this);
  };
}
