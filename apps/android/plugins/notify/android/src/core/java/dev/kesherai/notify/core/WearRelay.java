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
    /** Watch -> phone: a call the phone makes to the computer for the watch ({id, method, path}); see {@link #rpcPath}. */
    public static final String RPC = "/kesher/rpc";
    /** Phone -> watch: its answer ({id, status, body}). */
    public static final String RPC_RESULT = "/kesher/rpc/result";
    /** The bridge tag of a phone note whose ask also went to the watch app as a card (the watch's BridgingManager leaves it out). */
    public static final String CARD_BRIDGE_TAG = "kesher:card";
    /** The largest computer answer relayed to the watch (a Data Layer message holds about 100 KB). */
    public static final int MAX_RPC_BODY = 64 * 1024;

    /** The only watch -> phone paths the phone acts on; anything else is dropped. */
    private static final Set<String> ALLOWED = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(ANSWER, SEEN, STATE, PC_ASK, RPC)));

    private static final String RPC_ID = "[A-Za-z0-9_-]{1,80}";
    private static final java.util.regex.Pattern RPC_ANSWER = java.util.regex.Pattern.compile("^api/watch/approvals/" + RPC_ID + "/" + RPC_ID + "/(approve|deny)$");
    private static final java.util.regex.Pattern RPC_CHAT = java.util.regex.Pattern.compile("^api/watch/chats/" + RPC_ID + "$");
    private static final java.util.regex.Pattern RPC_CHAT_POST = java.util.regex.Pattern.compile("^api/watch/chats/" + RPC_ID + "/(messages|stop)$");
    private static final java.util.regex.Pattern RPC_CHAT_WRITE = java.util.regex.Pattern.compile("^api/watch/chats/" + RPC_ID + "/messages$");

    /** The longest chat message relayed from a watch (the computer refuses more too: routes/watch-chats.ts). */
    public static final int MAX_TEXT = 1000;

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

    /** A call the watch asks the phone to relay: its id (echoed in the result), method and path. */
    public static final class Rpc {
        /** The watch's own id for the call (echoed back; at most {@link #MAX_ID} characters). */
        public final String id;
        /** GET or POST. */
        public final String method;
        /** The allowlisted path to send ("api/…", no leading "/"). */
        public final String path;
        /** The chat message to write, only for {@code api/watch/chats/<id>/messages}; else null. */
        public final String text;

        Rpc(String id, String method, String path, String text) {
            this.id = id;
            this.method = method;
            this.path = path;
            this.text = text;
        }
    }

    /**
     * Which calls the watch may have the phone relay. The phone sends them with its own key, which opens much more than
     * a watch should, so only a fixed list passes: the calls a paired watch's own key opens
     * (packages/core/src/watch-tokens.ts, {@code watchScopeAllows}), the Tile's status, and the watch's chats
     * (Roee 12.12; routes/watch-chats.ts: list, one chat, write a message, stop), which only the phone's key opens.
     * The computer still refuses an Approve on a high-risk ask (routes/watch-pairing.ts), whoever sends it.
     *
     * @param method - The HTTP method the watch asked for.
     * @param path - The path, without the computer's address (a leading "/" is allowed).
     * @return The path to send ("api/…", no leading "/"), or null when the call is not allowed.
     */
    public static String rpcPath(String method, String path) {
        if (method == null || path == null) return null;
        String p = path.startsWith("/") ? path.substring(1) : path;
        // No query, fragment, dot segments or escapes: the allowed paths need none, and they could hide another path.
        if (p.isEmpty() || p.length() > 200 || p.matches(".*[?#%\\\\].*") || p.contains("..") || p.contains("//")) return null;
        if ("GET".equals(method)) return "api/watch/approvals".equals(p) || "api/watch/status".equals(p) || "api/watch/chats".equals(p) || RPC_CHAT.matcher(p).matches() ? p : null;
        if ("POST".equals(method)) return RPC_ANSWER.matcher(p).matches() || RPC_CHAT_POST.matcher(p).matches() ? p : null;
        return null;
    }

    /**
     * Reads a relay request ({id, method, path, text?}, UTF-8 JSON) and checks it against {@link #rpcPath}. A chat
     * message ({@code POST api/watch/chats/<id>/messages}) needs {@code text}: not empty after trimming and at most
     * {@link #MAX_TEXT} characters; any other call ignores it.
     *
     * @param data - The message bytes.
     * @return The call, or null when it is not JSON, the id is too long, the call is not allowed, or a chat message
     *     has no usable text.
     */
    public static Rpc parseRpc(byte[] data) {
        JSONObject m = json(data);
        if (m == null) return null;
        String id = m.optString("id", "");
        if (id.length() > MAX_ID) return null;
        String method = m.optString("method", "GET");
        String path = rpcPath(method, m.optString("path", ""));
        if (path == null) return null;
        String text = null;
        if (RPC_CHAT_WRITE.matcher(path).matches()) {
            text = m.optString("text", "").trim();
            if (text.isEmpty() || text.length() > MAX_TEXT) return null;
        }
        return new Rpc(id, method, path, text);
    }

    /**
     * The JSON body the phone posts for a relayed call: {text} for a chat message, else an empty object.
     *
     * @param rpc - A call read by {@link #parseRpc}.
     * @return The body to send.
     */
    public static String rpcBody(Rpc rpc) {
        if (rpc == null || rpc.text == null) return "{}";
        try {
            return new JSONObject().put("text", rpc.text).toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    /**
     * The id of a relay request, also when the call itself is refused (so the watch can match the 403).
     *
     * @param data - The message bytes.
     * @return The id, or "" when there is none or it is too long.
     */
    public static String rpcId(byte[] data) {
        JSONObject m = json(data);
        String id = m == null ? "" : m.optString("id", "");
        return id.length() > MAX_ID ? "" : id;
    }

    /**
     * The body sent back to the watch for one relayed call.
     *
     * @param id - The watch's id for the call.
     * @param status - The computer's status (-1 not reached, 403 refused on the phone).
     * @param body - The computer's answer text (cut to {@link #MAX_RPC_BODY} characters); null for none.
     * @return The JSON {id, status, body}.
     */
    public static String rpcResult(String id, int status, String body) {
        String b = body == null ? "" : body.length() > MAX_RPC_BODY ? body.substring(0, MAX_RPC_BODY) : body;
        try {
            return new JSONObject().put("id", id == null ? "" : id).put("status", status).put("body", b).toString();
        } catch (Exception e) {
            return "{}";
        }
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
