package dev.kesherai.notify.core;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

/**
 * The phone's relay rules for messages from the KesherAI Wear OS app (apps/android/wear/CONTRACT.md), kept apart from
 * Android so the wear module's JVM tests cover them: which watch -> phone paths are taken at all, how an answer is
 * read, what status goes back to the watch, and the computer address the phone hands over for direct pairing.
 * Nothing here sends, stores or logs; WearAnswerService does that.
 */
public final class WearRelay {
    private WearRelay() {}

    /** Watch -> phone: an answer ({id, path}). */
    public static final String ANSWER = "/kesher/answer";
    /** Watch -> phone: a card was shown ({id}). */
    public static final String SEEN = "/kesher/answer/seen";
    /** Watch -> phone: whether the watch app may show notifications ({notif}). */
    public static final String STATE = "/kesher/state";
    /** Watch -> phone: "which computer do I pair with?" (empty body); answered with {@link #PC_ADDRESS}. */
    public static final String PC_ASK = "/kesher/pc/ask";
    /** Phone -> watch: the computer's home address ({base}), for the watch's own pairing (never a key). */
    public static final String PC_ADDRESS = "/kesher/pc/address";

    /** The only watch -> phone paths the phone acts on; anything else is dropped. */
    private static final Set<String> ALLOWED = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(ANSWER, SEEN, STATE, PC_ASK)));

    /** Longest ask id taken from a watch (the computer's ids are far shorter). */
    static final int MAX_ID = 128;

    /**
     * Whether the phone acts on a message with this path from a watch.
     *
     * @param path - The Data Layer message path.
     * @return true only for the allowlisted watch -> phone paths.
     */
    public static boolean allowed(String path) {
        return path != null && ALLOWED.contains(path);
    }

    /** A watch's answer: the card's ask id and the one-time button path it chose. */
    public static final class Answer {
        /** The card's ask id. */
        public final String id;
        /** The button path the watch sent (still checked against the open card before it is posted). */
        public final String path;

        Answer(String id, String path) {
            this.id = id;
            this.path = path;
        }
    }

    /**
     * Reads an answer body ({id, path}, UTF-8 JSON).
     *
     * @param data - The message bytes.
     * @return The answer, or null when it is not JSON, the id is empty or too long, or the path is empty.
     */
    public static Answer parseAnswer(byte[] data) {
        JSONObject m = json(data);
        if (m == null) return null;
        String id = m.optString("id", "");
        String path = m.optString("path", "");
        if (id.isEmpty() || id.length() > MAX_ID || path.isEmpty()) return null;
        return new Answer(id, path);
    }

    /**
     * Reads the id of a "card shown" message ({id}); an old watch app sends none.
     *
     * @param data - The message bytes.
     * @return The id, or "" when there is none.
     */
    public static String parseSeenId(byte[] data) {
        JSONObject m = json(data);
        String id = m == null ? "" : m.optString("id", "");
        return id.length() > MAX_ID ? "" : id;
    }

    /**
     * Reads the watch app's notification state ({notif}).
     *
     * @param data - The message bytes.
     * @return true or false as sent, or null when the body is not a state message.
     */
    public static Boolean parseState(byte[] data) {
        JSONObject m = json(data);
        if (m == null || !m.has("notif")) return null;
        return m.optBoolean("notif", true);
    }

    /**
     * Adds `via=watch` to an answer path, so the computer's answers log can name the watch as the source.
     *
     * @param path - The card's button path.
     * @return The same path with `?via=watch` (or `&via=watch` after an existing query).
     */
    public static String withVia(String path) {
        return path + (path.contains("?") ? "&" : "?") + "via=watch";
    }

    /**
     * The status sent back to the watch ({id, status}) for one answer.
     *
     * @param open - Whether the answer matched an open card (and was taken).
     * @param http - The computer's HTTP status for the post (-1 when it could not be reached); ignored when not open.
     * @return 410 for an answer to no open card, else the computer's status (-1: not reached; the watch says "failed").
     */
    public static int answeredStatus(boolean open, int http) {
        return open ? http : 410;
    }

    /**
     * The reply to a watch's {@link #PC_ASK}: the computer's home address only (the internet link is refused for
     * pairing), without path, query or anything that is not a plain http(s) origin.
     *
     * @param base - The phone's saved home address of the computer.
     * @return The JSON body ({base}) or null when the phone has no usable address.
     */
    public static String addressReply(String base) {
        String origin = originOf(base);
        if (origin == null) return null;
        try {
            return new JSONObject().put("base", origin).toString();
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * The http(s) origin of an address (`scheme://host[:port]`).
     *
     * @param base - An address such as `http://192.168.1.5:7420/`.
     * @return The origin, or null when it is not a plain http(s) address.
     */
    public static String originOf(String base) {
        if (base == null) return null;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("^(https?://[A-Za-z0-9.\\-\\[\\]:]+)(/.*)?$").matcher(base.trim());
        if (!m.matches()) return null;
        String origin = m.group(1);
        return origin.contains("@") ? null : origin;
    }

    private static JSONObject json(byte[] data) {
        if (data == null || data.length == 0 || data.length > 16 * 1024) return null;
        try {
            return new JSONObject(new String(data, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }
}
