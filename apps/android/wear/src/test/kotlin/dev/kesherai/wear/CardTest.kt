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

    private val normal = json.replace("\"risk\":\"high\"", "\"risk\":\"normal\"")

    @Test fun parsesAndPutsDenyFirst() {
        val c = Card.parse(normal)!!
        assertEquals(listOf("deny", "approve"), c.buttons.map { it.kind })
        assertEquals("Delete the build folder?", c.question)
        assertFalse(c.high)
        assertEquals(Card.HOLD_MS, c.holdMs())
        assertEquals("Deny", c.deny()!!.label)
    }

    @Test fun highRiskNeverKeepsAnApprove_offersThePhone() {
        val c = Card.parse(json)!!
        assertTrue(c.high)
        assertEquals(listOf("deny"), c.buttons.map { it.kind })
        assertTrue(c.phoneOnly)
    }

    @Test fun onlyAnAppPageIsOpened() {
        assertEquals("#/chat/c1", Card.parse(normal.replace("{\"v\":1,", "{\"v\":1,\"open\":\"#/chat/c1\","))!!.open)
        assertNull(Card.parse(normal.replace("{\"v\":1,", "{\"v\":1,\"open\":\"https://evil.example\","))!!.open)
    }

    @Test fun jsonRoundTripsAndGetsADefaultExpiry() {
        val c = Card.parse(normal)!!.copy(expiresAt = null)
        val d = c.withDefaultExpiry(100)
        assertEquals(100 + Card.DEFAULT_TTL_MS, d.expiresAt)
        assertEquals(d, Card.parse(d.toJson()))
        assertEquals(5000L, Card.parse(normal)!!.withDefaultExpiry(100).expiresAt)
    }

    @Test fun secondsLeftRoundsUpAndStopsAtZero() {
        val c = Card.parse(normal)!!
        assertEquals(5L, c.secondsLeft(1))
        assertEquals(0L, c.secondsLeft(9000))
        assertNull(c.copy(expiresAt = null).secondsLeft(1))
    }

    @Test fun refusesUnknownVersionOrMissingParts() {
        assertNull(Card.parse(json.replace("\"v\":1", "\"v\":2")))
        assertNull(Card.parse("""{"v":1,"id":"","buttons":[]}"""))
        assertNull(Card.parse("""{"v":1,"id":"a","buttons":[]}"""))
        assertNull(Card.parse("not json"))
    }

    @Test fun expiredCardUsesNothing_lockedWatchRefusesApproveOnly() {
        val c = Card.parse(normal)!!
        val deny = c.buttons[0]
        val approve = c.buttons[1]
        assertTrue(c.usable(deny, 1000, true))
        assertTrue(c.usable(approve, 1000, false))
        assertFalse(c.usable(approve, 1000, true))
        assertFalse(c.usable(deny, 5000, false))
        assertFalse(c.usable(approve, 5000, false))
    }

    @Test fun answerIsIdAndPath() {
        // Parsed, not compared as text: the order of the keys depends on the JSON library.
        val o = org.json.JSONObject(Card.answer("c1", "p"))
        assertEquals("c1", o.getString("id"))
        assertEquals("p", o.getString("path"))
        assertEquals(2, o.length())
    }

    @Test fun stopTaskIsHeldLikeAnApprove_andKeepsItsKind() {
        val stop = """{"v":1,"id":"agy-t1","title":"Task t1","risk":"normal","expiresAt":5000,"buttons":[{"kind":"stop","label":"Stop task","path":"api/quick-stop/x","hold":true}]}"""
        val c = Card.parse(stop)!!
        assertEquals(listOf("stop"), c.buttons.map { it.kind })
        assertTrue("a stop says yes: held, and never on a locked watch", c.buttons[0].isApprove)
        assertFalse(c.usable(c.buttons[0], 1000, approveBlocked = true))
        assertTrue(c.usable(c.buttons[0], 1000, approveBlocked = false))
        assertEquals(c, Card.parse(c.toJson()))
        // On a high-risk card it is dropped like any other yes: the card offers the phone.
        val high = Card.parse(stop.replace("\"normal\"", "\"high\""))!!
        assertTrue(high.buttons.isEmpty() && high.phoneOnly)
    }

    @Test fun anUnknownKindCountsAsAYes() {
        val c = Card.parse(normal.replace("\"kind\":\"approve\"", "\"kind\":\"launch\""))!!
        assertEquals(listOf("deny", "approve"), c.buttons.map { it.kind })
    }
}
