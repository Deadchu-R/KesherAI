package dev.kesherai.notify;

import android.content.Context;

import androidx.core.app.NotificationManagerCompat;

import com.google.android.gms.wearable.MessageEvent;
import com.google.android.gms.wearable.Wearable;
import com.google.android.gms.wearable.WearableListenerService;

import dev.kesherai.notify.core.WearRelay;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;

/**
 * The phone's relay for the Wear OS app (MessageClient only; the rules live in {@link WearRelay}). Takes only the
 * allowlisted watch -> phone paths: an answer ({id, path}) is posted once to the computer when it matches an open
 * card's button path (the same call the notification's button makes, with this phone's key, kept Tink-encrypted by
 * {@link SecureStore}), the phone's own note for it is taken away, and the watch is told how it went ({id, status});
 * "card shown" and the notification state are remembered; "which computer?" gets the home address (never a key);
 * a relayed call ({@code /kesher/rpc}) is made only inside the watch scope.
 */
public class WearAnswerService extends WearableListenerService {
    @Override
    public void onMessageReceived(MessageEvent event) {
        String kind = event.getPath();
        if (!WearRelay.allowed(kind)) return;
        Context app = getApplicationContext();
        byte[] data = event.getData();
        if (WearRelay.SEEN.equals(kind)) {
            WearBridge.ack(app);
            // An old watch app sends no id: the hold above is all it needs.
            WearBridge.seen(app, WearRelay.parseSeenId(data));
            return;
        }
        if (WearRelay.STATE.equals(kind)) {
            Boolean allowed = WearRelay.parseState(data);
            if (allowed != null) WearBridge.state(app, allowed);
            return;
        }
        if (WearRelay.PC_ASK.equals(kind)) {
            String reply = WearRelay.addressReply(Prefs.base(app));
            if (reply != null) reply(app, event.getSourceNodeId(), WearRelay.PC_ADDRESS, reply);
            return;
        }
        if (WearRelay.RPC.equals(kind)) {
            relay(app, event.getSourceNodeId(), data);
            return;
        }
        WearRelay.Answer a = WearRelay.parseAnswer(data);
        if (a == null) return;
        boolean open = WearBridge.take(a.id, a.path);
        int http = -1;
        if (open) {
            // Runs on a background thread, as the Data Layer's callbacks do.
            // `via=watch` names the source for the computer's answers log (packages/core/src/ask-answers.ts).
            http = Http.send(app, "POST", WearRelay.withVia(a.path), "{}");
            NotificationManagerCompat.from(app).cancel("w:" + a.id, 0);
        }
        try {
            reply(app, event.getSourceNodeId(), WearBridge.ANSWERED, new JSONObject().put("id", a.id).put("status", WearRelay.answeredStatus(open, http)).toString());
        } catch (Exception ignored) {
            // Not reachable: put() only fails on a bad number.
        }
    }

    /**
     * A call the watch asks the phone to make for it ({id, method, path, text?}). Only the watch's fixed list passes
     * ({@link WearRelay#rpcPath}); anything else answers 403 without reaching the computer. The answer goes back on
     * {@code /kesher/rpc/result} as {id, status, body}; -1 means the computer could not be reached.
     */
    private static void relay(Context app, String node, byte[] data) {
        WearRelay.Rpc rpc = WearRelay.parseRpc(data);
        if (rpc == null) {
            reply(app, node, WearRelay.RPC_RESULT, WearRelay.rpcResult(WearRelay.rpcId(data), 403, ""));
            return;
        }
        String[] body = { "" };
        boolean post = "POST".equals(rpc.method);
        // Same source mark as a card's answer, for the computer's answers log.
        int status = Http.fetch(app, rpc.method, post ? WearRelay.withVia(rpc.path) : rpc.path, post ? WearRelay.rpcBody(rpc) : null, body, WearRelay.MAX_RPC_BODY);
        reply(app, node, WearRelay.RPC_RESULT, WearRelay.rpcResult(rpc.id, status, body[0]));
    }

    /** Sends one message back to the watch that asked; a watch that went away gets nothing. */
    private static void reply(Context app, String node, String path, String json) {
        try {
            Wearable.getMessageClient(app).sendMessage(node, path, json.getBytes(StandardCharsets.UTF_8));
        } catch (Exception ignored) {
            // The watch went away; nothing more to do.
        }
    }
}
