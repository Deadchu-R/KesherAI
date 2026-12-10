package dev.kesherai.wear

import android.content.Context
import java.util.concurrent.ConcurrentHashMap

/**
 * Deduplicates alerts between the phone's bridged notifications and the watch app's own cards. When the watch app is
 * alive and showing cards (acknowledged within [ACK_TTL_MS]), the phone holds back its bridged copy so the user sees
 * only the richer card. A blocked watch (notifications off) never gets its cards withheld: the bridge must stay on.
 *
 * Mirrors `cardReplacesBridge` in packages/core/src/watch-card.ts and [dev.kesherai.notify.WearBridge.cardReplacesBridge].
 */
object BridgingManager {
    private const val PREFS = "kesher_bridge"
    private const val KEY_ACK = "ack"
    private const val KEY_NOTIF = "notif"

    /** How long an acknowledged card keeps the watch app trusted (24 h); same rule as watch-card.ts. */
    const val ACK_TTL_MS = 24L * 60 * 60 * 1000

    /** Tracks which alert ids have been shown on the watch to avoid duplicate processing. */
    private val seenAlerts = ConcurrentHashMap<String, Long>()

    /** Maximum age for a seen alert before it is evicted (1 hour). */
    private const val SEEN_TTL_MS = 60L * 60 * 1000

    /**
     * Whether the watch app's card replaces the bridged notification for one ask.
     *
     * @param c - Any context of the app.
     * @param hasCard - The notification carries a watch card.
     * @return true when the phone should hold back its bridged copy.
     */
    fun cardReplacesBridge(c: Context, hasCard: Boolean): Boolean {
        if (!hasCard) return false
        val prefs = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val ack = prefs.getLong(KEY_ACK, 0)
        if (ack <= 0) return false
        val age = System.currentTimeMillis() - ack
        if (age < 0 || age > ACK_TTL_MS) return false
        // A watch that said its notifications are blocked cannot show the card.
        if (prefs.contains(KEY_NOTIF) && !prefs.getBoolean(KEY_NOTIF, true)) return false
        return true
    }

    /** Records that the watch app showed a card just now. */
    fun ack(c: Context) {
        c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(KEY_ACK, System.currentTimeMillis()).apply()
    }

    /** Records whether the watch app may show notifications. Blocked drops the 24 h hold too. */
    fun state(c: Context, allowed: Boolean) {
        val e = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_NOTIF, allowed)
        if (!allowed) e.remove(KEY_ACK)
        e.apply()
    }

    /**
     * Whether this alert id was already processed recently. Marks it as seen if not.
     *
     * @param id - The alert or card id.
     * @return true when this is a duplicate and should be skipped.
     */
    fun isDuplicate(id: String): Boolean {
        if (id.isEmpty()) return false
        val now = System.currentTimeMillis()
        // Evict old entries lazily.
        seenAlerts.entries.removeAll { now - it.value > SEEN_TTL_MS }
        if (seenAlerts.containsKey(id)) return true
        seenAlerts[id] = now
        return false
    }

    /** Clears the seen-alerts cache (for tests or reset). */
    fun clearSeen() {
        seenAlerts.clear()
    }
}