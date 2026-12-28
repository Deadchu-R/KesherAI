package dev.kesherai.tv

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.IBinder
import dev.kesherai.tv.core.Api
import dev.kesherai.tv.core.Pairing
import dev.kesherai.tv.core.Server
import dev.kesherai.tv.core.TokenStore
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.SocketException

/** Runs the server while another app is on the screen. */
class ServerService : Service() {
    private var server: Server? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel("server", "Kesher TV", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        startForeground(
            1,
            Notification.Builder(this, "server")
                .setSmallIcon(R.drawable.icon)
                .setContentTitle(getString(R.string.running))
                .setContentIntent(open)
                .build(),
        )
        if (server == null) {
            val api = Api(
                AndroidTv(applicationContext),
                pairing(applicationContext),
                { name -> assets.open(name).use { it.readBytes() } },
                { addresses().map { "$it:$port" }.toSet() },
            )
            server = Server(api).also {
                it.start(PREFERRED_PORT)
                port = it.port
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        server?.stop()
        server = null
        port = 0
        super.onDestroy()
    }

    companion object {
        private const val PREFERRED_PORT = 47800

        /** The port the server listens on; 0 while it is not running. */
        @Volatile
        var port = 0
            private set

        private var shared: Pairing? = null

        /** One pairing state for the screen and the server. */
        @Synchronized
        fun pairing(context: Context): Pairing = shared ?: Pairing(PreferenceTokens(context)).also { shared = it }

        /** This TV's IPv4 addresses on the home network, Wi-Fi and cable first. */
        fun addresses(): List<String> = try {
            NetworkInterface.getNetworkInterfaces().toList()
                .filter { it.isUp && !it.isLoopback }
                .sortedBy { if (it.name.startsWith("wlan") || it.name.startsWith("eth")) 0 else 1 }
                .flatMap { it.inetAddresses.toList() }
                .filter { it is Inet4Address && it.isSiteLocalAddress }
                .mapNotNull { it.hostAddress }
        } catch (e: SocketException) {
            emptyList()
        }
    }
}

private class PreferenceTokens(context: Context) : TokenStore {
    private val preferences = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)
    override fun load(): String? = preferences.getString("token", null)
    override fun save(hash: String?) {
        preferences.edit().putString("token", hash).apply()
    }
}
