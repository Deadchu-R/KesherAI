package dev.kesherai.notify.core;

import java.util.regex.Pattern;

/**
 * Which requests the watch may have the phone relay to the computer ({@code /kesher/rpc}). The phone sends them with
 * its own key, which opens much more than a watch should, so only the watch scope is let through: the same three
 * calls a paired watch's own key opens (packages/core/src/watch-tokens.ts, {@code watchScopeAllows}) plus the Tile's
 * status. Everything else is refused on the phone and never reaches the computer.
 *
 * <p>Pure Java (no Android imports), so the wear module's JVM tests cover it.
 */
public final class WearRpcRules {
    private WearRpcRules() {}

    private static final String ID = "[A-Za-z0-9_-]{1,80}";
    private static final Pattern ANSWER = Pattern.compile("^api/watch/approvals/" + ID + "/" + ID + "/(approve|deny)$");

    /**
     * @param method The HTTP method the watch asked for.
     * @param path The path the watch asked for, without the computer's address (a leading "/" is allowed).
     * @return The path to send ("api/…", no leading "/"), or null when the request is not allowed.
     */
    public static String allowed(String method, String path) {
        if (method == null || path == null) return null;
        String p = path.startsWith("/") ? path.substring(1) : path;
        // No query, fragment, dot segments or escapes: the allowed paths need none, and they could hide another path.
        if (p.isEmpty() || p.length() > 200 || p.matches(".*[?#%\\\\].*") || p.contains("..") || p.contains("//")) return null;
        if ("GET".equals(method)) return "api/watch/approvals".equals(p) || "api/watch/status".equals(p) ? p : null;
        if ("POST".equals(method)) return ANSWER.matcher(p).matches() ? p : null;
        return null;
    }
}
