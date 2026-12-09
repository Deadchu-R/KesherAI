package dev.kesherai.wear

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The status line the Tile shows (the phone passes the computer's JSON on; the words are already written). */
class StatusTest {
    private val json = """{"v":1,"tasks":2,"approvals":1,"quiet":true,"short":"2▶ 1!",
        "line":{"he":"שקט עד 07:00","en":"Quiet until 07:00"},"until":10000}"""

    @Test fun readsTheCountsAndPicksTheLanguage() {
        val s = Status.parse(json)!!
        assertEquals(2, s.tasks)
        assertEquals(1, s.approvals)
        assertTrue(s.quiet)
        assertEquals("2▶ 1!", s.short)
        assertEquals("Quiet until 07:00", s.line(hebrew = false))
        assertEquals("שקט עד 07:00", s.line(hebrew = true))
        assertTrue(Status.isHebrew("iw") && Status.isHebrew("he") && !Status.isHebrew("en"))
    }

    @Test fun isNotShownAfterItsTimeLimit() {
        val s = Status.parse(json)!!
        assertTrue(s.fresh(9999))
        assertFalse(s.fresh(10000))
        assertEquals(1000L, s.freshForMs(9500))
        assertEquals(4000L, s.freshForMs(6000))
        assertEquals(0L, s.freshForMs(10000))
    }

    @Test fun tasksOnlyTextFollowsTheCountAndFreshness() {
        val s = Status.parse(json)!!
        assertEquals("2", s.tasksShort)
        assertEquals("2", s.tasksText(9999))
        assertEquals("-", s.tasksText(10000))
        assertEquals("9+", Status.parse(json.replace("\"tasks\":2", "\"tasks\":30"))!!.tasksShort)
        assertEquals("5", Status.parse(json.replace("\"short\"", "\"tasksShort\":\"5\",\"short\""))!!.tasksShort)
        assertEquals("a saved status keeps it", s, Status.parse(s.toJson()))
    }

    @Test fun refusesWhatItDoesNotKnow() {
        assertNull(Status.parse(json.replace("\"v\":1", "\"v\":2")))
        assertNull(Status.parse(json.replace("\"tasks\":2,", "")))
        assertNull(Status.parse(json.replace("\"tasks\":2", "\"tasks\":-1")))
        assertNull(Status.parse(json.replace("\"until\":10000", "\"until\":0")))
        assertNull(Status.parse(json.replace("\"line\"", "\"lines\"")))
        assertNull(Status.parse("not json"))
    }

    @Test fun cutsLongText() {
        val long = "x".repeat(500)
        val s = Status.parse(json.replace("Quiet until 07:00", long).replace("2▶ 1!", "y".repeat(40)))!!
        assertEquals(120, s.line(hebrew = false).length)
        assertEquals(12, s.short.length)
    }

    @Test fun refusesAnUnbelievableTimeLimit() {
        val now = 1_000_000_000_000L
        fun at(until: Long) = Status.parse(json.replace("\"until\":10000", "\"until\":$until"), now)
        assertTrue(at(now + 60_000) != null)
        assertTrue("a minute back is a clock difference", at(now - 60_000) != null)
        assertNull(at(now - 60_001))
        assertTrue(at(now + Status.MAX_AHEAD_MS) != null)
        assertNull(at(now + Status.MAX_AHEAD_MS + 1))
        assertTrue("without a clock it is not checked", Status.parse(json) != null)
        assertTrue(Status.saneUntil(now, now) && !Status.saneUntil(now + 9L * 24 * 60 * 60_000, now))
    }
}
