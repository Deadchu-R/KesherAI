package dev.kesherai.notify;

import android.content.Context;

import androidx.core.app.NotificationManagerCompat;

import com.google.android.gms.wearable.MessageEvent;
import com.google.android.gms.wearable.Wearable;
import com.google.android.gms.wearable.WearableListenerService;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;

/**
 * An answer from the Wear OS app: {id, path}. Posts the card's one-time button path to the computer (the same call the
 * notification's button makes, through the existing approve API), takes the phone's own notification for it away, and
 * tells the watch how it went ({id, status}). An answer to a card that was not sent, or already answered, goes nowhere.
 */
public class WearAnswerService extends WearableListenerService {
    @Override
    public void onMessageReceived(MessageEvent event) {
        Context app = getApplicationContext();
        if (WearBridge.SEEN.equals(event.getPath())) {
            WearBridge.ack(app);
            try {
                WearBridge.seen(app, new JSONObject(new String(event.getData(), StandardCharsets.UTF_8)).optString("id"));
            } catch (Exception ignored) {
                // an old watch app sends no id: the hold above is all it needs
            }
            return;
        }
        if (WearBridge.STATE.equals(event.getPath())) {
            try {
                WearBridge.state(app, new JSONObject(new String(event.getData(), StandardCharsets.UTF_8)).optBoolean("notif", true));
            } catch (Exception ignored) {
                // not a state message
            }
            return;
        }
        if (!WearBridge.ANSWER.equals(event.getPath())) return;
        String id;
        String path;
        try {
            JSONObject m = new JSONObject(new String(event.getData(), StandardCharsets.UTF_8));
            id = m.optString("id");
            path = m.optString("path");
        } catch (Exception e) {
            return;
        }
        int status;
        if (!WearBridge.take(id, path)) {
            // Not an open card (answered elsewhere, expired, or never sent from here).
            status = 410;
        } else {
            // Runs on a background thread, as the Data Layer's callbacks do.
            // `via=watch` names the source for the computer's answers log (packages/core/src/ask-answers.ts).
            status = Http.send(app, "POST", path + (path.contains("?") ? "&" : "?") + "via=watch", "{}");
            NotificationManagerCompat.from(app).cancel("w:" + id, 0);
        }
        try {
            byte[] reply = new JSONObject().put("id", id).put("status", status).toString().getBytes(StandardCharsets.UTF_8);
            Wearable.getMessageClient(app).sendMessage(event.getSourceNodeId(), WearBridge.ANSWERED, reply);
        } catch (Exception ignored) {
            // The watch went away; nothing more to do.
        }
    }
}
