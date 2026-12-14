package dev.kesherai.wear

import org.json.JSONObject

/**
 * The watch's direct link to the computer (CONTRACT.md, "Direct watch keys"), as plain logic the JVM tests cover:
 * the pairing code, the redeem call's body and answer, the computer's address, the approvals list, the answer paths
 * and what each HTTP status means. Storage is [WatchKey]; nothing here sends or keeps anything.
 */
object WatchPairing {
    /** Watch -> phone: "which computer do I pair with?" (the phone answers with [PC_ADDRESS]). */
    const val PC_ASK = "/kesher/pc/ask"
    /** Phone -> watch: the computer's home address ({base}); never a key. */
    const val PC_ADDRESS = "/kesher/pc/address"

    private val CODE = Regex("^\\d{8}$")
    private val TOKEN = Regex("^kw_[A-Za-z0-9_-]{20,200}$")
    private val ORIGIN = Regex("^(https?://[A-Za-z0-9.\\-\\[\\]:]+)(/.*)?$")
    /** Ids that go into a URL path: no slash, no dot-dot, nothing to encode. */
    private val PATH_ID = Regex("^[A-Za-z0-9_:-][A-Za-z0-9_.:-]{0,127}$")

    /** What a call to the computer came to, for the screen and for keeping or forgetting the key. */
    enum class Outcome {
        /** 2xx. */
        OK,
        /** 401 with a key: revoked, expired or unknown. The key is forgotten; pair again. */
        PAIR_AGAIN,
        /** 401 on redeem: wrong or expired code. */
        WRONG_CODE,
        /** 403 on an approve: a high-risk one is approved only on the phone. */
        PHONE_ONLY,
        /** 403 on redeem: not on the same network as the computer. */
        SAME_NETWORK,
        /** 409: remote access is off on the computer. */
        REMOTE_OFF,
        /** 410: already answered. */
        ALREADY,
        /** The computer could not be reached (-1). */
        UNREACHABLE,
        /** Anything else. */
        FAILED,
    }

    /** The computer's answer to a redeem: the key's id, the key itself and the computer's name. */
    data class Paired(val id: String, val token: String, val computer: String)

    /** One approval waiting on the computer, as `GET /api/watch/approvals` lists it (never the step's text). */
    data class Approval(val conversationId: String, val requestId: String, val title: String, val tool: String, val high: Boolean, val at: Long)

    /**
     * Cleans a typed pairing code (spaces and dashes dropped).
     *
     * @param input - What the person typed.
     * @return The 8 digits, or null when it is not an 8-digit code.
     */
    fun cleanCode(input: String): String? = input.replace(Regex("[\\s-]"), "").takeIf { CODE.matches(it) }

    /**
     * The body of `POST /api/watch/redeem`.
     *
     * @param code - The cleaned 8-digit code.
     * @param device - The watch's name, as the computer's list of watches shows it (cut to 40).
     */
    fun redeemBody(code: String, device: String): String = JSONObject().put("code", code).put("device", device.take(40).ifBlank { "Watch" }).toString()

    /**
     * Reads the computer's answer to a redeem ({id, token, computer}).
     *
     * @param text - The response body.
     * @return The key, or null when the body is not one (a token that is not a `kw_` key is refused).
     */
    fun parseRedeem(text: String): Paired? = try {
        val o = JSONObject(text)
        val token = o.optString("token")
        val id = o.optString("id")
        if (!TOKEN.matches(token) || id.isEmpty()) null else Paired(id, token, o.optString("computer").take(60))
    } catch (_: Exception) {
        null
    }

    /**
     * The http(s) origin of an address the phone sent (`scheme://host[:port]`).
     *
     * @param address - The address, e.g. `http://192.168.1.5:7420/`.
     * @return The origin, or null when it is not a plain http(s) address.
     */
    fun originOf(address: String?): String? {
        val m = ORIGIN.matchEntire(address?.trim() ?: return null) ?: return null
        return m.groupValues[1].takeIf { !it.contains('@') }
    }

    /**
     * Reads the phone's address message ({base}).
     *
     * @param text - The message body.
     * @return The computer's origin, or null.
     */
    fun parseAddress(text: String): String? = try { originOf(JSONObject(text).optString("base")) } catch (_: Exception) { null }

    /**
     * Reads `GET /api/watch/approvals` ({approvals: [...]}); entries with ids that cannot go into a path are dropped.
     *
     * @param text - The response body.
     * @return The approvals (titles cut to 60), or an empty list.
     */
    fun parseApprovals(text: String): List<Approval> = try {
        val list = JSONObject(text).optJSONArray("approvals")
        (0 until (list?.length() ?: 0)).mapNotNull { i ->
            val o = list!!.optJSONObject(i) ?: return@mapNotNull null
            val conv = o.optString("conversationId")
            val req = o.optString("requestId")
            if (!PATH_ID.matches(conv) || !PATH_ID.matches(req)) null
            else Approval(conv, req, o.optString("title").take(60), o.optString("tool").take(40), o.optString("risk") != "low", o.optLong("at"))
        }
    } catch (_: Exception) {
        emptyList()
    }

    /**
     * The path to answer one approval. A high-risk one is never approved from the watch (its yes stays on the phone).
     *
     * @param a - The approval.
     * @param approve - Approve (true) or deny.
     * @return `api/watch/approvals/<conversationId>/<requestId>/approve|deny`, or null for an approve of a high-risk one.
     */
    fun answerPath(a: Approval, approve: Boolean): String? =
        if (approve && a.high) null else "api/watch/approvals/${a.conversationId}/${a.requestId}/${if (approve) "approve" else "deny"}"

    /**
     * What a status means for a call made with the key (approvals list or an answer).
     *
     * @param status - The HTTP status, -1 when not reached.
     */
    fun outcome(status: Int): Outcome = when {
        status in 200..299 -> Outcome.OK
        status == 401 -> Outcome.PAIR_AGAIN
        status == 403 -> Outcome.PHONE_ONLY
        status == 409 -> Outcome.REMOTE_OFF
        status == 410 -> Outcome.ALREADY
        status < 0 -> Outcome.UNREACHABLE
        else -> Outcome.FAILED
    }

    /**
     * What a status means for the redeem call (no key yet).
     *
     * @param status - The HTTP status, -1 when not reached.
     */
    fun redeemOutcome(status: Int): Outcome = when {
        status in 200..299 -> Outcome.OK
        status == 401 -> Outcome.WRONG_CODE
        status == 403 -> Outcome.SAME_NETWORK
        status == 409 -> Outcome.REMOTE_OFF
        status < 0 -> Outcome.UNREACHABLE
        else -> Outcome.FAILED
    }

    /**
     * Whether the watch must forget its key after this answer to a keyed call: only on 401 (revoked or expired).
     *
     * @param status - The HTTP status.
     */
    fun forgetsKey(status: Int): Boolean = status == 401

    /**
     * The string resource the screen shows for an outcome (null for OK).
     *
     * @param o - The outcome.
     */
    fun message(o: Outcome): Int? = when (o) {
        Outcome.OK -> null
        Outcome.PAIR_AGAIN -> R.string.pair_again
        Outcome.WRONG_CODE -> R.string.pair_wrong_code
        Outcome.PHONE_ONLY -> R.string.phone_only
        Outcome.SAME_NETWORK -> R.string.pair_same_network
        Outcome.REMOTE_OFF -> R.string.pair_remote_off
        Outcome.ALREADY -> R.string.already
        Outcome.UNREACHABLE -> R.string.pair_unreachable
        Outcome.FAILED -> R.string.pair_failed
    }
}
