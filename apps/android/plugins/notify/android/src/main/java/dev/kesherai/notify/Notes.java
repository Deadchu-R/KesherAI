package dev.kesherai.notify;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.service.notification.StatusBarNotification;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import dev.kesherai.notify.core.WearRelay;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;

/**
 * Shows KesherAI's notifications the way phone apps do (docs/RESEARCH_LOG.md, 2026-11-11):
 * one channel per kind (each can be muted in Android's settings), one notification per chat that is
 * updated rather than stacked, grouped under KesherAI, removed when the chat was answered elsewhere,
 * Approve/Deny that work only on an unlocked phone, and a tap that opens the chat itself.
 */
public final class Notes {
    // Channel ids end in "-2": Android never lets an app raise an existing channel's importance, and Wear OS bridges
    // only importance DEFAULT or higher, so the old ids (below) are deleted and these are created fresh.
    static final String WAITING = "kesher-waiting-2";
    static final String DONE = "kesher-finished-2";
    static final String DOWNLOADS = "kesher-downloads";
    static final String CONNECTION = "kesher-connection";
    /** The Gemini research loop's notes ("🔬 מחקר: …"): their own channel, icon, colour and group. */
    static final String RESEARCH = "kesher-research-2";
    /** The autonomy loop's notes ("🧩 קוד: …": PRs waiting for Roee, a release): their own channel. */
    static final String CODE = "kesher-code-2";
    private static final String[] OLD_CHANNELS = { "kesher-waiting", "kesher-finished", "kesher-research", "kesher-code" };
    static final String GROUP = "dev.kesherai.NOTES";
    static final String RESEARCH_GROUP = "research";
    /** The research notes' accent colour (teal, unlike the app's other notes). */
    static final int RESEARCH_COLOR = 0xFF14B8A6;
    private static final int RESEARCH_SUMMARY_ID = 7422;
    static final String EXTRA_PATH = "kesherPath";
    private static final int SUMMARY_ID = 7421;

    /** Whether the app is open in front (then only "waiting" pops up; the open app shows the rest itself). */
    static volatile boolean foreground;

    private Notes() {}

    private static boolean hebrew() {
        String l = Locale.getDefault().getLanguage();
        return "iw".equals(l) || "he".equals(l);
    }

    private static String t(String he, String en) {
        return hebrew() ? he : en;
    }

    /**
     * KesherAI's own status-bar icon (ic_stat_kesher, from scripts/brand-icons.mjs), or Android's chat icon when the
     * app was built without it.
     */
    static int brandIcon(Context c) {
        int id = c.getResources().getIdentifier("ic_stat_kesher", "drawable", c.getPackageName());
        return id != 0 ? id : android.R.drawable.stat_notify_chat;
    }

