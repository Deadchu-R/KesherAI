package dev.kesherai.wear

import org.json.JSONObject

/** One button of a card (the computer builds it: packages/core/src/watch-card.ts). */
data class Button(val kind: String, val label: String, val path: String, val hold: Boolean) {
    val isApprove: Boolean get() = kind == "approve"
}

/**
 * One approval card from the phone. Only short fields come over the Data Layer: a title, the question line, the risk
 * and the buttons with their one-time paths; never a step's text or a file.
 */
data class Card(val id: String, val title: String, val question: String?, val high: Boolean, val expiresAt: Long?, val buttons: List<Button>) {
    /** Whether the card's buttons stopped working (the ask's own time limit). */
    fun expired(now: Long): Boolean = expiresAt != null && now >= expiresAt

    /** How long Approve must be held: longer for a high-risk ask, so a sleeve or a bump cannot send it. */
    fun holdMs(): Long = if (high) HOLD_HIGH_MS else HOLD_MS

    /** The button in focus first: the card lists Deny first, so the default is never an Approve. */
    fun deny(): Button? = buttons.firstOrNull { !it.isApprove }

    /**
     * Whether a button may be used now: nothing after the card expired, and an Approve (anything that says yes) not on
     * a locked watch (off the wrist). A Deny always works while the card is open.
     */
    fun usable(b: Button, now: Long, locked: Boolean): Boolean = !expired(now) && !(b.isApprove && locked)

    companion object {
              const val HOLD_MS = 1500L
              const val HOLD_HIGH_MS = 1500L

        /**
         * Reads the phone's card.
         *
         * @param json - The card JSON.
         * @return The card; null for a version this app does not know, a card without an id, or without buttons.
         */
        fun parse(json: String): Card? = try {
            val o = JSONObject(json)
            if (o.optInt("v") != 1 || o.optString("id").isEmpty()) null else {
                val bs = o.optJSONArray("buttons")
                val buttons = (0 until (bs?.length() ?: 0)).mapNotNull { i ->
                    val b = bs!!.optJSONObject(i) ?: return@mapNotNull null
                    val path = b.optString("path")
                    if (path.isEmpty()) null else Button(if (b.optString("kind") == "deny") "deny" else "approve", b.optString("label").take(20), path, b.optBoolean("hold", true))
                }
                if (buttons.isEmpty()) null else Card(
                    o.getString("id"),
                    o.optString("title", "KesherAI").take(60),
                    o.optString("q").ifEmpty { null },
                    o.optString("risk") == "high",
                    if (o.has("expiresAt")) o.optLong("expiresAt") else null,
                    // Deny first whatever the order was, so the default focus is the safe answer.
                    buttons.sortedBy { it.isApprove },
                )
            }
        } catch (e: Exception) {
            null
        }

        /** The answer the phone expects: {id, path}. */
        fun answer(id: String, path: String): String = JSONObject().put("id", id).put("path", path).toString()
    }
}
