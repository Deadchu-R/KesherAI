package dev.kesherai.notify

import dev.kesherai.notify.core.WearRelay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.json.JSONObject

/** The phone's relay rules for watch messages (WearRelay, used by WearAnswerService). */
class WearRelayTest {
    private fun b(s: String) = s.toByteArray(Charsets.UTF_8)

    @Test
    fun actsOnlyOnTheAllowlistedPaths() {
        for (p in listOf("/kesher/answer", "/kesher/answer/seen", "/kesher/state", "/kesher/pc/ask")) assertTrue(p, WearRelay.allowed(p))
        for (p in listOf("/kesher/approval", "/kesher/answer/x", "/kesher/pc/address", "", null)) assertFalse(WearRelay.allowed(p))
    }

    @Test
    fun readsAnAnswer() {
        val a = WearRelay.parseAnswer(b("""{"id":"a1","path":"api/quick-stop/x"}"""))!!
        assertEquals("a1", a.id)
        assertEquals("api/quick-stop/x", a.path)
        assertNull(WearRelay.parseAnswer(b("""{"id":"","path":"p"}""")))
        assertNull(WearRelay.parseAnswer(b("""{"id":"${"x".repeat(200)}","path":"p"}""")))
        assertNull(WearRelay.parseAnswer(b("""{"id":"a1"}""")))
        assertNull(WearRelay.parseAnswer(b("nope")))
        assertNull(WearRelay.parseAnswer(ByteArray(0)))
    }

    @Test
    fun readsSeenAndState() {
        assertEquals("a1", WearRelay.parseSeenId(b("""{"id":"a1"}""")))
        assertEquals("", WearRelay.parseSeenId(ByteArray(0)))
        assertEquals(false, WearRelay.parseState(b("""{"notif":false}""")))
        assertEquals(true, WearRelay.parseState(b("""{"notif":true}""")))
        assertNull(WearRelay.parseState(b("{}")))
    }

    @Test
    fun namesTheWatchAndMapsTheStatus() {
        assertEquals("api/quick-stop/x?via=watch", WearRelay.withVia("api/quick-stop/x"))
        assertEquals("api/quick-approve/x?d=allow&via=watch", WearRelay.withVia("api/quick-approve/x?d=allow"))
        assertEquals(410, WearRelay.answeredStatus(false, 200))
        assertEquals(200, WearRelay.answeredStatus(true, 200))
        assertEquals(-1, WearRelay.answeredStatus(true, -1))
    }

    @Test
    fun handsOverOnlyTheHomeOrigin() {
        assertEquals("http://192.168.1.5:7420", JSONObject(WearRelay.addressReply("http://192.168.1.5:7420/")!!).getString("base"))
        assertNull(WearRelay.addressReply(""))
        assertNull(WearRelay.addressReply(null))
        assertNull(WearRelay.addressReply("http://user:pw@pc"))
        assertNull(WearRelay.addressReply("javascript:alert(1)"))
    }
}
