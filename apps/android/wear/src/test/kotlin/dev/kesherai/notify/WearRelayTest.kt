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
        for (p in listOf("/kesher/answer", "/kesher/answer/seen", "/kesher/state", "/kesher/pc/ask", "/kesher/rpc")) assertTrue(p, WearRelay.allowed(p))
        for (p in listOf("/kesher/approval", "/kesher/answer/x", "/kesher/pc/address", "/kesher/rpc/result", "/kesher/rpc/x", "", null)) assertFalse(WearRelay.allowed(p))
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

    @Test
    fun relaysOnlyTheWatchScope() {
        assertEquals("api/watch/approvals", WearRelay.rpcPath("GET", "api/watch/approvals"))
        assertEquals("api/watch/approvals", WearRelay.rpcPath("GET", "/api/watch/approvals"))
        assertEquals("api/watch/status", WearRelay.rpcPath("GET", "api/watch/status"))
        assertEquals("api/watch/approvals/c1/req-12345678/approve", WearRelay.rpcPath("POST", "api/watch/approvals/c1/req-12345678/approve"))
        assertEquals("api/watch/approvals/c1/req-12345678/deny", WearRelay.rpcPath("POST", "/api/watch/approvals/c1/req-12345678/deny"))
        val refused = listOf(
            "GET" to "api/settings",
            "GET" to "api/watch/devices",
            "DELETE" to "api/watch/devices",
            "POST" to "api/watch/pair",
            "POST" to "api/watch/redeem",
            "POST" to "api/watch/approvals",
            "GET" to "api/watch/approvals/c1/r1/approve",
            "POST" to "api/watch/approvals/c1/r1/allow",
            "POST" to "api/watch/approvals/../../settings/x/deny",
            "POST" to "api/watch/approvals/c1/r1/deny?x=1",
            "POST" to "api/watch/approvals/c%2F1/r1/deny",
            "POST" to "api/watch/approvals/c1\\x/r1/deny",
            "GET" to "api/watch/approvals#x",
            "GET" to "//evil/api/watch/approvals",
            "PUT" to "api/watch/approvals",
            "GET" to "",
        )
        for ((m, p) in refused) assertNull("$m $p", WearRelay.rpcPath(m, p))
        assertNull(WearRelay.rpcPath(null, "api/watch/approvals"))
        assertNull(WearRelay.rpcPath("GET", null))
    }

    @Test
    fun readsARelayRequestAndBuildsItsResult() {
        val r = WearRelay.parseRpc(b("""{"id":"q1","method":"POST","path":"api/watch/approvals/c1/r1/deny"}"""))!!
        assertEquals("q1", r.id)
        assertEquals("POST", r.method)
        assertEquals("api/watch/approvals/c1/r1/deny", r.path)
        assertEquals("GET", WearRelay.parseRpc(b("""{"id":"q2","path":"api/watch/status"}"""))!!.method)
        assertNull(WearRelay.parseRpc(b("""{"id":"q3","method":"GET","path":"api/settings"}""")))
        assertNull(WearRelay.parseRpc(b("""{"id":"${"x".repeat(200)}","path":"api/watch/status"}""")))
        assertNull(WearRelay.parseRpc(b("nope")))
        assertEquals("q3", WearRelay.rpcId(b("""{"id":"q3","method":"GET","path":"api/settings"}""")))
        assertEquals("", WearRelay.rpcId(b("nope")))
        val o = JSONObject(WearRelay.rpcResult("q1", 403, null))
        assertEquals("q1", o.getString("id"))
        assertEquals(403, o.getInt("status"))
        assertEquals("", o.getString("body"))
        assertEquals(WearRelay.MAX_RPC_BODY, JSONObject(WearRelay.rpcResult("q1", 200, "y".repeat(WearRelay.MAX_RPC_BODY + 10))).getString("body").length)
    }
}
