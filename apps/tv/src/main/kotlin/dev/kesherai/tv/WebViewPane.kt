package dev.kesherai.tv

/** DPR-safe WebView pane: normalize density so text and layout match the TV's physical pixels. Pure logic, JVM-tested. */
object WebViewPane {
    /** The density the pane should use: clamp the display density to 1..3 so layout never explodes. */
    fun normalizedDensity(displayDensity: Float): Float = displayDensity.coerceIn(1.0f, 3.0f)

    /** WebView initial scale: 100 means no zoom, regardless of the display density. */
    fun initialScale(): Int = 100

    /** Whether a URL is allowed in the pane: only http(s) and kesherai:// links. */
    fun allowedUrl(url: String): Boolean =
        url.startsWith("https://") || url.startsWith("http://") || url.startsWith("kesherai://")

    /** The user-agent suffix that marks the pane as the TV (so the server can send TV-sized pages). */
    const val TV_USER_AGENT_SUFFIX = " KesherTV/1.0 (Android TV)"
}
