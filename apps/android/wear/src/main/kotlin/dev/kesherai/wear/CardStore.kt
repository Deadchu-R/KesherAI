package dev.kesherai.wear

import android.content.ComponentName
import android.content.Context
import androidx.wear.tiles.TileService
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceUpdateRequester
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray

/**
 * The open cards, newest first. Kept in the app's private storage (no backup) so the Tile, the complication and the
 * list agree after the watch restarts the app; a card is short-lived (its codes last 15 minutes) and pruned on load.
 * Every change pushes a refresh to the Tile and the complication (nothing polls).
 */
object CardStore {
    private const val PREFS = "kesher_cards"
    private const val KEY = "cards"
    private val _cards = MutableStateFlow<List<Card>>(emptyList())
    @Volatile private var loaded = false

    /** The open cards. */
    val cards: StateFlow<List<Card>> = _cards

    /** A one-line result of the last answer ("Sent", "Already answered"), shown once. */
    val note = MutableStateFlow<Int?>(null)

    /**
     * Loads the saved cards once per process (the service, the screen, the Tile and the complication all call it).
     *
     * @param c - Any context of the app.
     */
    @Synchronized
    fun attach(c: Context) {
        if (loaded) return
        loaded = true
        val raw = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return
        val list = try {
            val a = JSONArray(raw)
            (0 until a.length()).mapNotNull { Card.parse(a.optString(it)) }
        } catch (_: Exception) {
            emptyList()
        }
        _cards.value = Pending.prune(list, System.currentTimeMillis())
    }

    /** Adds or replaces the card for its ask (with a time limit, so a lost "clear" cannot leave it forever). */
    fun put(c: Context, card: Card) {
        attach(c)
        _cards.value = listOf(card.withDefaultExpiry(System.currentTimeMillis())) + _cards.value.filter { it.id != card.id }
        changed(c)
    }

    /** Removes an ask's card (answered, or cleared by the phone). */
    fun remove(c: Context, id: String) {
        attach(c)
        if (_cards.value.none { it.id == id }) return
        _cards.value = _cards.value.filter { it.id != id }
        changed(c)
    }

    /** Saves the list and asks the Tile and the complication to redraw. */
    private fun changed(c: Context) {
        val list = Pending.prune(_cards.value, System.currentTimeMillis())
        val a = JSONArray()
        list.forEach { a.put(it.toJson()) }
        c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, a.toString()).apply()
        try {
            val updater = TileService.getUpdater(c)
            updater.requestUpdate(PendingTileService::class.java)
            updater.requestUpdate(QuickLaunchTileService::class.java)
            ComplicationDataSourceUpdateRequester.create(c, ComponentName(c, PendingComplicationService::class.java)).requestUpdateAll()
        } catch (_: Exception) {
            // No Tile or complication added: nothing to redraw.
        }
    }
}
