package dev.kesherai.notify;

import android.app.Notification;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayDeque;

/**
 * Lets the phone's Translate block read the notifications other apps post, only while the owner has switched
 * KesherAI on in Android's "Notification access" screen. Privacy by design: the last few are kept in memory only
 * (never written to disk, never sent anywhere, gone when the app's process ends), each cut short; KesherAI's own,
 * ongoing ones, group summaries and silent ones are skipped.
 */
public class OtherNotes extends NotificationListenerService {
    /** Most notifications kept, and the characters kept of each text. */
    static final int KEEP = 10;
    static final int CHARS = 400;
    private static final ArrayDeque<JSONObject> LAST = new ArrayDeque<>();

    /** The Gemini app's package: the only app whose title is told to the computer. */
    static final String GEMINI = "com.google.android.apps.bard";
    /** Notifications closer together than this tell the computer once. */
    static final long GEMINI_WINDOW_MS = 60_000L;
    private static long geminiAt = 0;
    /** Set by the plugin while the page is alive: gets the title only. */
    static volatile java.util.function.Consumer<String> onGeminiTitle;

    /** Whether a Gemini title may be told now (the setting is on, and none was told in the last minute). */
    static boolean geminiDue(boolean on, long now) {
        if (!on || now - geminiAt < GEMINI_WINDOW_MS) return false;
        geminiAt = now;
        return true;
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        try {
            if (sbn != null && GEMINI.equals(sbn.getPackageName()) && Prefs.of(this).getBoolean("geminiTitle", false)) {
                // Title only, never the text; nothing is logged or kept.
                Notification g = sbn.getNotification();
                CharSequence gt = g == null ? null : g.extras.getCharSequence(Notification.EXTRA_TITLE);
                java.util.function.Consumer<String> to = onGeminiTitle;
                if (gt != null && !gt.toString().trim().isEmpty() && to != null && geminiDue(true, System.currentTimeMillis())) to.accept(cut(gt));
            }
            if (sbn == null || getPackageName().equals(sbn.getPackageName())) return;
            Notification n = sbn.getNotification();
            if (n == null || (n.flags & (Notification.FLAG_ONGOING_EVENT | Notification.FLAG_GROUP_SUMMARY)) != 0) return;
            CharSequence title = n.extras.getCharSequence(Notification.EXTRA_TITLE);
            CharSequence text = n.extras.getCharSequence(Notification.EXTRA_TEXT);
            if ((title == null || title.toString().trim().isEmpty()) && (text == null || text.toString().trim().isEmpty())) return;
            JSONObject o = new JSONObject();
            o.put("app", label(sbn.getPackageName()));
            o.put("title", cut(title));
            o.put("body", cut(text));
            o.put("at", sbn.getPostTime());
            synchronized (LAST) {
                LAST.addLast(o);
                while (LAST.size() > KEEP) LAST.removeFirst();
            }
        } catch (Exception e) {
            // one odd notification must not stop the listener
        }
    }

    private String label(String pkg) {
        try {
            PackageManager pm = getPackageManager();
            ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
            return cut(pm.getApplicationLabel(ai));
        } catch (Exception e) {
            return pkg;
        }
    }

    private static String cut(CharSequence s) {
        if (s == null) return "";
        String t = s.toString().replaceAll("\\s+", " ").trim();
        return t.length() > CHARS ? t.substring(0, CHARS) : t;
    }

    /** The kept notifications, newest first, as JSON objects { app, title, body, at }. */
    static JSONArray list() {
        JSONArray out = new JSONArray();
        synchronized (LAST) {
            java.util.Iterator<JSONObject> it = LAST.descendingIterator();
            while (it.hasNext()) out.put(it.next());
        }
        return out;
    }

    /** Forgets everything kept. */
    static void clear() {
        synchronized (LAST) {
            LAST.clear();
        }
    }
}
