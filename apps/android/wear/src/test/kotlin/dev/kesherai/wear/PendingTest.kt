package dev.kesherai.wear

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The count the Tile and the complication show. */
class PendingTest {
    private fun card(id: String, expiresAt: Long?, high: Boolean = false) =
        Card(id, "t-$id", null, high, expiresAt, listOf(Button("deny", "Deny", "p", false)))

    @Test fun countsOnlyCardsNotExpired() {
        val cards = listOf(card("a", 2000), card("b", 500), card("c", null))
        assertEquals(2, Pending.count(cards, 1000))
        assertEquals(0, Pending.count(emptyList(), 1000))
    }

    @Test fun freshUntilTheNextExpiry() {
        assertEquals(1000L, Pending.freshForMs(listOf(card("a", 2000), card("b", 5000)), 1000))
        assertEquals("at least a second", 1000L, Pending.freshForMs(listOf(card("a", 1200)), 1000))
        assertEquals(Pending.IDLE_REFRESH_MS, Pending.freshForMs(listOf(card("a", 500)), 1000))
    }

    @Test fun shortTextCapsAndMarksThePhone() {
        assertEquals("0", Pending.shortText(emptyList(), 0))
        assertEquals("2!", Pending.shortText(listOf(card("a", null), card("b", null, high = true)), 0))
        assertEquals("9+", Pending.shortText((1..12).map { card("$it", null) }, 0))
    }

    @Test fun newestIsTheFirstOpenOne_pruneDropsLongExpired() {
        val cards = listOf(card("old", 500), card("a", 5000))
        assertEquals("a", Pending.newest(cards, 1000)!!.id)
        assertNull(Pending.newest(listOf(card("old", 500)), 1000))
        assertEquals(listOf("a", "n"), Pending.prune(listOf(card("old", 0), card("a", 20_000), card("n", null)), 70_000).map { it.id })
    }
}
