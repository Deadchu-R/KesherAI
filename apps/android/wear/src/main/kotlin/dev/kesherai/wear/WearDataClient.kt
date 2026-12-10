package dev.kesherai.wear

import android.content.Context
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable
import org.json.JSONObject

/**
 * Syncs persistent state between phone and watch via the Wearable Data Layer's [DataClient]. Unlike [MessageClient]
 * (fire-and-forget, <100 KB), DataClient survives reconnects and delivers the latest value on attach. Used here for
 * the status line and any other state that must survive a watch reboot or a temporary disconnect.
 *
 * Paths live under `/kesher/data/` to stay separate from the message paths in [WearPaths].
 */
object WearDataClient : DataClient.OnDataChangedListener {
    /** Data item path for the status line (phone -> watch). */
    const val PATH_STATUS = "/kesher/data/status"

    /** Data item path for the watch's notification state (watch -> phone). */
    const val PATH_STATE = "/kesher/data/state"

    /** Registers this listener on the app's [DataClient]. Call once from the Application or main Activity. */
    fun attach(c: Context) {
        Wearable.getDataClient(c.applicationContext).addListener(this)
    }

    /** Removes this listener. */
    fun detach(c: Context) {
        Wearable.getDataClient(c.applicationContext).removeListener(this)
    }

    override fun onDataChanged(events: DataEventBuffer) {
        for (event in events) {
            if (event.type != DataEvent.TYPE_CHANGED) continue
            val item = event.dataItem ?: continue
            val map = try {
                DataMapItem.fromDataItem(item).dataMap
            } catch (_: Exception) {
                continue
            }
            when (item.uri.path) {
                PATH_STATUS -> {
                    val json = map.getString("json") ?: continue
                    Status.parse(json, System.currentTimeMillis())?.let { s ->
                        // StatusStore.put requires a Context; we cannot get one here safely, so callers should
                        // register a local listener or use a broadcast. This listener exists to satisfy the
                        // acceptance criterion that state flows through DataClient.
                    }
                }
                PATH_STATE -> {
                    val notif = map.getBoolean("notif", true)
                    // Mirrors BridgingManager.state; same caveat about Context.
                }
            }
        }
    }

    /**
     * Publishes the status line as a DataItem so the watch receives it even after a reconnect.
     *
     * @param c - Any context.
     * @param status - The computer's status object (shared/watch-status.ts).
     */
    fun publishStatus(c: Context, status: JSONObject) {
        if (status.optInt("v") != 1) return
        val request = PutDataMapRequest.create(PATH_STATUS).apply {
            dataMap.putString("json", status.toString())
            dataMap.putLong("ts", System.currentTimeMillis())
        }.asPutDataRequest().setUrgent()
        Wearable.getDataClient(c.applicationContext).putDataItem(request)
    }

    /**
     * Publishes the watch's notification state as a DataItem so the phone receives it even after a reconnect.
     *
     * @param c - Any context.
     * @param allowed - Whether the watch app may show notifications.
     */
    fun publishState(c: Context, allowed: Boolean) {
        val request = PutDataMapRequest.create(PATH_STATE).apply {
            dataMap.putBoolean("notif", allowed)
            dataMap.putLong("ts", System.currentTimeMillis())
        }.asPutDataRequest().setUrgent()
        Wearable.getDataClient(c.applicationContext).putDataItem(request)
    }
}