package dev.kesherai.tv

/** AI Canvas cards on the TV: a card is a title, a body and an optional action. Pure logic, JVM-tested. */
data class CanvasCard(val id: String, val title: String, val body: String, val action: String? = null)

object CanvasCards {
    /** Keep only cards with an id and a title; drop blanks. */
    fun clean(cards: List<CanvasCard>): List<CanvasCard> =
        cards.filter { it.id.isNotBlank() && it.title.isNotBlank() }

    /** The card at a focus index, or null when the focus is out of range. */
    fun at(cards: List<CanvasCard>, focus: Int): CanvasCard? =
        cards.getOrNull(focus.coerceIn(0, cards.lastIndex.coerceAtLeast(0)))

    /** The action to run for a card, or null when it has none. */
    fun actionFor(card: CanvasCard?): String? = card?.action?.takeIf { it.isNotBlank() }
}
