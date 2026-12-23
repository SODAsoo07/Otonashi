package com.sodasoo07.otonashi;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import com.getcapacitor.BridgeActivity;

import org.json.JSONObject;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
            webView.addJavascriptInterface(new AndroidDownloadInterface(this, webView), "OtonashiAndroidDownload");
        }
    }

    private static class PendingStream {
        final String filename;
        final String location;
        final ContentResolver resolver;
        final Uri mediaUri;
        final File legacyFile;
        final BufferedOutputStream stream;

        PendingStream(String filename, String location, ContentResolver resolver, Uri mediaUri, File legacyFile, OutputStream raw) {
            this.filename = filename;
            this.location = location;
            this.resolver = resolver;
            this.mediaUri = mediaUri;
            this.legacyFile = legacyFile;
            this.stream = new BufferedOutputStream(raw, 64 * 1024);
        }

        void closeSuccess() throws Exception {
            stream.flush();
            stream.close();
            if (resolver != null && mediaUri != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.Downloads.IS_PENDING, 0);
                resolver.update(mediaUri, done, null, null);
            }
        }

        void abort() {
            try {
                stream.close();
            } catch (Exception ignored) {
            }
            if (resolver != null && mediaUri != null) {
                try {
                    resolver.delete(mediaUri, null, null);
                } catch (Exception ignored) {
                }
            }
            if (legacyFile != null && legacyFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                legacyFile.delete();
            }
        }
    }

    private static class AndroidDownloadInterface {
        private final Context context;
        private final WebView webView;
        private final Handler mainHandler = new Handler(Looper.getMainLooper());
        private final Map<String, PendingStream> pendingStreams = new ConcurrentHashMap<>();

        AndroidDownloadInterface(Context context, WebView webView) {
            this.context = context.getApplicationContext();
            this.webView = webView;
        }

        @JavascriptInterface
        public void saveBase64File(final String filename, final String mimeType, final String base64Data) {
            new Thread(() -> {
                String safeName = sanitizeFilename(filename);
                try {
                    String safeMime = sanitizeMime(mimeType);
                    byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                    String savedLocation = writeToDownloads(safeName, safeMime, bytes);
                    showToast("Saved: " + savedLocation);
                    emitResult(true, safeName, savedLocation, null);
                } catch (Exception e) {
                    String err = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                    showToast("Export failed: " + err);
                    emitResult(false, safeName, null, err);
                }
            }).start();
        }

        @JavascriptInterface
        public String beginChunkedSave(final String filename, final String mimeType) {
            try {
                String safeName = sanitizeFilename(filename);
                String safeMime = sanitizeMime(mimeType);
                String id = UUID.randomUUID().toString();
                PendingStream pending = openDownloadStream(safeName, safeMime);
                pendingStreams.put(id, pending);
                return id;
            } catch (Exception e) {
                String err = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                showToast("Export failed: " + err);
                emitResult(false, sanitizeFilename(filename), null, err);
                return "";
            }
        }

        @JavascriptInterface
        public boolean appendChunk(final String id, final String base64Chunk) {
            PendingStream pending = pendingStreams.get(id);
            if (pending == null) {
                return false;
            }
            try {
                byte[] chunk = Base64.decode(base64Chunk, Base64.DEFAULT);
                synchronized (pending) {
                    pending.stream.write(chunk);
                }
                return true;
            } catch (Exception e) {
                pendingStreams.remove(id);
                pending.abort();
                String err = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                showToast("Export failed: " + err);
                emitResult(false, pending.filename, null, err);
                return false;
            }
        }

        @JavascriptInterface
        public boolean finishChunkedSave(final String id) {
            PendingStream pending = pendingStreams.remove(id);
            if (pending == null) {
                return false;
            }
            try {
                synchronized (pending) {
                    pending.closeSuccess();
                }
                showToast("Saved: " + pending.location);
                emitResult(true, pending.filename, pending.location, null);
                return true;
            } catch (Exception e) {
                pending.abort();
                String err = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                showToast("Export failed: " + err);
                emitResult(false, pending.filename, null, err);
                return false;
            }
        }

        @JavascriptInterface
        public void cancelChunkedSave(final String id) {
            PendingStream pending = pendingStreams.remove(id);
            if (pending != null) {
                synchronized (pending) {
                    pending.abort();
                }
            }
        }

        private PendingStream openDownloadStream(String filename, String mimeType) throws Exception {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = context.getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
                values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/OTONASHI");
                values.put(MediaStore.Downloads.IS_PENDING, 1);

                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) {
                    throw new IllegalStateException("Could not create MediaStore entry");
                }
                OutputStream out = resolver.openOutputStream(uri);
                if (out == null) {
                    resolver.delete(uri, null, null);
                    throw new IllegalStateException("Could not open output stream");
                }
                return new PendingStream(filename, "Downloads/OTONASHI/" + filename, resolver, uri, null, out);
            } else {
                File dir = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                        "OTONASHI"
                );
                if (!dir.exists() && !dir.mkdirs()) {
                    dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                }
                if (dir == null) {
                    throw new IllegalStateException("Download directory unavailable");
                }
                File outFile = new File(dir, filename);
                return new PendingStream(filename, outFile.getAbsolutePath(), null, null, outFile, new FileOutputStream(outFile));
            }
        }

        private String writeToDownloads(String filename, String mimeType, byte[] bytes) throws Exception {
            PendingStream pending = openDownloadStream(filename, mimeType);
            try {
                pending.stream.write(bytes);
                pending.closeSuccess();
                return pending.location;
            } catch (Exception e) {
                pending.abort();
                throw e;
            }
        }

        private String sanitizeMime(String mimeType) {
            return (mimeType != null && !mimeType.trim().isEmpty())
                    ? mimeType.trim()
                    : "application/octet-stream";
        }

        private String sanitizeFilename(String raw) {
            if (raw == null || raw.trim().isEmpty()) {
                return "otonashi_export.bin";
            }
            String cleaned = raw.trim().replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
            while (cleaned.startsWith(".")) {
                cleaned = cleaned.substring(1);
            }
            return cleaned.isEmpty() ? "otonashi_export.bin" : cleaned;
        }

        private void showToast(final String message) {
            mainHandler.post(() -> Toast.makeText(context, message, Toast.LENGTH_SHORT).show());
        }

        private void emitResult(boolean ok, String filename, String location, String error) {
            try {
                JSONObject detail = new JSONObject();
                detail.put("ok", ok);
                detail.put("filename", filename);
                if (location != null) detail.put("location", location);
                if (error != null) detail.put("error", error);
                final String js = "window.dispatchEvent(new CustomEvent('otonashi-android-download',{detail:" + detail.toString() + "}));";
                mainHandler.post(() -> {
                    try {
                        webView.evaluateJavascript(js, null);
                    } catch (Exception ignored) {
                    }
                });
            } catch (Exception ignored) {
            }
        }
    }
}
