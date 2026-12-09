package dev.kesherai.wear

/**
 * The Wearable Data Layer message paths (apps/android/wear/CONTRACT.md). The phone app (WearBridge.java) and the
 * computer (WATCH_PATHS in packages/core/src/watch-card.ts) use the same; the shared fixture test checks it.
 */
object WearPaths {
    /** Phone -> watch: a card. */
    const val CARD = "/kesher/approval"
    /** Phone -> watch: take a card away ({id}). */
    const val CLEAR = "/kesher/approval/clear"
    /** Watch -> phone: an answer ({id, path}). */
    const val ANSWER = "/kesher/answer"
    /** Watch -> phone: a card was shown ({id}). */
    const val SEEN = "/kesher/answer/seen"
    /** Phone -> watch: the status line for the Tile ([Status]). */
    const val STATUS = "/kesher/status"
    /** Phone -> watch: how an answer went ({id, status}). */
    const val ANSWERED = "/kesher/answered"
    /** Watch -> phone: whether this app may show notifications ({notif}). */
    const val STATE = "/kesher/state"
    /** Watch -> phone: streaming mic audio chunks (raw PCM 16 kHz mono 16-bit bytes). */
    const val VOICE_AUDIO = "/kesher/voice/audio"
    /** Watch -> phone: the voice result ({text} local-STT / recognizer transcript, or {err}). */
    const val VOICE_RESULT = "/kesher/voice/result"
}
