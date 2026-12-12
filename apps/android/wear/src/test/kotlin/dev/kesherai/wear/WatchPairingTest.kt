package dev.kesherai.wear

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.json.JSONObject

/** Direct pairing on the watch: the code, the redeem answer, the address, the approvals list and the status rules. */
class WatchPairingTest {
    private val token = "kw_" + "A".repeat(43)

    @Test
    fun takesOnlyAnEightDigitCode() {
        assertEquals("12345678", WatchPairing.cleanCode("1234 5678"))
        assertEquals("12345678", WatchPairing.cleanCode("1234-5678"))
        assertNull(WatchPairing.cleanCode("1234567"))
        assertNull(WatchPairing.cleanCode("12345678a"))
    }

    @Test
    fun redeemBodyCarriesTheCodeAndAShortName() {
        val o = JSONObject(WatchPairing.redeemBody("12345678", "x".repeat(80)))
        assertEquals("12345678", o.getString("code"))
        assertEquals(40, o.getString("device").length)
        assertEquals("Watch", JSONObject(WatchPairing.redeemBody("12345678", " ")).getString("device"))
    }

    @Test
    fun keepsOnlyAWatchKey() {
        val ok = WatchPairing.parseRedeem("""{"id":"w1","token":"$token","computer":"desk"}""")
        assertEquals(WatchPairing.Paired("w1", token, "desk"), ok)
        assertNull(WatchPairing.parseRedeem("""{"id":"w1","token":"kd_${"A".repeat(43)}","computer":"desk"}"""))
        assertNull(WatchPairing.parseRedeem("""{"id":"","token":"$token"}"""))
        assertNull(WatchPairing.parseRedeem("not json"))
    }

    @Test
    fun acceptsOnlyAPlainHttpOrigin() {
        assertEquals("http://192.168.1.5:7420", WatchPairing.parseAddress("""{"base":"http://192.168.1.5:7420/app"}"""))
        assertEquals("https://pc.tail1234.ts.net", WatchPairing.originOf("https://pc.tail1234.ts.net/"))
        assertNull(WatchPairing.originOf("ftp://pc"))
        assertNull(WatchPairing.originOf("http://user@pc"))
        assertNull(WatchPairing.parseAddress("""{"base":""}"""))
    }

    @Test
    fun readsApprovalsAndDropsUnsafeIds() {
        val list = WatchPairing.parseApprovals(
            """{"approvals":[
              {"conversationId":"c1","requestId":"r1","title":"${"t".repeat(80)}","tool":"bash","risk":"low","at":5},
              {"conversationId":"c2","requestId":"r2","title":"b","tool":"browser","risk":"high","at":6},
              {"conversationId":"../x","requestId":"r3","title":"c","tool":"x","risk":"low","at":7},
              {"conversationId":"c4","requestId":"a/b","title":"d","tool":"x","risk":"low","at":8}
            ]}""",
        )
        assertEquals(2, list.size)
        assertEquals(60, list[0].title.length)
        assertFalse(list[0].high)
        assertTrue(list[1].high)
        assertTrue(WatchPairing.parseApprovals("{}").isEmpty())
    }

    @Test
    fun neverApprovesAHighRiskOneFromTheWatch() {
        val low = WatchPairing.Approval("c1", "r1", "t", "bash", false, 0)
        val high = low.copy(high = true)
        assertEquals("api/watch/approvals/c1/r1/approve", WatchPairing.answerPath(low, true))
        assertEquals("api/watch/approvals/c1/r1/deny", WatchPairing.answerPath(high, false))
        assertNull(WatchPairing.answerPath(high, true))
    }

    @Test
    fun forgetsTheKeyOnlyOn401() {
        assertTrue(WatchPairing.forgetsKey(401))
        for (s in listOf(200, 403, 410, 500, -1)) assertFalse(WatchPairing.forgetsKey(s))
        assertEquals(WatchPairing.Outcome.PAIR_AGAIN, WatchPairing.outcome(401))
        assertEquals(WatchPairing.Outcome.PHONE_ONLY, WatchPairing.outcome(403))
        assertEquals(WatchPairing.Outcome.ALREADY, WatchPairing.outcome(410))
        assertEquals(WatchPairing.Outcome.UNREACHABLE, WatchPairing.outcome(-1))
        assertEquals(WatchPairing.Outcome.OK, WatchPairing.outcome(204))
    }

    @Test
    fun redeemStatusesSayWhatToDo() {
        assertEquals(WatchPairing.Outcome.OK, WatchPairing.redeemOutcome(200))
        assertEquals(WatchPairing.Outcome.WRONG_CODE, WatchPairing.redeemOutcome(401))
        assertEquals(WatchPairing.Outcome.SAME_NETWORK, WatchPairing.redeemOutcome(403))
        assertEquals(WatchPairing.Outcome.REMOTE_OFF, WatchPairing.redeemOutcome(409))
        assertEquals(WatchPairing.Outcome.FAILED, WatchPairing.redeemOutcome(500))
    }
}
