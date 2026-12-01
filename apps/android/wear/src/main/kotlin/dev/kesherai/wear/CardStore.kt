package dev.kesherai.wear

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** The open cards, newest first, in memory: a card is short-lived (its codes last 15 minutes), so nothing is saved. */
object CardStore {
    private val _cards = MutableStateFlow<List<Card>>(emptyList())
    /** The open cards. */
    val cards: StateFlow<List<Card>> = _cards

    /** A one-line result of the last answer ("Sent", "Already answered"), shown once. */
    val note = MutableStateFlow<Int?>(null)

    /** Adds or replaces the card for its ask. */
    fun put(c: Card) {
        _cards.value = listOf(c) + _cards.value.filter { it.id != c.id }
    }

    /** Removes an ask's card (answered, or cleared by the phone). */
    fun remove(id: String) {
        _cards.value = _cards.value.filter { it.id != id }
    }
}
