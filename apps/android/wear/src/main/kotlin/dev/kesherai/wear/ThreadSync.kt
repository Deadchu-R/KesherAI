package dev.kesherai.wear

import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.WearableListenerService
import org.json.JSONObject

/** One synced thread (the phone's projection, packages/core/src/watch-threads.ts). */
data class WatchThread(val id: String, val title: String, val at: String, val busy: Boolean)

/** The latest thread list the phone put on the Data Layer (at most [MAX] threads, titles only). */
object ThreadStore {
    /** At most this many threads, the same bound as WATCH_THREADS on the computer. */
    const val MAX = 20
    /** The Data Layer item path. */
    const val PATH = "/kesher/threads"
    private const val KEY = "json"

    @Volatile var threads: List<WatchThread> = emptyList()
        private set
    @Volatile var rev: String = ""
        private set

    /** Reads a projection `{v, rev, threads}`; a bad or unknown version is ignored. Returns whether it was taken. */
    fun apply(json: String): Boolean {
        val o = try { JSONObject(json) } catch (e: Exception) { return false }
        if (o.optInt("v") != 1) return false
        val arr = o.optJSONArray("threads") ?: return false
        val out = ArrayList<WatchThread>()
        for (i in 0 until minOf(arr.length(), MAX)) {
            val t = arr.optJSONObject(i) ?: continue
            val id = t.optString("id")
            if (id.isEmpty()) continue
            out.add(WatchThread(id, t.optString("title").take(60), t.optString("at"), t.optBoolean("busy")))
        }
        threads = out
        rev = o.optString("rev")
        return true
    }

    internal fun dataKey() = KEY
}

/** Receives the phone's thread projection (Wear OS DataClient) and keeps the latest in [ThreadStore]. */
class ThreadSyncService : WearableListenerService() {
    override fun onDataChanged(events: DataEventBuffer) {
        for (e in events) {
            if (e.type != DataEvent.TYPE_CHANGED || e.dataItem.uri.path != ThreadStore.PATH) continue
            val json = DataMapItem.fromDataItem(e.dataItem).dataMap.getString(ThreadStore.dataKey()) ?: continue
            ThreadStore.apply(json)
        }
    }
}
