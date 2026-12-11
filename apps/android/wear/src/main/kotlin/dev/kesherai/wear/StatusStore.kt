package dev.kesherai.wear

import android.content.Context
import androidx.wear.tiles.TileService
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * The newest status line from the phone ([Status]), kept in the app's private storage so the Tile still has it after the
 * watch restarts the app. A status past its time limit is never shown ([Status.fresh]). Every new status asks the Tile and the
 * tasks complication to redraw (nothing polls).
 */
object StatusStore {
    private const val PREFS = "kesher_status"
    private const val KEY = "status"
    private val _status = MutableStateFlow<Status?>(null)
    @Volatile private var loaded = false

    /** The newest status, fresh or not (check [Status.fresh]). */
    val status: StateFlow<Status?> = _status

    /**
     * Loads the saved status once per process.
     *
     * @param c - Any context of the app.
     */
    @Synchronized
    fun attach(c: Context) {
        if (loaded) return
        loaded = true
        c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)?.let { _status.value = Status.parse(it, System.currentTimeMillis()) }
    }

    /** Keeps a new status and asks the Tile to redraw. */
    fun put(c: Context, s: Status) {
        attach(c)
        _status.value = s
        c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, s.toJson()).apply()
        try {
         val updater = TileService.getUpdater(c)
         updater.requestUpdate(PendingTileService::class.java)
         updater.requestUpdate(QuickLaunchTileService::class.java)
         } catch (_: Exception) {
         // No Tile added: nothing to redraw.
         }
        RunningComplicationService.refresh(c)
    }
}
