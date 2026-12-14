package dev.kesherai.share;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Receives "Share → KesherAI": copies the shared files into the app's cache,
 * keeps the text and the files for the page to take, and opens the app.
 */
public class ShareActivity extends Activity {
    /** Files larger than this are left out (the computer gets each file over the network). */
    private static final long MAX_BYTES = 50L * 1024 * 1024;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Intent in = getIntent();
        String action = in.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)
                && !Intent.ACTION_PROCESS_TEXT.equals(action)) {
            finish();
            return;
        }
        new Thread(() -> {
            if (receive(in)) runOnUiThread(this::openApp);
            else runOnUiThread(this::finish);
        }, "kesher-share").start();
    }

    private boolean receive(Intent in) {
        try {
            JSONObject shared = new JSONObject();
            CharSequence extraText = in.getCharSequenceExtra(Intent.EXTRA_TEXT);
            String text = extraText == null ? null : extraText.toString();
            // Text chosen in another app's selection menu goes to the Text Helper.
            if (Intent.ACTION_PROCESS_TEXT.equals(in.getAction())) {
                CharSequence chosen = in.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT);
                if (chosen != null) text = chosen.toString();
                shared.put("action", "text");
            }
            String subject = in.getStringExtra(Intent.EXTRA_SUBJECT);
            if (subject != null) shared.put("subject", subject);
            ArrayList<Uri> uris = new ArrayList<>();
            if (Intent.ACTION_SEND_MULTIPLE.equals(in.getAction())) {
                ArrayList<Uri> list = in.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (list != null) uris.addAll(list);
            } else {
                Uri one = in.getParcelableExtra(Intent.EXTRA_STREAM);
                if (one != null) uris.add(one);
            }
            ClipData clip = in.getClipData();
            if (clip != null && !Intent.ACTION_PROCESS_TEXT.equals(in.getAction())) {
                boolean useClipUris = uris.isEmpty();
                for (int i = 0; i < clip.getItemCount(); i++) {
                    ClipData.Item item = clip.getItemAt(i);
                    Uri uri = item.getUri();
                    if (useClipUris && uri != null && !uris.contains(uri)) uris.add(uri);
                    if (text == null && item.getText() != null) text = item.getText().toString();
                }
            }
            if (text != null) shared.put("text", text);
            JSONArray files = new JSONArray();
            File dir = new File(getCacheDir(), "shared");
            dir.mkdirs();
            for (Uri uri : uris) {
                JSONObject f = copy(uri, dir);
                if (f != null) files.put(f);
                if (files.length() >= 10) break;
            }
            if (files.length() == 0 && (text == null || text.isEmpty())
                    && (subject == null || subject.isEmpty())) return false;
            shared.put("files", files);
            KesherSharePlugin.keep(this, shared);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private void openApp() {
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (open != null) {
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            open.putExtra("kesher_shared", true);
            startActivity(open);
        }
        finish();
    }

    private JSONObject copy(Uri uri, File dir) {
        if (uri == null || !"content".equals(uri.getScheme())) return null;
        String name = "shared";
        long size = -1;
        try (Cursor c = getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int s = c.getColumnIndex(OpenableColumns.SIZE);
                if (n >= 0 && c.getString(n) != null) name = c.getString(n);
                if (s >= 0 && !c.isNull(s)) size = c.getLong(s);
            }
        } catch (Exception ignored) {
            // keep the defaults
        }
        if (size > MAX_BYTES) return null;
        String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");
        File out = new File(dir, UUID.randomUUID().toString().substring(0, 8) + "-" + safe);
        long total = 0;
        try (InputStream is = getContentResolver().openInputStream(uri); OutputStream os = new FileOutputStream(out)) {
            if (is == null) { os.close(); out.delete(); return null; }
            byte[] buf = new byte[64 * 1024];
            int r;
            while ((r = is.read(buf)) > 0) {
                total += r;
                if (total > MAX_BYTES) { os.close(); out.delete(); return null; }
                os.write(buf, 0, r);
            }
            JSONObject f = new JSONObject();
            f.put("path", out.getAbsolutePath());
            f.put("name", safe);
            String mime = getContentResolver().getType(uri);
            f.put("mime", mime != null ? mime : "application/octet-stream");
            f.put("size", total);
            return f;
        } catch (Exception e) {
            out.delete();
            return null;
        }
    }
}
