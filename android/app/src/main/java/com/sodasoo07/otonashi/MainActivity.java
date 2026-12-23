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

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
            webView.addJavascriptInterface(new AndroidDownloadInterface(this), "OtonashiAndroidDownload");
        }
    }

    private static class AndroidDownloadInterface {
        private final Context context;
        private final Handler mainHandler = new Handler(Looper.getMainLooper());

        AndroidDownloadInterface(Context context) {
            this.context = context.getApplicationContext();
        }

        @JavascriptInterface
        public void saveBase64File(final String filename, final String mimeType, final String base64Data) {
            new Thread(() -> {
                try {
                    String safeName = sanitizeFilename(filename);
                    String safeMime = (mimeType != null && !mimeType.trim().isEmpty())
                            ? mimeType.trim()
                            : "application/octet-stream";
                    byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);

                    String savedLocation = writeToDownloads(safeName, safeMime, bytes);
                    showToast("Saved: " + savedLocation);
                } catch (Exception e) {
                    showToast("Export failed: " + e.getMessage());
                }
            }).start();
        }

        private String writeToDownloads(String filename, String mimeType, byte[] bytes) throws Exception {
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
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) {
                        throw new IllegalStateException("Could not open output stream");
                    }
                    out.write(bytes);
                    out.flush();
                } finally {
                    values.clear();
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    resolver.update(uri, values, null, null);
                }
                return "Downloads/OTONASHI/" + filename;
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
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                    fos.flush();
                }
                return outFile.getAbsolutePath();
            }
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
    }
}
