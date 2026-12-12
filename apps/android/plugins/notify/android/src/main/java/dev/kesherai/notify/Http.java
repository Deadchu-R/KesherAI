package dev.kesherai.notify;

import android.content.Context;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Small requests from the phone to the computer, with this phone's own key. */
final class Http {
    private Http() {}

    /**
     * Sends one request (on the calling thread; never the main thread).
     *
     * @return The status, or -1 when the computer could not be reached.
     */
    static int send(Context c, String method, String path, String json) {
        return call(c, method, path, json, null);
    }

    /**
     * The same, keeping the answer's text (up to {@link #MAX_BODY} bytes) in {@code body[0]}, for the watch's relayed calls.
     *
     * @return The status, or -1 when the computer could not be reached.
     */
    static int fetch(Context c, String method, String path, String json, String[] body) {
        return call(c, method, path, json, body);
    }

    /** The largest answer relayed to the watch (a Data Layer message holds about 100 KB). */
    static final int MAX_BODY = 64 * 1024;

    private static int call(Context c, String method, String path, String json, String[] body) {
        // At home the home address, away the internet link: whichever answers.
        for (String base : Prefs.bases(c)) {
            int status = sendTo(c, base, method, path, json, body);
            if (status != -1) return status;
        }
        return -1;
    }

    private static String read(HttpURLConnection h, int status) {
        try (InputStream in = status < 400 ? h.getInputStream() : h.getErrorStream()) {
            if (in == null) return "";
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0 && out.size() < MAX_BODY) out.write(buf, 0, Math.min(n, MAX_BODY - out.size()));
            return out.toString("UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    private static int sendTo(Context c, String base, String method, String path, String json, String[] body) {
        HttpURLConnection h = null;
        try {
            h = (HttpURLConnection) new URL(base.replaceAll("/+$", "") + "/" + path.replaceAll("^/+", "")).openConnection();
            h.setRequestMethod(method);
            h.setConnectTimeout(10000);
            h.setReadTimeout(15000);
            h.setInstanceFollowRedirects(false);
            String key = Prefs.key(c);
            if (!key.isEmpty()) h.setRequestProperty("Authorization", "Bearer " + key);
            if (json != null) {
                h.setDoOutput(true);
                h.setRequestProperty("Content-Type", "application/json");
                try (OutputStream o = h.getOutputStream()) {
                    o.write(json.getBytes(StandardCharsets.UTF_8));
                }
            }
            int status = h.getResponseCode();
            if (body != null) body[0] = read(h, status);
            return status;
        } catch (Exception e) {
            return -1;
        } finally {
            if (h != null) h.disconnect();
        }
    }

    /** The same, on a background thread. */
    static void later(Context c, String method, String path, String json) {
        Context app = c.getApplicationContext();
        new Thread(() -> send(app, method, path, json), "kesher-http").start();
    }
}
