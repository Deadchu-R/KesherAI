package dev.kesherai.wear

/**
 * The pending-approvals count the Tile and the watch-face complication show (pure, so it is unit-tested on the JVM).
 * A card counts while it is open and not expired; nothing is polled: the Tile asks again when the next card expires.
 */
object Pending {
    /** How often the Tile refreshes when nothing is waiting (it is also pushed on every new or closed card). */
    const val IDLE_REFRESH_MS = 30 * 60 * 1000L

    /**
     * The cards still waiting for an answer.
     *
     * @param cards - The open cards.
     * @param now - The time (ms).
     */
    fun count(cards: List<Card>, now: Long): Int = cards.count { !it.expired(now) }

    /**
     * How long the Tile's picture stays right: until the next waiting card expires (at least a second), else
     * [IDLE_REFRESH_MS].
     *
     * @param cards - The open cards.
     * @param now - The time (ms).
     */
    fun freshForMs(cards: List<Card>, now: Long): Long =
        cards.mapNotNull { it.expiresAt }.filter { it > now }.minOrNull()?.let { maxOf(1000L, it - now) } ?: IDLE_REFRESH_MS

    /** The longest text Wear OS allows in a SHORT_TEXT complication slot. */
    const val MAX_SHORT_CHARS = 7

    /**
     * The complication's short text: the count, "9+" above nine, and a "!" when a high-risk ask is among them (it needs
     * the phone). Always at most [MAX_SHORT_CHARS] characters so the watch face never truncates or rejects it.
     *
     * @param cards - The open cards.
     * @param now - The time (ms).
     */
    fun shortText(cards: List<Card>, now: Long): String {
        val open = cards.filter { !it.expired(now) }
        val n = if (open.size > 9) "9+" else open.size.toString()
        val raw = if (open.any { it.high }) "$n!" else n
        return raw.take(MAX_SHORT_CHARS)
    }

    /** The newest waiting card (the one the Tile names), or null. */
    fun newest(cards: List<Card>, now: Long): Card? = cards.firstOrNull { !it.expired(now) }

    /** The cards worth keeping: drops the ones expired more than a minute ago (the list shows "Expired" for a moment). */
    fun prune(cards: List<Card>, now: Long): List<Card> = cards.filter { it.expiresAt == null || now - it.expiresAt < 60_000L }
}
