package dev.kesherai.wear

import android.content.Context
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataMap
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable
import org.json.JSONObject

/**
 * Phone <-> watch sync over the Wearable `DataClient` (r-20261205-136). Same envelope as iOS WatchConnectivity
 * (packages/shared/src/watch-sync.ts): `{v: 1, kind: "chats"|"chat"|"note", ...}`, stored under `/kesher/sync/<kind>` as
 * one JSON string in the DataMap key `json`. Chat lists and chats go phone -> watch; voice notes (transcript text,
 * no audio) go watch -> phone. Never carries the `kw_`/`kd_` keys: [accept] refuses a payload that holds one.
 */
object WatchDataSync {
    const val PATH = "/kesher/sync"
    const val KEY_JSON = "json"
    /** Same cap as SYNC_MAX_BYTES in watch-sync.ts. */
    const val MAX_BYTES = 60 * 1024
    private val KINDS = setOf("chats", "chat", "note")
    private val SECRET = Regex("\\bk[wd]_[A-Za-z0-9]")

    /** The path for an envelope kind. */
    fun path(kind: String): String = "$PATH/$kind"

    /** The kind of a valid envelope, or null when it is oversize, holds a key, or is malformed. */
    fun accept(json: String): String? {
        if (json.toByteArray(Charsets.UTF_8).size > MAX_BYTES || SECRET.containsMatchIn(json)) return null
        return try {
            val o = JSONObject(json)
            val kind = o.optString("kind")
            if (o.optInt("v") == 1 && kind in KINDS) kind else null
        } catch (_: Exception) { null }
    }

    /** Puts one envelope into the Data Layer (urgent, so it syncs now). A refused envelope is not sent. */
    fun send(ctx: Context, json: String): Boolean {
        val kind = accept(json) ?: return false
        val req = PutDataMapRequest.create(path(kind))
        // A changing stamp makes an identical payload still count as a change.
        req.dataMap.putString(KEY_JSON, json)
        req.dataMap.putLong("stamp", System.currentTimeMillis())
        val client: DataClient = Wearable.getDataClient(ctx)
        client.putDataItem(req.asPutDataRequest().setUrgent())
        return true
    }

    /** The JSON from a received item's map, or null when it is missing or refused. */
    fun read(map: DataMap): String? = map.getString(KEY_JSON)?.takeIf { accept(it) != null }
}
