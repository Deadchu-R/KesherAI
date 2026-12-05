package dev.kesherai.wear

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The watch's reading of the phone's card (the same JSON packages/core/src/watch-card.ts builds). */
class CardTest {
    private val json = """{"v":1,"id":"c1","title":"Run a command?","q":"Delete the build folder?","risk":"high","expiresAt":5000,
        "buttons":[{"kind":"approve","label":"Approve","path":"api/quick-approve/x?d=allow","hold":true},{"kind":"deny","label":"Deny","path":"api/quick-approve/x?d=deny","hold":false}]}"""

    @Test fun parsesAndPutsDenyFirst() {
        val c = Card.parse(json)!!
        assertEquals(listOf("deny", "approve"), c.buttons.map { it.kind })
        assertEquals("Delete the build folder?", c.question)
        assertTrue(c.high)
        assertEquals(Card.HOLD_HIGH_MS, c.holdMs())
        assertEquals("Deny", c.deny()!!.label)
    }

    @Test fun refusesUnknownVersionOrMissingParts() {
        assertNull(Card.parse(json.replace("\"v\":1", "\"v\":2")))
        assertNull(Card.parse("""{"v":1,"id":"","buttons":[]}"""))
        assertNull(Card.parse("""{"v":1,"id":"a","buttons":[]}"""))
        assertNull(Card.parse("not json"))
    }

    @Test fun expiredCardUsesNothing_lockedWatchRefusesApproveOnly() {
        val c = Card.parse(json)!!
        val deny = c.buttons[0]
        val approve = c.buttons[1]
        assertTrue(c.usable(deny, 1000, true))
        assertTrue(c.usable(approve, 1000, false))
        assertFalse(c.usable(approve, 1000, true))
        assertFalse(c.usable(deny, 5000, false))
        assertFalse(c.usable(approve, 5000, false))
    }

    @Test fun highAndNormalRiskBothUseOneAndHalfSecondHold() {
              assertEquals(1500L, Card.parse(json)!!.holdMs())
              assertEquals(1500L, Card.parse(json.replace("high", "normal"))!!.holdMs())
          }

    @Test fun answerIsIdAndPath() {
        assertEquals("""{"id":"c1","path":"p"}""", Card.answer("c1", "p"))
    }
}
