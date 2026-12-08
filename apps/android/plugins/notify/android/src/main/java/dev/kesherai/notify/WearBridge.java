package dev.kesherai.notify;

import android.content.Context;

import com.google.android.gms.wearable.Wearable;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * The phone's side of the Wear OS app (apps/android/wear): passes an ask's card (the computer builds it, watch-card.ts)
 * to the watch over the Wearable Data Layer, and keeps which one-time answer paths each open card allowed, so only an
 * answer to a card that was really sent (and not yet answered) is posted to the computer (by {@link WearAnswerService}).
 * Nothing is polled: the watch is only woken by a message from here.
 */
final class WearBridge {
    private WearBridge() {}

    static final String CARD = "/kesher/approval";
    static final String CLEAR = "/kesher/approval/clear";
    static final String ANSWER = "/kesher/answer";
    static final String ANSWERED = "/kesher/answered";
    /** The status line for the watch's Tile and complication (phone -> watch, one JSON object; CONTRACT.md). */
    static final String STATUS = "/kesher/status";

    /** The answer paths each open card (by ask id) allows. */
    private static final Map<String, Set<String>> open = new ConcurrentHashMap<>();
    /** The watch app's "card shown" message ({id}); it proves the app is alive and showing cards. */
    static final String SEEN = "/kesher/answer/seen";
    /** How long an acknowledged card keeps the watch app trusted (24 h); same rule as watch-card.ts. */
    private static final long ACK_TTL_MS = 24L * 60 * 60 * 1000;

    /** Remembers that the watch app showed a card just now. */
    static void ack(Context c) {
        Prefs.of(c).edit().putLong("wearAck", System.currentTimeMillis()).apply();
    }

    /**
     * Whether the app's card replaces the bridged notification for one ask (so the phone's note is local only).
     * Everything else bridges to the watch. Mirrors cardReplacesBridge in packages/core/src/watch-card.ts.
     *
     * @param hasCard - The notification carries a watch card.
     */
    static boolean cardReplacesBridge(Context c, boolean hasCard) {
        long age = System.currentTimeMillis() - Prefs.of(c).getLong("wearAck", 0);
        return hasCard && Prefs.of(c).getLong("wearAck", 0) > 0 && age >= 0 && age <= ACK_TTL_MS;
    }

    /**
     * Sends a card to every connected watch, and remembers its paths.
     *
     * @param c - The app context.
     * @param card - The computer's card (JSON, see watch-card.ts).
     */
    static void card(Context c, JSONObject card) {
        String id = card.optString("id");
        JSONArray buttons = card.optJSONArray("buttons");
        if (id.isEmpty() || buttons == null) return;
        Set<String> paths = Collections.synchronizedSet(new HashSet<>());
        for (int i = 0; i < buttons.length(); i++) {
            JSONObject b = buttons.optJSONObject(i);
            if (b != null && ActionReceiver.allowedPath(b.optString("path"))) paths.add(b.optString("path"));
        }
        if (paths.isEmpty()) return;
        open.put(id, paths);
        send(c, CARD, card.toString().getBytes(StandardCharsets.UTF_8));
    }

    /**
     * Passes the computer's status line (counts, the next schedule change and the words already written) to the watch.
     * The watch checks the shape itself; nothing here is shown or kept on the phone.
     *
     * @param c - The app context.
     * @param status - The computer's status object (shared/watch-status.ts, `watchStatusMessage`).
     */
    static void status(Context c, JSONObject status) {
        if (status == null || status.optInt("v") != 1) return;
        send(c, STATUS, status.toString().getBytes(StandardCharsets.UTF_8));
    }

    /** Removes an ask's card from the watch (answered or ended elsewhere). */
    static void clear(Context c, String id) {
        open.remove(id);
        send(c, CLEAR, ("{\"id\":" + JSONObject.quote(id) + "}").getBytes(StandardCharsets.UTF_8));
    }

    /**
     * Takes an answer from a watch: true once for a path of an open card, then the card is closed.
     *
     * @param id - The card's ask.
     * @param path - The path the watch sent.
     */
    static boolean take(String id, String path) {
        Set<String> paths = open.get(id);
        if (paths == null || !paths.contains(path) || !ActionReceiver.allowedPath(path)) return false;
        open.remove(id);
        return true;
    }

    /** Sends one message to every connected watch. */
    static void send(Context c, String path, byte[] data) {
        Wearable.getNodeClient(c).getConnectedNodes().addOnSuccessListener(nodes -> {
            for (com.google.android.gms.wearable.Node n : nodes) Wearable.getMessageClient(c).sendMessage(n.getId(), path, data);
        });
    }
}
