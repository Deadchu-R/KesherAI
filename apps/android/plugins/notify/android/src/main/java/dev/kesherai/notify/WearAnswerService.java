package dev.kesherai.notify;

import android.content.Context;

import androidx.core.app.NotificationManagerCompat;

import com.google.android.gms.wearable.MessageEvent;
import com.google.android.gms.wearable.Wearable;
import com.google.android.gms.wearable.WearableListenerService;

import dev.kesherai.notify.core.WearRpcRules;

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
        if (WearBridge.RPC.equals(event.getPath())) {
            relay(app, event);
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

    /**
     * A call the watch asks the phone to make for it ({id, method, path, body?}). Only the watch scope passes
     * ({@link WearRpcRules}); anything else answers 403 without reaching the computer. The answer goes back on
     * {@code /kesher/rpc/result} as {id, status, body}; -1 means the computer could not be reached.
     */
    private static void relay(Context app, MessageEvent event) {
        String id = "";
        int status;
        String[] body = { "" };
        try {
            JSONObject m = new JSONObject(new String(event.getData(), StandardCharsets.UTF_8));
            id = m.optString("id");
            String method = m.optString("method", "GET");
            String path = WearRpcRules.allowed(method, m.optString("path"));
            if (path == null) {
                status = 403;
            } else {
                // Same source mark as a card's answer, for the computer's answers log.
                if ("POST".equals(method)) path += "?via=watch";
                status = Http.fetch(app, method, path, "POST".equals(method) ? "{}" : null, body);
            }
        } catch (Exception e) {
            status = 400;
        }
        try {
            byte[] reply = new JSONObject().put("id", id).put("status", status).put("body", body[0] == null ? "" : body[0])
                .toString().getBytes(StandardCharsets.UTF_8);
            Wearable.getMessageClient(app).sendMessage(event.getSourceNodeId(), WearBridge.RPC_RESULT, reply);
        } catch (Exception ignored) {
            // The watch went away; nothing more to do.
        }
    }
}
