package dev.kesherai.wear

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.WearableListenerService

/**
 * Receives the phone's messages: a card (`/kesher/approval`), its removal (`/kesher/approval/clear`) and the result of
 * an answer (`/kesher/answered`, {id, status}). The watch sleeps in between; a card posts a heads-up notification that
 * opens the app on the card.
 */
class CardService : WearableListenerService() {
    private val handler by lazy { ApprovalHandler(this) }

    override fun onMessageReceived(event: MessageEvent) {
        handler.onMessage(event)
        // Show notification for new cards
        if (event.path == CardService.PATH_CARD) {
            Card.parse(String(event.data, Charsets.UTF_8))?.let { show(it) }
        }
    }

    private fun show(c: Card) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.notif_title), NotificationManager.IMPORTANCE_HIGH))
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
        try { NotificationManagerCompat.from(this).notify(c.id, 0, n) } catch (_: SecurityException) { /* notifications off: the app still shows the card */ }
    }

    companion object {
        const val PATH_CARD = WearPaths.CARD
        const val PATH_CLEAR = WearPaths.CLEAR
        const val PATH_ANSWERED = WearPaths.ANSWERED
        const val PATH_ANSWER = WearPaths.ANSWER
        const val PATH_SEEN = WearPaths.SEEN
        const val CAPABILITY_PHONE = "kesher_phone"
        private const val CHANNEL = "approvals"
    }
}
