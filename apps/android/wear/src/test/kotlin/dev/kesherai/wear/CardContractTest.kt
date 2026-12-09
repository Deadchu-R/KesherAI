package dev.kesherai.wear

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The shared Data Layer fixture (src/test/resources/watch-contract.json, apps/android/wear/CONTRACT.md): the computer's
 * test (packages/core/src/watch-card.test.ts) checks it builds these cards; this one checks the watch reads them.
 */
class CardContractTest {
    private val fx = JSONObject(javaClass.classLoader!!.getResource("watch-contract.json")!!.readText())

    @Test fun messagePathsMatch() {
        val p = fx.getJSONObject("paths")
        assertEquals(p.getString("card"), WearPaths.CARD)
        assertEquals(p.getString("clear"), WearPaths.CLEAR)
        assertEquals(p.getString("answer"), WearPaths.ANSWER)
        assertEquals(p.getString("seen"), WearPaths.SEEN)
        assertEquals(p.getString("answered"), WearPaths.ANSWERED)
        assertEquals(p.getString("status"), WearPaths.STATUS)
        assertEquals(p.getString("state"), WearPaths.STATE)
    }

    @Test fun answerAndOpenLinkMatch() {
        val a = fx.getJSONObject("answer")
        assertEquals(JSONObject(a.getString("json")).toMap(), JSONObject(Card.answer(a.getString("id"), a.getString("path"))).toMap())
        val o = fx.getJSONObject("openUrl")
        assertEquals(o.getString("url"), Card.openUrl(o.getString("path")))
    }

    @Test fun everyFixtureCardReadsAsExpected() {
        val cases = fx.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val k = cases.getJSONObject(i)
            val name = k.getString("name")
            val w = k.getJSONObject("watch")
            val c = Card.parse(k.getJSONObject("card").toString())
            assertNotNull(name, c)
            assertEquals(name, w.getJSONArray("kinds").toList(), c!!.buttons.map { it.kind })
            assertEquals(name, w.getBoolean("high"), c.high)
            assertEquals(name, w.getBoolean("phoneOnly"), c.phoneOnly)
            assertEquals(name, w.getString("open"), c.open)
            assertEquals(name, c, Card.parse(c.toJson()))
        }
    }

    @Test fun invalidCardsAreRefused() {
        val bad = fx.getJSONArray("invalid")
        for (i in 0 until bad.length()) assertNull(bad.getString(i), Card.parse(bad.getString(i)))
    }

    @Test fun everyFixtureStatusReadsAsExpected() {
        val cases = fx.getJSONObject("status").getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val k = cases.getJSONObject(i)
            val name = k.getString("name")
            val w = k.getJSONObject("watch")
            val s = Status.parse(k.getJSONObject("json").toString())
            assertNotNull(name, s)
            assertEquals(name, w.getInt("tasks"), s!!.tasks)
            assertEquals(name, w.getInt("approvals"), s.approvals)
            assertEquals(name, w.getBoolean("quiet"), s.quiet)
            assertEquals(name, w.getString("short"), s.short)
            assertEquals(name, w.getString("tasksShort"), s.tasksShort)
            assertEquals(name, w.getString("lineEn"), s.line(hebrew = false))
            assertEquals(name, w.getString("lineHe"), s.line(hebrew = true))
            assertEquals(name, w.getLong("until"), s.until)
            assertEquals(name, s, Status.parse(s.toJson()))
        }
    }

    @Test fun invalidStatusesAreRefused() {
        val bad = fx.getJSONObject("status").getJSONArray("invalid")
        for (i in 0 until bad.length()) assertNull(bad.getString(i), Status.parse(bad.getString(i)))
    }
}
