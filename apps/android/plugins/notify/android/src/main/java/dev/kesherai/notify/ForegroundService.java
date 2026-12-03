package dev.kesherai.notify;

import android.app.Notification;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import java.util.Locale;

/**
 * The phone's live status in the OS while the app is in the background: one quiet notification says that
 * approvals and finished work arrive as notes, and Android keeps the process at foreground priority, so the
 * computer's notes ("Waiting for you", "Work finished") show at once instead of waiting for the phone's
 * battery rules. The open app shows this status itself, so NotifyPlugin starts this on pause and stops it
 * on resume; when the live connection already holds the app, it does not run at all.
 *
 * Android may refuse a foreground service (the phone's rules, a missing permission, an old version): then
 * nothing runs here and the notes arrive through the live connection or UnifiedPush exactly as before.
 * Nothing in this class may crash the app.
 */
public class ForegroundService extends Service {

    /** Its notification id: free of the summaries (7421, 7422) and of the live connection (7422). */
    static final int ID = 7423;

    /**
     * The app went to the background: hold the live status so the approval and completion notes below reach
     * the screen at once. Never throws: when Android refuses the service, it is noted and ignored.
     *
     * @param c The app's context.
     */
    static void start(Context c) {
        try {
            ContextCompat.startForegroundService(c, new Intent(c, ForegroundService.class));
        } catch (Throwable t) {
            Crashes.note(c, "ForegroundService.start", t);
        }
    }

    /**
     * The app is open again: it shows the status itself, so the service's notification goes. Never throws.
     *
     * @param c The app's context.
     */
    static void stop(Context c) {
        try {
            c.stopService(new Intent(c, ForegroundService.class));
        } catch (Throwable t) {
            Crashes.note(c, "ForegroundService.stop", t);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Android can refuse a foreground service (the phone's rules, a missing permission): then the notes
        // arrive through UnifiedPush or the live connection, but the app must never close over it.
        try {
            Notes.channels(this);
            Notification n = note();
            if (Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
            else startForeground(ID, n);
        } catch (Throwable t) {
            Crashes.note(this, "ForegroundService.startForeground", t);
            stopSelf();
            return START_NOT_STICKY;
        }
        // Not sticky on purpose: this status belongs to one background stretch. If the OS kills it, the next
        // pause starts it again and nothing is lost (the notes go through their own paths anyway).
        return START_NOT_STICKY;
    }

    /**
     * One quiet line on the connection channel, so it can be hidden together with the connection's own note.
     * It says whether the computer is reachable right now: that is what decides if an approval can arrive.
     */
    private Notification note() {
        boolean he = "iw".equals(Locale.getDefault().getLanguage()) || "he".equals(Locale.getDefault().getLanguage());
        boolean there = LiveService.connected && !Prefs.base(this).isEmpty();
        return new NotificationCompat.Builder(this, Notes.CONNECTION)
            .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
            .setContentTitle(he ? "KesherAI פעיל ברקע" : "KesherAI is live in the background")
            .setContentText(there
                ? (he ? "המחשב מחובר: אישורים וסיומי עבודה יגיעו לכאן" : "The computer is here: approvals and finished work arrive as notes")
                : (he ? "ממתין למחשב: אישורים וסיומי עבודה יגיעו כהתראה" : "Waiting for the computer: approvals and finished work arrive as notes"))
            .setOngoing(false)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(Notes.open(this, "#/settings/notifications", ID))
            .build();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
