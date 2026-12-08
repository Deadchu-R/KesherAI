package dev.kesherai.wear

import java.net.URLEncoder
import org.json.JSONArray
import org.json.JSONObject

/**
 * One button of a card (the computer builds it: packages/core/src/watch-card.ts). `kind` is `deny`, `approve` or `stop`
 * ("Stop task" on a running task's note).
 */
data class Button(val kind: String, val label: String, val path: String, val hold: Boolean) {
    /** Whether it says yes to something (Approve, Run, Stop task): held for 1.5 s, and never on a locked watch. */
    val isApprove: Boolean get() = kind != "deny"
}

/**
 * One approval card from the phone. Only short fields come over the Data Layer: a title, the question line, the risk
 * and the buttons with their one-time paths; never a step's text or a file. The contract: apps/android/wear/CONTRACT.md.
 *
 * @property phoneOnly - Some answer (the Approve of a high-risk ask) is on the phone only: the card offers "Open on phone".
 * @property open - The app page of the ask (`#/…`) that "Open on phone" shows.
 */
data class Card(
    val id: String,
    val title: String,
    val question: String?,
    val high: Boolean,
    val expiresAt: Long?,
    val buttons: List<Button>,
    val phoneOnly: Boolean = false,
    val open: String? = null,
) {
    /** Whether the card's buttons stopped working (the ask's own time limit). */
    fun expired(now: Long): Boolean = expiresAt != null && now >= expiresAt

    /** How long Approve must be held, so a sleeve or a bump cannot send it. */
    fun holdMs(): Long = HOLD_MS

    /** Whole seconds until the card expires (0 once it has), or null for a card without a time limit. */
    fun secondsLeft(now: Long): Long? = expiresAt?.let { maxOf(0L, (it - now + 999) / 1000) }

    /** The card with a time limit: its own, else [DEFAULT_TTL_MS] from `now` (the computer's codes last 15 minutes). */
    fun withDefaultExpiry(now: Long): Card = if (expiresAt != null) this else copy(expiresAt = now + DEFAULT_TTL_MS)

    /** The card as the phone's JSON again (saved on the watch so the count and list survive a restart). */
    fun toJson(): String {
        val o = JSONObject().put("v", 1).put("id", id).put("title", title).put("risk", if (high) "high" else "normal")
        question?.let { o.put("q", it) }
        expiresAt?.let { o.put("expiresAt", it) }
        if (phoneOnly) o.put("phoneOnly", true)
        open?.let { o.put("open", it) }
        val bs = JSONArray()
        buttons.forEach { bs.put(JSONObject().put("kind", it.kind).put("label", it.label).put("path", it.path).put("hold", it.hold)) }
        return o.put("buttons", bs).toString()
    }

    /** The button in focus first: the card lists Deny first, so the default is never an Approve. */
    fun deny(): Button? = buttons.firstOrNull { !it.isApprove }

    /**
     * Whether a button may be used now: nothing after the card expired, and an Approve (anything that says yes) not on
     * a locked watch (off the wrist) or one without a screen lock. A Deny always works while the card is open.
     *
     * @param approveBlocked - The watch is locked, or has no screen lock.
     */
    fun usable(b: Button, now: Long, approveBlocked: Boolean): Boolean = !expired(now) && !(b.isApprove && approveBlocked)

    companion object {
        const val HOLD_MS = 1500L
        /** A card that came without a time limit stops working after this (the computer's one-time codes last 15 min). */
        const val DEFAULT_TTL_MS = 15 * 60 * 1000L
        private val PAGE = Regex("^#/[\\w\\-./?=&%:]{0,200}$")

        /**
         * Reads the phone's card.
         *
         * @param json - The card JSON.
         * A high-risk card never gets an Approve here, even if one came: it stays on the phone (the computer also asks
         * for the number match there), and the card offers "Open on phone" instead.
         * @return The card; null for a version this app does not know, a card without an id, or without buttons.
         */
        fun parse(json: String): Card? = try {
            val o = JSONObject(json)
            if (o.optInt("v") != 1 || o.optString("id").isEmpty()) null else {
                val bs = o.optJSONArray("buttons")
                val all = (0 until (bs?.length() ?: 0)).mapNotNull { i ->
                    val b = bs!!.optJSONObject(i) ?: return@mapNotNull null
                    val path = b.optString("path")
                    if (path.isEmpty()) null else Button(b.optString("kind").let { if (it == "deny" || it == "stop") it else "approve" }, b.optString("label").take(20), path, b.optBoolean("hold", true))
                }
                val high = o.optString("risk") == "high"
                val buttons = if (high) all.filter { !it.isApprove } else all
                val phoneOnly = o.optBoolean("phoneOnly", false) || buttons.size < all.size
                if (buttons.isEmpty() && !phoneOnly) null else Card(
                    o.getString("id"),
                    o.optString("title", "KesherAI").take(60),
                    o.optString("q").ifEmpty { null },
                    high,
                    if (o.has("expiresAt")) o.optLong("expiresAt") else null,
                    // Deny first whatever the order was, so the default focus is the safe answer.
                    buttons.sortedBy { it.isApprove },
                    phoneOnly,
                    o.optString("open").takeIf { PAGE.matches(it) },
                )
            }
        } catch (e: Exception) {
            null
        }

        /** The answer the phone expects: {id, path}. */
        fun answer(id: String, path: String): String = JSONObject().put("id", id).put("path", path).toString()

        /**
         * The phone link that "Open on phone" starts (the phone app's kesherai:// filter; main.tsx shows the page).
         *
         * @param page - The app page (`#/…`).
         */
        fun openUrl(page: String): String = "kesherai://open?path=" + URLEncoder.encode(page, "UTF-8")
    }
}
