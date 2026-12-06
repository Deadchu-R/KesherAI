package dev.kesherai.wear

import android.content.Context
import com.google.android.gms.wearable.MessageClient
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import org.json.JSONObject

/** Callbacks for the messages the phone sends over the Wearable Data Layer (apps/android/wear/CONTRACT.md). */
interface MessageListenerCallbacks {
    /** A card arrived (/kesher/approval): show it. */
    fun onCardReceived(card: Card)

    /** A card was taken away (/kesher/approval/clear, {id}). */
    fun onCardCleared(id: String)

    /** How an answer went (/kesher/answered, {id, status}). */
    fun onAnswerResult(id: String, status: Int)
}

/**
 * A MessageClient listener for the phone's messages, with callbacks instead of a bare path switch. Start it with
 * [start] and stop it with [stop] (an Activity that shows the cards listens while in the foreground; CardService, the
 * WearableListenerService, keeps receiving when the app is backgrounded). The paths are the shared [WearPaths].
 *
 * @property callbacks - What to do per message.
 */
class MessageClientListener(private val callbacks: MessageListenerCallbacks) : MessageClient.OnMessageReceivedListener {

    /** Reads the message's path and body and calls the matching callback; unknown paths are ignored. */
    override fun onMessageReceived(event: MessageEvent) {
        val text = String(event.data, Charsets.UTF_8)
        when (event.path) {
            WearPaths.CARD -> Card.parse(text)?.let { callbacks.onCardReceived(it) }
            WearPaths.CLEAR -> JSONObject(text).optString("id").takeIf { it.isNotEmpty() }?.let { callbacks.onCardCleared(it) }
            WearPaths.ANSWERED -> {
                val o = JSONObject(text)
                callbacks.onAnswerResult(o.optString("id"), o.optInt("status", -1))
            }
        }
    }

    /** Starts listening (idempotent while the same listener is already added). */
    fun start(context: Context) {
        Wearable.getMessageClient(context).addListener(this)
    }

    /** Stops listening. */
    fun stop(context: Context) {
        Wearable.getMessageClient(context).removeListener(this)
    }
}
