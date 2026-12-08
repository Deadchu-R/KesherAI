package dev.kesherai.notify;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.widget.Toast;

import androidx.core.app.NotificationManagerCompat;

/**
 * A notification's button (an ask: Approve / Deny, Run / Not now, an ask_user option): posts its one-time code to the
 * computer, then removes the notification. The buttons need the phone unlocked (Notes sets setAuthenticationRequired).
 * A tap from a paired watch comes here too (the watch's buttons run on the phone): when it did not go through, a short
 * note says why, since the watch does not see the phone's toast.
 */
public class ActionReceiver extends BroadcastReceiver {
    static final String EXTRA_POST = "post";
    static final String EXTRA_TAG = "tag";

    /** Whether a path is one of the computer's one-time ask addresses (ask-note.ts; the same set watch-card.ts allows). */
    static boolean allowedPath(String path) {
        return path != null && path.matches("^/?api/(quick-approve/[\\w-]{32}\\?d=(allow|deny)|quick-(run|cancel|answer|install|stop)/[\\w-]{32})$");
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String path = intent.getStringExtra(EXTRA_POST);
        String tag = intent.getStringExtra(EXTRA_TAG);
        // Only the computer's one-time ask addresses (ask-note.ts on the computer).
        if (path == null || !allowedPath(path)) return;
        PendingResult done = goAsync();
        Context app = context.getApplicationContext();
        new Thread(() -> {
            // An explicit JSON body: a bodyless POST goes out as a form post, which the computer once refused (415).
            int status = Http.send(app, "POST", path, "{}");
            if (tag != null) NotificationManagerCompat.from(app).cancel(tag, 0);
            new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
                boolean he = "iw".equals(java.util.Locale.getDefault().getLanguage()) || "he".equals(java.util.Locale.getDefault().getLanguage());
                String text = status >= 200 && status < 300 ? (he ? "נשלח למחשב" : "Sent to the computer")
                    // A second tap, or one after it was answered elsewhere (or after 15 minutes).
                    : status == 410 ? (he ? "כבר נענה" : "Already answered")
                    : (he ? "לא הצלחתי להגיע למחשב" : "Could not reach the computer");
                Toast.makeText(app, text, Toast.LENGTH_SHORT).show();
                if (tag != null && (status < 200 || status >= 300)) Notes.brief(app, tag, text);
                done.finish();
            });
        }, "kesher-action").start();
    }
}
