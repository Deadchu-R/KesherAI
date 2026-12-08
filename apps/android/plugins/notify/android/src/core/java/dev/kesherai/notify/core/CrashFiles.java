package dev.kesherai.notify.core;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * The phone app's crash files and its loop guard, in plain Java (no Android imports) so the wear module's JVM tests
 * run them (apps/android/wear/src/test/kotlin/dev/kesherai/notify). A crash file holds only the error and its stack:
 * nothing the person wrote, no keys or addresses. Files stay in the app's private files folder and are never sent.
 */
public final class CrashFiles {
    private CrashFiles() {}

    /** How many crash files are kept (the newest). */
    public static final int KEEP = 3;
    /** The longest text kept of one crash, and read back. */
    public static final int MAX_CHARS = 16_000;
    /** Restarts of the screen allowed within {@link #WINDOW_MS} before the app is let to close. */
    public static final int MAX_RECOVERIES = 2;
    public static final long WINDOW_MS = 5 * 60_000L;

    /** Writes crash-&lt;at&gt;.txt into {@code dir} and deletes all but the newest {@link #KEEP}. */
    public static File write(File dir, long at, String text) throws IOException {
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no crash folder");
        String body = text.length() > MAX_CHARS ? text.substring(0, MAX_CHARS) : text;
        File f = new File(dir, "crash-" + at + ".txt");
        try (OutputStream out = new FileOutputStream(f)) {
            out.write(body.getBytes(StandardCharsets.UTF_8));
        }
        File[] all = list(dir);
        for (int i = KEEP; i < all.length; i++) {
            if (!all[i].delete()) all[i].deleteOnExit();
        }
        return f;
    }

    /** The crash files in {@code dir}, newest first (empty when there is none). */
    public static File[] list(File dir) {
        File[] all = dir.listFiles((d, name) -> name.startsWith("crash-") && name.endsWith(".txt"));
        if (all == null) return new File[0];
        Arrays.sort(all, (x, y) -> Long.compare(time(y), time(x)));
        return all;
    }

    /** The time in a crash file's name (0 when the name is not one of ours). */
    public static long time(File f) {
        String n = f.getName();
        try {
            return Long.parseLong(n.substring(6, n.length() - 4));
        } catch (RuntimeException e) {
            return 0;
        }
    }

    /** The text of one crash file, at most {@link #MAX_CHARS} bytes of it. */
    public static String read(File f) throws IOException {
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0 && data.size() < MAX_CHARS) data.write(buf, 0, n);
        }
        return new String(data.toByteArray(), StandardCharsets.UTF_8);
    }

    /**
     * The loop guard for restarting the screen after a plugin's error: the new count within the window that began at
     * {@code first}, or -1 when one more restart would pass {@link #MAX_RECOVERIES} (then the app closes as usual).
     */
    public static int allowRecovery(long first, int count, long now) {
        int next = now - first < WINDOW_MS ? count + 1 : 1;
        return next > MAX_RECOVERIES ? -1 : next;
    }
}
