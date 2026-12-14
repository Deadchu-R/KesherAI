package dev.kesherai.wear

import android.content.Context
import com.google.android.gms.tasks.Tasks
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.Wearable
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Sends the watch's chat calls to the phone ([WatchChats.RPC]) and waits for its answer, which [CardService] hands
 * back through [take]. The phone relays them with its own key, only the calls on its fixed list; nothing secret is
 * kept or sent from here.
 */
object ChatRelay {
    private val waiting = ConcurrentHashMap<String, CompletableDeferred<WatchChats.Result>>()

    /** How long a call may take (the phone, then the computer). */
    private const val TIMEOUT_MS = 20_000L

    /**
     * Relays one call.
     *
     * @param ctx - Any context.
     * @param method - GET or POST.
     * @param path - The call's path (from [WatchChats]).
     * @param text - The message, for the messages call only.
     * @return The phone's answer; status -1 when no phone answered in time.
     */
    suspend fun call(ctx: Context, method: String, path: String, text: String? = null): WatchChats.Result {
        val id = UUID.randomUUID().toString().replace("-", "").take(20)
        val done = CompletableDeferred<WatchChats.Result>()
        waiting[id] = done
        try {
            val sent = withContext(Dispatchers.IO) {
                try {
                    val info = Tasks.await(Wearable.getCapabilityClient(ctx).getCapability(CardService.CAPABILITY_PHONE, CapabilityClient.FILTER_REACHABLE))
                    val node = info.nodes.firstOrNull()?.id ?: return@withContext false
                    Tasks.await(Wearable.getMessageClient(ctx).sendMessage(node, WatchChats.RPC, WatchChats.request(id, method, path, text).toByteArray(Charsets.UTF_8)))
                    true
                } catch (_: Exception) {
                    false
                }
            }
            if (!sent) return WatchChats.Result(id, -1, "")
            return withTimeoutOrNull(TIMEOUT_MS) { done.await() } ?: WatchChats.Result(id, -1, "")
        } finally {
            waiting.remove(id)
        }
    }

    /**
     * Hands the phone's answer to the call waiting for it (from [CardService]); an answer nobody waits for is dropped.
     *
     * @param json - The `/kesher/rpc/result` message text.
     */
    fun take(json: String) {
        val r = WatchChats.parseResult(json) ?: return
        waiting[r.id]?.complete(r)
    }
}
