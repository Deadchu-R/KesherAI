package dev.kesherai.wear

import org.json.JSONObject

/**
 * The status line the phone passes on (`/kesher/status`): tasks running, approvals waiting, whether quiet hours are on
 * and the next schedule change. The computer writes the words in both languages (`watchStatusMessage` in
 * packages/shared/src/watch-status.ts), so the watch only picks the one for its own language and drops the status once
 * its time limit has passed. Nothing private: counts and a clock time. Pure, so it is unit-tested on the JVM.
 *
 * @property short - The first complication's short text ("2▶ 1!").
 * @property tasksShort - The second complication's text: only the tasks running ("0", "2", "9+").
 * @property until - When to stop trusting it (ms since 1970).
 */
data class Status(
    val tasks: Int,
    val approvals: Int,
    val quiet: Boolean,
    val short: String,
    val tasksShort: String,
    val lineHe: String,
    val lineEn: String,
    val until: Long,
) {
    /** The Tile's line in the watch's language. */
    fun line(hebrew: Boolean): String = if (hebrew) lineHe else lineEn

    /** Whether the status is still right: it is not shown after its time limit (the phone may be away). */
    fun fresh(now: Long): Boolean = now < until

    /**
     * The tasks-only complication's text: the running count while the status is fresh, "-" once it is not (the phone may
     * be away, and a count that old would be a guess).
     */
    fun tasksText(now: Long): String = if (fresh(now)) tasksShort else "-"

    /** How long the Tile's picture stays right, in ms (at least a second); 0 once the status is no longer fresh. */
    fun freshForMs(now: Long): Long = if (fresh(now)) maxOf(1000L, until - now) else 0L

    /** The status as JSON again (saved on the watch so the Tile survives a restart). */
    fun toJson(): String = JSONObject()
        .put("v", 1).put("tasks", tasks).put("approvals", approvals).put("quiet", quiet).put("short", short).put("tasksShort", tasksShort)
        .put("line", JSONObject().put("he", lineHe).put("en", lineEn)).put("until", until).toString()

    companion object {
        /** A time limit may be at most this far ahead: 8 days (the same limit as WATCH_UNTIL_MAX_AHEAD_MS in watch-status.ts). */
        const val MAX_AHEAD_MS = 8L * 24 * 60 * 60_000

        /** A time limit may be at most this far in the past: a minute of clock difference between the computer and the watch. */
        const val MAX_PAST_MS = 60_000L

        /** Whether a time limit is believable: not in the past by more than a minute and not more than 8 days ahead. */
        fun saneUntil(until: Long, now: Long): Boolean = until >= now - MAX_PAST_MS && until <= now + MAX_AHEAD_MS

        /** The longest text kept (the Tile cuts it to two lines anyway). */
        private const val MAX_TEXT = 120

        /**
         * Reads the phone's status.
         *
         * @param json - The status JSON.
         * @param now - The clock (ms); when given, a status whose time limit is not believable ([saneUntil]) is refused too.
         * @return The status; null for another version, a missing count, text that is not there, or an unbelievable time limit.
         */
        fun parse(json: String, now: Long? = null): Status? = try {
            val o = JSONObject(json)
            val line = o.optJSONObject("line")
            val until = o.optLong("until", 0L)
            if (o.optInt("v") != 1 || (now != null && !saneUntil(until, now)) || !o.has("tasks") || !o.has("approvals") || !o.has("quiet") || line == null || until <= 0L) null else {
                val tasks = o.getInt("tasks")
                val approvals = o.getInt("approvals")
                if (tasks < 0 || approvals < 0) null else Status(
                                      tasks,
                                      approvals,
                                      o.getBoolean("quiet"),
                                      // Wear OS SHORT_TEXT complications allow at most 7 characters; truncate anything longer so the
                                      // watch face never rejects or truncates the value itself.
                                      o.optString("short").take(Pending.MAX_SHORT_CHARS),
                                      // An older phone has no tasksShort: count it here the same way the computer does, still capped
                                      // to the complication's limit.
                                      o.optString("tasksShort").take(Pending.MAX_SHORT_CHARS).ifEmpty {
                                          (if (tasks > 9) "9+" else tasks.toString()).take(Pending.MAX_SHORT_CHARS)
                                      },
                                      line.optString("he").take(MAX_TEXT),
                                      line.optString("en").take(MAX_TEXT),
                                      until,
                                  )
            }
        } catch (e: Exception) {
            null
        }

        /** Whether a language code is Hebrew (Android still reports it as `iw` on some versions). */
        fun isHebrew(language: String): Boolean = language == "he" || language == "iw"
    }
}
