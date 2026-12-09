package dev.kesherai.wear

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import com.google.android.gms.wearable.Wearable
import org.json.JSONObject

/** Whether this watch app may show a notification now, and telling the phone so (apps/android/wear/CONTRACT.md `/kesher/state`). */
object Notices {
    /**
     * @param c - Any context of the app.
     * @param channel - The channel the card is posted on.
     * @return true when the app's notifications are on (the runtime permission on Wear OS 4+, and the app-level switch)
     *   and the channel was not muted by the user.
     */
    fun allowed(c: Context, channel: String): Boolean {
        if (Build.VERSION.SDK_INT >= 33 && c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        if (!NotificationManagerCompat.from(c).areNotificationsEnabled()) return false
        val ch = c.getSystemService(NotificationManager::class.java).getNotificationChannel(channel)
        return ch == null || ch.importance != NotificationManager.IMPORTANCE_NONE
    }

    /** Sends the state to every connected node (the phone is the only one that listens). Called when the app opens. */
    fun report(c: Context, allowed: Boolean) {
        val data = JSONObject().put("notif", allowed).toString().toByteArray(Charsets.UTF_8)
        Wearable.getNodeClient(c).connectedNodes.addOnSuccessListener { nodes ->
            for (n in nodes) Wearable.getMessageClient(c).sendMessage(n.id, WearPaths.STATE, data)
        }
    }
}
