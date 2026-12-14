package dev.kesherai.wear

import dev.kesherai.notify.core.WearRelay
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The watch's chat calls (WatchChats) and their match with the phone's relay rules (WearRelay). */
class WatchChatsTest {
    @Test
    fun buildsOnlyPathsThePhoneRelays() {
        assertEquals("api/watch/chats", WearRelay.rpcPath("GET", WatchChats.listPath()))
        assertEquals("api/watch/chats/c-1", WearRelay.rpcPath("GET", WatchChats.viewPath("c-1")!!))
        assertEquals("api/watch/chats/c-1/messages", WearRelay.rpcPath("POST", WatchChats.sendPath("c-1")!!))
        assertEquals("api/watch/chats/c-1/stop", WearRelay.rpcPath("POST", WatchChats.stopPath("c-1")!!))
        assertNull(WatchChats.viewPath("../x"))
        assertNull(WatchChats.sendPath(""))
        assertNull(WatchChats.stopPath("a/b"))
    }

    @Test
    fun theRequestIsWhatThePhoneReads() {
        val req = WatchChats.request("q1", "POST", WatchChats.sendPath("c1")!!, "on my way")
        val rpc = WearRelay.parseRpc(req.toByteArray(Charsets.UTF_8))!!
        assertEquals("q1", rpc.id)
        assertEquals("on my way", rpc.text)
        assertEquals("on my way", JSONObject(WearRelay.rpcBody(rpc)).getString("text"))
        val get = JSONObject(WatchChats.request("q2", "GET", WatchChats.listPath()))
        assertFalse(get.has("text"))
        // The phone's result goes back through WatchChats.parseResult.
        val res = WatchChats.parseResult(WearRelay.rpcResult("q2", 200, """{"chats":[]}"""))!!
        assertEquals("q2", res.id)
        assertTrue(res.ok)
        assertFalse(WatchChats.parseResult(WearRelay.rpcResult("q3", -1, null))!!.ok)
        assertNull(WatchChats.parseResult("nope"))
        assertNull(WatchChats.parseResult("{}"))
    }

    @Test
    fun cleansWhatWasSaid() {
        assertEquals("hi", WatchChats.cleanText("  hi "))
        assertNull(WatchChats.cleanText("   "))
        assertNull(WatchChats.cleanText(null))
        assertEquals(WatchChats.MAX_TEXT, WatchChats.cleanText("x".repeat(WatchChats.MAX_TEXT + 50))!!.length)
        assertEquals(WearRelay.MAX_TEXT, WatchChats.MAX_TEXT)
    }

    @Test
    fun readsTheListAndTheView() {
        val rows = WatchChats.parseList("""{"chats":[{"id":"c1","title":"Plan","at":"2026-12-12T10:00:00Z","busy":true},{"id":"bad/id","title":"x"},{"id":"c2","title":"${"t".repeat(90)}"}]}""")
        assertEquals(listOf("c1", "c2"), rows.map { it.id })
        assertTrue(rows[0].busy)
        assertEquals(60, rows[1].title.length)
        assertEquals(emptyList<WatchChats.Row>(), WatchChats.parseList("nope"))
        val v = WatchChats.parseView("""{"id":"c1","title":"Plan","busy":false,"messages":[{"role":"user","text":"hi"},{"role":"tool","text":"x"},{"role":"assistant","text":""},{"role":"assistant","text":"hello"}]}""")
        assertNotNull(v)
        assertEquals(listOf(true, false), v!!.messages.map { it.fromUser })
        assertEquals("hello", v.messages[1].text)
        assertNull(WatchChats.parseView("""{"id":"../x"}"""))
        assertNull(WatchChats.parseView("nope"))
    }

    @Test
    fun namesWhatWentWrong() {
        assertEquals(R.string.chats_refused, WatchChats.failure(403))
        assertEquals(R.string.chats_gone, WatchChats.failure(404))
        assertEquals(R.string.chats_busy, WatchChats.failure(409))
        assertEquals(R.string.chats_too_long, WatchChats.failure(413))
        assertEquals(R.string.chats_unreachable, WatchChats.failure(-1))
        assertEquals(R.string.failed, WatchChats.failure(500))
    }
}
