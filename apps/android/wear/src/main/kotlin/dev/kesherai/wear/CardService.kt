package dev.kesherai.wear

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import org.json.JSONObject

/**
 * Receives the phone's messages: a card (`/kesher/approval`), its removal (`/kesher/approval/clear`), the result of
 * an answer (`/kesher/answered`, {id, status}), the status line (`/kesher/status`) and the computer's address for direct
 * pairing (`/kesher/pc/address`), and the answers to the watch's chat calls (`/kesher/rpc/result`). The watch sleeps in between; a card posts a heads-up notification that
 * opens the app on the card.
 */
class CardService : WearableListenerService() {
    override fun onMessageReceived(event: MessageEvent) {
        val text = String(event.data, Charsets.UTF_8)
        when (event.path) {
            // The phone is told "shown" only when the notification really could be posted: a watch with notifications
            // blocked used to say "shown" anyway, so the phone held its own copy back for 24 h and nothing arrived.
            PATH_CARD -> Card.parse(text)?.let { val shown = show(it); reportState(event.sourceNodeId, shown); if (shown) acknowledge(event.sourceNodeId, it.id) }
            PATH_STATUS -> Status.parse(text, System.currentTimeMillis())?.let { StatusStore.put(this, it) }
            // The computer's home address for direct pairing (never a key); kept encrypted with the watch's key.
            // The Data Layer calls this on a background thread, so waiting for the small write is fine.
            WatchPairing.PC_ADDRESS -> WatchPairing.parseAddress(text)?.let { kotlinx.coroutines.runBlocking { WatchKey.saveBase(this@CardService, it) } }
            // The answer to a chat call the watch asked the phone to relay (ChatRelay waits for it).
            WatchChats.RPC_RESULT -> ChatRelay.take(text)
            PATH_CLEAR -> JSONObject(text).optString("id").takeIf { it.isNotEmpty() }?.let { CardStore.remove(this, it); NotificationManagerCompat.from(this).cancel(it, 0) }
            PATH_ANSWERED -> {
                val o = JSONObject(text)
                val status = o.optInt("status", -1)
                if (status in 200..299 || status == 410) { CardStore.remove(this, o.optString("id")); NotificationManagerCompat.from(this).cancel(o.optString("id"), 0) }
                CardStore.note.value = when (status) { in 200..299 -> R.string.sent; 410 -> R.string.already; else -> R.string.failed }
            }
        }
    }

    /** Tells the phone this card was shown, so it can keep its own bridged copy off the watch (for 24 h). */
    private fun acknowledge(node: String, id: String) {
        Wearable.getMessageClient(this).sendMessage(node, PATH_SEEN, JSONObject().put("id", id).toString().toByteArray(Charsets.UTF_8))
    }

    /** Tells the phone whether this app may show notifications now ([Notices.allowed]); the phone keeps it for its checks. */
    private fun reportState(node: String, allowed: Boolean) {
        // A card that could not be shown lets the phone's note bridge again (and one that could keeps it out).
        Notices.bridging(this, allowed)
        Wearable.getMessageClient(this).sendMessage(node, PATH_STATE, JSONObject().put("notif", allowed).toString().toByteArray(Charsets.UTF_8))
    }

    /** @return true when the heads-up notification was posted (the card itself is stored either way, for the app screen). */
    private fun show(c: Card): Boolean {
        CardStore.put(this, c)
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.notif_title), NotificationManager.IMPORTANCE_HIGH))
        if (!Notices.allowed(this, CHANNEL)) return false
        val open = PendingIntent.getActivity(this, c.id.hashCode(), Intent(this, MainActivity::class.java).putExtra("id", c.id), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(c.title)
            .setContentText(c.question ?: getString(R.string.notif_title))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(open)
            .apply { c.expiresAt?.let { setTimeoutAfter(maxOf(1L, it - System.currentTimeMillis())) } }
            .build()
        return try { NotificationManagerCompat.from(this).notify(c.id, 0, n); true } catch (_: SecurityException) { false /* notifications off: the app still shows the card */ }
    }

    companion object {
        const val PATH_CARD = WearPaths.CARD
        const val PATH_CLEAR = WearPaths.CLEAR
        const val PATH_ANSWERED = WearPaths.ANSWERED
        const val PATH_STATUS = WearPaths.STATUS
        const val PATH_ANSWER = WearPaths.ANSWER
        const val PATH_SEEN = WearPaths.SEEN
        const val PATH_STATE = WearPaths.STATE
        const val CAPABILITY_PHONE = "kesher_phone"
        private const val CHANNEL = "approvals"
    }
}