    /** Creates the channels once (Android keeps the user's choices for each). */
    static void channels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        for (String old : OLD_CHANNELS) nm.deleteNotificationChannel(old);
        NotificationChannel w = new NotificationChannel(WAITING, t("מחכה לך", "Waiting for you"), NotificationManager.IMPORTANCE_HIGH);
        w.setDescription(t("סוכן מחכה לאישור או לתשובה שלך", "An agent waits for your approval or answer"));
        nm.createNotificationChannel(w);
        NotificationChannel d = new NotificationChannel(DONE, t("עבודה הסתיימה", "Work finished"), NotificationManager.IMPORTANCE_DEFAULT);
        d.setDescription(t("שיחה או משימה ארוכה הסתיימה", "A long chat or task finished"));
        nm.createNotificationChannel(d);
        NotificationChannel dl = new NotificationChannel(DOWNLOADS, t("הורדות", "Downloads"), NotificationManager.IMPORTANCE_LOW);
        nm.createNotificationChannel(dl);
        NotificationChannel r = new NotificationChannel(RESEARCH, t("מחקרים", "Research"), NotificationManager.IMPORTANCE_DEFAULT);
        r.setDescription(t("מחקרי Gemini: בקשות שמחכות, דוח שהגיע, מחקר מתוזמן שלא ענה", "Gemini research: prompts waiting, a report arrived, a scheduled research that hasn't answered"));
        r.enableLights(true);
        r.setLightColor(RESEARCH_COLOR);
        nm.createNotificationChannel(r);
        NotificationChannel code = new NotificationChannel(CODE, t("קוד", "Code"), NotificationManager.IMPORTANCE_DEFAULT);
        code.setDescription(t("עבודת הסוכנים: בקשות מיזוג שמחכות לך, גרסה שיצאה", "Agent work: pull requests waiting for you, a release"));
        nm.createNotificationChannel(code);
        NotificationChannel con = new NotificationChannel(CONNECTION, t("חיבור למחשב", "Connection to the computer"), NotificationManager.IMPORTANCE_MIN);
        con.setDescription(t("ההודעה הקבועה שמחזיקה את החיבור הישיר; אפשר להסתיר אותה", "The fixed notification that keeps the direct connection; you can hide it"));
        con.setShowBadge(false);
        nm.createNotificationChannel(con);
    }

    /** A tap that opens KesherAI on a page (#/c/… for a chat). */
    static PendingIntent open(Context c, String path, int code) {
        Intent i = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (i == null) i = new Intent();
        i.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (path != null) i.putExtra(EXTRA_PATH, path);
        return PendingIntent.getActivity(c, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /**
     * Handles one message from the computer: {t: show|clear|status, id, ch, title, body, path, actions, pg}.
     * pg {v, max}: a running task's progress (Antigravity on the PC): Android's own bar, updated quietly in place
     * under the same id (max 0 = going, length unknown); the next note without pg (the freed-slot one) replaces it.
     */
    static void handle(Context c, JSONObject m) {
        String id = m.optString("id", "kesher");
        // The watch's status line: silent, nothing to show on the phone (needs no notification permission either).
        if ("status".equals(m.optString("t"))) {
            WearBridge.status(c, m.optJSONObject("status"));
            return;
        }
        if ("clear".equals(m.optString("t"))) {
            // Only the "waiting" one: a "finished" note for the same chat may already have replaced it.
            NotificationManagerCompat.from(c).cancel("w:" + id, 0);
            WearBridge.clear(c, id);
            summary(c);
            return;
        }
        String ch = m.optString("ch", "done");
        if (foreground && !"waiting".equals(ch)) return;
        String probe = m.optString("probe", "");
        if (!NotificationManagerCompat.from(c).areNotificationsEnabled()) {
            // "Send test notification": the computer asks what happened to its test, so say it was not shown and why.
            if (!probe.isEmpty()) WearBridge.probe(c, probe, false, false, "none");
            return;
        }
        channels(c);
        boolean research = "research".equals(ch);
        String channel = "waiting".equals(ch) ? WAITING : "downloads".equals(ch) ? DOWNLOADS : research ? RESEARCH : "code".equals(ch) ? CODE : DONE;
        String path = m.has("path") ? m.optString("path") : null;
        int code = id.hashCode();
        JSONObject pg = m.optJSONObject("pg");
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, channel)
            .setSmallIcon("downloads".equals(ch) ? android.R.drawable.stat_sys_download_done : brandIcon(c))
            .setContentTitle(m.optString("title", "KesherAI"))
            // An ask's question line alone when there is one: what a collapsed note and a paired watch show first.
            .setContentText(m.has("q") ? m.optString("q") : m.optString("body", ""))
            .setStyle(new NotificationCompat.BigTextStyle().bigText(m.optString("body", "")))
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setGroup(research ? RESEARCH_GROUP : GROUP)
            .setCategory("waiting".equals(ch) ? NotificationCompat.CATEGORY_REMINDER : NotificationCompat.CATEGORY_STATUS)
            .setPriority("waiting".equals(ch) ? NotificationCompat.PRIORITY_HIGH : "downloads".equals(ch) ? NotificationCompat.PRIORITY_LOW : NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(open(c, path, code));
        if (research) {
            int icon = c.getResources().getIdentifier("kesher_ic_research", "drawable", c.getPackageName());
            b.setSmallIcon(icon != 0 ? icon : brandIcon(c)).setColor(RESEARCH_COLOR);
        }
        if (pg != null) {
            int max = Math.max(0, pg.optInt("max", 0));
            int v = Math.max(0, Math.min(pg.optInt("v", 0), max));
            // Quiet updates: no sound or pop-up for each step; it stays until the end note replaces it.
            b.setProgress(max, v, max == 0).setOnlyAlertOnce(true).setAutoCancel(false).setSilent(true)
                .setSmallIcon(android.R.drawable.stat_sys_upload);
        }
        JSONArray actions = m.optJSONArray("actions");
        // A paired Wear OS watch shows the buttons listed here instead of the phone's (docs/research/gemini/
        // gemini-2026-11-30-approvals-from-a-wear-os-watch.md): one tap inline, except an Approve the computer kept
        // off the watch (a high-risk ask: "watch": false), which becomes "Open on phone".
        // Wear OS stops bridging an app's notes once the same app is installed on the watch; a bridge tag opts a note back in.
        // A note whose ask also goes to the watch app as a card gets the card tag instead: the watch app leaves it out
        // of bridging (BridgingManager, Notices.bridging in apps/android/wear) while it can show cards, so the ask shows
        // there once. The dismissal id makes a swipe on either side take the bridged copy away on the other.
        boolean hasCard = m.optJSONObject("wear") != null;
        NotificationCompat.WearableExtender wear = new NotificationCompat.WearableExtender()
            .setBridgeTag(hasCard ? WearRelay.CARD_BRIDGE_TAG : "kesher:" + channel)
            .setDismissalId("kesher:" + id);
        boolean phoneOnly = false;
        if (actions != null) {
            for (int k = 0; k < actions.length() && k < 3; k++) {
                JSONObject a = actions.optJSONObject(k);
                if (a == null) continue;
                Intent i = new Intent(c, ActionReceiver.class)
                    .putExtra(ActionReceiver.EXTRA_POST, a.optString("path"))
                    .putExtra(ActionReceiver.EXTRA_TAG, "w:" + id);
                PendingIntent pi = PendingIntent.getBroadcast(c, code * 4 + k + 1, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
                String label = a.optString("label");
                String shown = "Approve".equals(label) ? t("אשר", "Approve") : "Deny".equals(label) ? t("דחה", "Deny") : label;
                // Approving from a locked phone in someone else's hand must not be possible (Android 12+).
                b.addAction(new NotificationCompat.Action.Builder(0, shown, pi).setAuthenticationRequired(true).build());
                if (a.optBoolean("watch", true)) {
                    wear.addAction(new NotificationCompat.Action.Builder(0, shown, pi)
                        .extend(new NotificationCompat.Action.WearableExtender().setHintDisplayActionInline(true))
                        .build());
                } else {
                    phoneOnly = true;
                }
            }
            if (phoneOnly) {
                // The chat opens on the phone, where its card shows the whole step (and asks for the phone's unlock).
                wear.addAction(new NotificationCompat.Action.Builder(0, t("פתח בטלפון", "Open on phone"), open(c, path, code * 4))
                    .extend(new NotificationCompat.Action.WearableExtender().setHintLaunchesActivity(true))
                    .build());
            }
            // The buttons' one-time codes stop working after ttl: the note (and the watch's copy) goes with them.
            long ttl = m.optLong("ttl", 0);
            if (ttl > 0) b.setTimeoutAfter(ttl);
        }
        // Bridged to the watch, unless the watch app showed a card in the last 24 h: then its card replaces this
        // note there (for this ask only). Every other note (finished, research, code) always bridges.
        boolean cardRoute = WearBridge.cardReplacesBridge(c, hasCard);
        if (cardRoute) b.setLocalOnly(true);
        else b.extend(wear);
        NotificationManagerCompat nm = NotificationManagerCompat.from(c);
        try {
            if ("waiting".equals(ch)) {
                nm.notify("w:" + id, 0, b.build());
                // The Wear OS app's card for the same ask (watch-card.ts), when the computer sent one.
                JSONObject wearCard = m.optJSONObject("wear");
                if (wearCard != null) WearBridge.card(c, wearCard);
            } else if (research) {
                nm.notify("r:" + id, 0, b.build());
                researchSummary(c);
                return;
            } else {
                // Finished replaces the chat's "waiting" note: one notification per chat.
                nm.cancel("w:" + id, 0);
                nm.notify("n:" + id, 0, b.build());
            }
        } catch (SecurityException e) {
            if (!probe.isEmpty()) WearBridge.probe(c, probe, false, false, "none");
            return;
        }
        // The computer's "Send test notification": report what this phone did (posted or not, bridged or card route).
        if (!probe.isEmpty()) WearBridge.probe(c, probe, channelOn(c, channel), true, cardRoute ? "card" : "bridge");
        summary(c);
    }

    /** Whether the user left a channel on (a channel muted in Android's settings shows nothing, on the phone or a watch). */
    static boolean channelOn(Context c, String channel) {
        if (Build.VERSION.SDK_INT < 26) return true;
        NotificationChannel ch = c.getSystemService(NotificationManager.class).getNotificationChannel(channel);
        return ch == null || ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    /**
     * A short, quiet note in place of a pressed ask (a late tap: "Already answered", or the computer was not reached),
     * so a paired watch, where the phone's toast is not seen, shows the outcome too. It goes away by itself.
     *
     * @param tag The ask's notification tag ("w:" + id); the note gets its own ("b:" + tag), so a new ask is never hidden.
     * @param text The outcome, in the phone's language.
     */
    static void brief(Context c, String tag, String text) {
        if (!NotificationManagerCompat.from(c).areNotificationsEnabled()) return;
        channels(c);
        try {
            NotificationManagerCompat.from(c).notify("b:" + tag, 0, new NotificationCompat.Builder(c, DONE)
                .setSmallIcon(brandIcon(c))
                .setContentTitle("KesherAI")
                .setContentText(text)
                .setSilent(true)
                .setAutoCancel(true)
                .setTimeoutAfter(8000)
                .build());
        } catch (SecurityException e) {
            // no permission: the toast on the phone is all
        }
    }

    /** Removes everything shown for one chat (the app opened it). */
    static void cancel(Context c, String id) {
        NotificationManagerCompat nm = NotificationManagerCompat.from(c);
        nm.cancel("w:" + id, 0);
        nm.cancel("n:" + id, 0);
        nm.cancel("r:" + id, 0);
        summary(c);
    }

    /** With two or more research notes, one "מחקרים" summary groups them (their own group); with fewer, none. */
    static void researchSummary(Context c) {
        if (Build.VERSION.SDK_INT < 24) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        int count = 0;
        for (StatusBarNotification s : nm.getActiveNotifications()) {
            if (s.getId() == 0 && s.getTag() != null && s.getTag().startsWith("r:")) count++;
        }
        if (count < 2) {
            nm.cancel(RESEARCH_SUMMARY_ID);
            return;
        }
        int icon = c.getResources().getIdentifier("kesher_ic_research", "drawable", c.getPackageName());
        try {
            NotificationManagerCompat.from(c).notify(RESEARCH_SUMMARY_ID, new NotificationCompat.Builder(c, RESEARCH)
                .setSmallIcon(icon != 0 ? icon : brandIcon(c))
                .setColor(RESEARCH_COLOR)
                .setContentTitle(t("🔬 מחקרים", "🔬 Research"))
                .setContentText(t(count + " עדכוני מחקר", count + " research updates"))
                .setGroup(RESEARCH_GROUP)
                .setGroupSummary(true)
                .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
                .setAutoCancel(true)
                .setContentIntent(open(c, "#/task-inbox?research", RESEARCH_SUMMARY_ID))
                .build());
        } catch (SecurityException e) {
            // no permission: nothing to group
        }
    }

    /** With two or more notes, one KesherAI summary groups them; with fewer, none. */
    static void summary(Context c) {
        if (Build.VERSION.SDK_INT < 24) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        int count = 0;
        for (StatusBarNotification s : nm.getActiveNotifications()) {
            if (s.getId() == 0 && s.getTag() != null && (s.getTag().startsWith("w:") || s.getTag().startsWith("n:"))) count++;
        }
        if (count < 2) {
            nm.cancel(SUMMARY_ID);
            return;
        }
        try {
            NotificationManagerCompat.from(c).notify(SUMMARY_ID, new NotificationCompat.Builder(c, DONE)
                .setSmallIcon(brandIcon(c))
                .setContentTitle("KesherAI")
                .setContentText(t(count + " עדכונים", count + " updates"))
                .setGroup(GROUP)
                .setGroupSummary(true)
                .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
                .setAutoCancel(true)
                .setContentIntent(open(c, "#/inbox", SUMMARY_ID))
                .build());
        } catch (SecurityException e) {
            // no permission: nothing to group
        }
    }
}
