package dev.kesherai.wear

import org.json.JSONArray
import org.json.JSONObject

/**
 * The watch's chats (Roee 12.12: the watch may write to chats through the phone's key), pure so the JVM tests cover
 * them. The watch asks the phone to relay a call on `/kesher/rpc` ({id, method, path, text?}); the phone checks it
 * against its fixed list (WearRelay.rpcPath) and answers on `/kesher/rpc/result` ({id, status, body}). The computer's
 * side is packages/core/src/routes/watch-chats.ts; CONTRACT.md "Watch chats" has the shapes.
 */
object WatchChats {
    /** Watch -> phone: a call to relay. */
    const val RPC = "/kesher/rpc"
    /** Phone -> watch: its answer. */
    const val RPC_RESULT = "/kesher/rpc/result"
    /** The longest message a watch writes (the phone and the computer refuse more). */
    const val MAX_TEXT = 1000

    private val ID = Regex("^[A-Za-z0-9_-]{1,80}$")

    /** One chat in the list. */
    data class Row(val id: String, val title: String, val at: String, val busy: Boolean)

    /** One message of a chat's view. */
    data class Message(val fromUser: Boolean, val text: String)

    /** One chat's view: its title, whether it is working, and its last messages (oldest first). */
    data class View(val id: String, val title: String, val busy: Boolean, val messages: List<Message>)

    /** The phone's answer to one relayed call. */
    data class Result(val id: String, val status: Int, val body: String) {
        /** 2xx from the computer. */
        val ok: Boolean get() = status in 200..299
    }

    /** The list call. */
    fun listPath(): String = "api/watch/chats"

    /**
     * One chat's view call.
     *
     * @param id - The chat id.
     * @return The path, or null for an id the phone would refuse.
     */
    fun viewPath(id: String): String? = if (ID.matches(id)) "api/watch/chats/$id" else null

    /** The call that writes a message to a chat (null for a bad id). */
    fun sendPath(id: String): String? = if (ID.matches(id)) "api/watch/chats/$id/messages" else null

    /** The call that stops a chat's turn (null for a bad id). */
    fun stopPath(id: String): String? = if (ID.matches(id)) "api/watch/chats/$id/stop" else null

    /**
     * The text a watch may send: trimmed, not empty, at most [MAX_TEXT] characters.
     *
     * @param text - What was spoken or typed.
     * @return The text to send, or null when there is nothing to send.
     */
    fun cleanText(text: CharSequence?): String? = text?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.take(MAX_TEXT)

    /**
     * The relay request body.
     *
     * @param id - The watch's id for the call (echoed back).
     * @param method - GET or POST.
     * @param path - The call's path.
     * @param text - The message, for the messages call only.
     * @return The JSON text.
     */
    fun request(id: String, method: String, path: String, text: String? = null): String =
        JSONObject().put("id", id).put("method", method).put("path", path).apply { if (text != null) put("text", text) }.toString()

    /**
     * Reads the phone's answer ({id, status, body}).
     *
     * @param json - The message text.
     * @return The result, or null when it is not one.
     */
    fun parseResult(json: String): Result? = try {
        val o = JSONObject(json)
        if (!o.has("id")) null else Result(o.optString("id"), o.optInt("status", -1), o.optString("body", ""))
    } catch (_: Exception) {
        null
    }

    /**
     * Reads the chat list ({chats: [{id, title, at, busy}]}); rows with a bad id are dropped.
     *
     * @param body - The computer's answer.
     * @return The rows (empty when the body is not a list).
     */
    fun parseList(body: String): List<Row> = try {
        val a = JSONObject(body).optJSONArray("chats") ?: JSONArray()
        (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val id = o.optString("id")
            if (!ID.matches(id)) null else Row(id, o.optString("title").take(60), o.optString("at"), o.optBoolean("busy"))
        }
    } catch (_: Exception) {
        emptyList()
    }

    /**
     * Reads one chat's view ({id, title, busy, messages: [{role, text}]}).
     *
     * @param body - The computer's answer.
     * @return The view, or null when it is not one.
     */
    fun parseView(body: String): View? = try {
        val o = JSONObject(body)
        val id = o.optString("id")
        if (!ID.matches(id)) null else {
            val a = o.optJSONArray("messages") ?: JSONArray()
            val messages = (0 until a.length()).mapNotNull { i ->
                val m = a.optJSONObject(i) ?: return@mapNotNull null
                val role = m.optString("role")
                val text = m.optString("text")
                if ((role != "user" && role != "assistant") || text.isEmpty()) null else Message(role == "user", text)
            }
            View(id, o.optString("title").take(60), o.optBoolean("busy"), messages)
        }
    } catch (_: Exception) {
        null
    }

    /** What a failed call tells the watch's user (a string resource). */
    fun failure(status: Int): Int = when (status) {
        403 -> R.string.chats_refused
        404 -> R.string.chats_gone
        409 -> R.string.chats_busy
        413 -> R.string.chats_too_long
        -1, 0 -> R.string.chats_unreachable
        else -> R.string.failed
    }
}
