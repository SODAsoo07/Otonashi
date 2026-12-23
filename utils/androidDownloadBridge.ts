interface OtonashiAndroidDownloadBridge {
  saveBase64File: (filename: string, mimeType: string, base64Data: string) => void;
}

declare global {
  interface Window {
    OtonashiAndroidDownload?: OtonashiAndroidDownloadBridge;
  }
}

const blobToBase64Payload = (blob: Blob): Promise<{ mimeType: string; base64: string }> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx < 0) {
        reject(new Error('Invalid data URL'));
        return;
      }
      resolve({
        mimeType: blob.type || 'application/octet-stream',
        base64: result.slice(commaIdx + 1),
      });
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read blob'));
    reader.readAsDataURL(blob);
  });

/**
 * Intercepts `<a download>` blob/data clicks inside the Android Capacitor WebView
 * and forwards them to the native MediaStore Downloads bridge. No-op on web/desktop.
 */
export function installAndroidDownloadBridge(): void {
  if (typeof window === 'undefined' || !window.OtonashiAndroidDownload) {
    return;
  }

  const bridge = window.OtonashiAndroidDownload;
  const blobRegistry = new Map<string, Blob>();
  const origCreateObjectURL = URL.createObjectURL.bind(URL);
  const origRevokeObjectURL = URL.revokeObjectURL.bind(URL);

  URL.createObjectURL = ((obj: Blob | MediaSource) => {
    const url = origCreateObjectURL(obj);
    if (obj instanceof Blob) {
      blobRegistry.set(url, obj);
    }
    return url;
  }) as typeof URL.createObjectURL;

  URL.revokeObjectURL = ((url: string) => {
    window.setTimeout(() => {
      blobRegistry.delete(url);
      origRevokeObjectURL(url);
    }, 10_000);
  }) as typeof URL.revokeObjectURL;

  const origAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function patchedAnchorClick(this: HTMLAnchorElement) {
    const href = this.getAttribute('href') || this.href || '';
    const filename = this.download;

    if (filename && (href.startsWith('blob:') || href.startsWith('data:'))) {
      void (async () => {
        try {
          if (href.startsWith('data:')) {
            const commaIdx = href.indexOf(',');
            const header = commaIdx >= 0 ? href.slice(5, commaIdx) : '';
            const mimeType = header.split(';')[0] || 'application/octet-stream';
            const isBase64 = header.includes(';base64');
            const payload = commaIdx >= 0 ? href.slice(commaIdx + 1) : '';
            const base64 = isBase64 ? payload : btoa(unescape(encodeURIComponent(decodeURIComponent(payload))));
            bridge.saveBase64File(filename, mimeType, base64);
            return;
          }

          const blob = blobRegistry.get(href) ?? (await (await fetch(href)).blob());
          const { mimeType, base64 } = await blobToBase64Payload(blob);
          bridge.saveBase64File(filename, mimeType, base64);
        } catch (err) {
          console.error('[OtonashiAndroidDownload] Failed to export file:', err);
        }
      })();
      return;
    }

    return origAnchorClick.call(this);
  };
}
