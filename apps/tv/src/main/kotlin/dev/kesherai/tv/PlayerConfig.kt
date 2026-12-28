package dev.kesherai.tv

/** Media3 / ExoPlayer choices for the TV: codec support, ambient mode, and the ducking level. Pure logic, JVM-tested. */
object PlayerConfig {
    /** Codecs the TV player prefers, in order: AV1, HEVC, H.264. */
    val PREFERRED_CODECS = listOf("av01", "hvc1", "hev1", "avc1")

    /** Whether a codec string (e.g. "video/av01.0.08M") is one the player can play. */
    fun supportsCodec(codec: String): Boolean {
        val c = codec.lowercase()
        return PREFERRED_CODECS.any { c.contains(it) } || c.startsWith("video/avc") || c.startsWith("video/mp4v")
    }

    /** The best codec from a list, by preference order; null when none is supported. */
    fun bestCodec(codecs: List<String>): String? =
        PREFERRED_CODECS.firstNotNullOfOrNull { pref -> codecs.firstOrNull { it.lowercase().contains(pref) } }

    /** Ambient Mode: dim the picture when the TV is idle, keep audio. Returns the dim factor 0..1. */
    fun ambientDim(idleSeconds: Int, thresholdSeconds: Int = 120): Float =
        if (idleSeconds >= thresholdSeconds) 0.35f else 1.0f

    /** Whether Ambient Mode should be on for this idle time. */
    fun ambientOn(idleSeconds: Int, thresholdSeconds: Int = 120): Boolean = idleSeconds >= thresholdSeconds

    /** Ducking: when speech starts, lower the music volume to this fraction (0..1). */
    fun duckLevel(speechActive: Boolean, base: Float = 1.0f, ducked: Float = 0.25f): Float =
        if (speechActive) ducked.coerceIn(0f, 1f) else base.coerceIn(0f, 1f)
}
