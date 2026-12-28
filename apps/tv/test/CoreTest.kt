package dev.kesherai.tv.core

import java.net.InetAddress
import java.net.Socket
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CoreTest {
    private var now = 1_000_000L
    private val store = MemoryStore()
    private val pairing = Pairing(store, clock = { now })
    private val tv = FakeTv()
    private val host = "192.168.1.20:47800"
    private val api = Api(tv, pairing, { name -> name.toByteArray() }, { setOf(host) })

    private fun get(path: String, token: String? = null, extra: Map<String, String> = emptyMap()): Response {
        val auth = if (token == null) emptyMap() else mapOf("authorization" to "Bearer $token")
        return api.handle(Request("GET", path, mapOf("host" to host) + auth + extra))
    }

    private fun post(path: String, body: String = "", token: String? = null, origin: String? = "http://$host"): Response {
        val headers = mutableMapOf("host" to host, "content-type" to "application/x-www-form-urlencoded;charset=UTF-8")
        if (origin != null) headers["origin"] = origin
        if (token != null) headers["authorization"] = "Bearer $token"
        return api.handle(Request("POST", path, headers, body))
    }

    private fun paired(): String = (pairing.pair(pairing.currentCode()!!) as PairResult.Paired).token

    @Test
    fun theCodeWorksOnceAndOnlyTheHashIsKept() {
        val code = pairing.currentCode()!!
        assertEquals(8, code.length)
        val token = (pairing.pair(" ${code.lowercase().chunked(4).joinToString(" ")} ") as PairResult.Paired).token
        assertNotEquals(token, store.hash)
        assertNull(pairing.currentCode())
        assertEquals(PairResult.Closed, pairing.pair(code))
        assertTrue(pairing.accepts(token))
        assertFalse(pairing.accepts(token.dropLast(1)))
        assertFalse(pairing.accepts(""))
        pairing.unpair()
        assertFalse(pairing.accepts(token))
    }

    @Test
    fun wrongTriesReplaceTheCodeAndLock() {
        val code = pairing.currentCode()!!
        repeat(Pairing.MAX_ATTEMPTS - 1) { assertEquals(PairResult.WrongCode, pairing.pair("AAAAAAAA")) }
        assertEquals(PairResult.Locked, pairing.pair("AAAAAAAA"))
        val next = pairing.currentCode()!!
        assertNotEquals(code, next)
        assertEquals(PairResult.Locked, pairing.pair(next))
        now += Pairing.LOCK_MS
        assertEquals(PairResult.WrongCode, pairing.pair(code))
        assertTrue(pairing.pair(next) is PairResult.Paired)
    }

    @Test
    fun aCodeExpires() {
        val code = pairing.currentCode()!!
        now += Pairing.CODE_LIFE_MS
        assertEquals(PairResult.WrongCode, pairing.pair(code))
    }

    @Test
    fun nothingUnderApiIsAnsweredWithoutTheToken() {
        val paths = listOf("state", "apps", "channels", "open-app", "open-channel", "film", "unpair", "nothing")
        for (path in paths) {
            assertEquals(401, get("/api/$path").status)
            assertEquals(401, post("/api/$path", "id=com.stremio.one").status)
            assertEquals(401, post("/api/$path", token = "guess").status)
        }
        assertTrue(tv.opened.isEmpty())
    }

    @Test
    fun hostAndOriginMustBeTheTv() {
        val token = paired()
        for (bad in listOf("evil.example", "evil.example:47800", "192.168.1.20", "")) {
            val request = Request("GET", "/api/apps", mapOf("host" to bad, "authorization" to "Bearer $token"))
            assertEquals(403, api.handle(request).status)
            assertEquals(403, api.handle(Request("GET", "/", mapOf("host" to bad))).status)
        }
        assertEquals(403, api.handle(Request("GET", "/", emptyMap())).status)
        assertEquals(403, post("/api/open-app", "id=com.stremio.one", token, origin = "http://evil.example").status)
        assertEquals(403, post("/api/open-app", "id=com.stremio.one", token, origin = null).status)
        assertEquals(403, get("/api/apps", token, mapOf("origin" to "null")).status)
        assertEquals(405, api.handle(Request("OPTIONS", "/api/apps", mapOf("host" to host))).status)
        assertTrue(tv.opened.isEmpty())
    }

    @Test
    fun onlyListedThingsAreOpened() {
        val token = paired()
        assertTrue(post("/api/open-app", "id=com.android.settings", token).text.contains("unknown_item"))
        assertTrue(post("/api/open-channel", "id=999", token).text.contains("unknown_item"))
        assertTrue(post("/api/open-channel", "id=x", token).text.contains("unknown_item"))
        assertEquals(400, post("/api/film", "target=browser&q=x", token).status)
        assertEquals(400, post("/api/film", "target=youtube&q=", token).status)
        assertEquals(400, post("/api/film", "target=youtube&q=" + "a".repeat(101), token).status)
        assertEquals(400, post("/api/film", "target=youtube&q=%zz", token).status)
        assertTrue(tv.opened.isEmpty())
        post("/api/open-app", "id=com.stremio.one", token)
        post("/api/open-channel", "id=7", token)
        post("/api/film", "target=stremio&q=The+Matrix%0A", token)
        assertEquals(listOf("app com.stremio.one", "channel 7", "film STREMIO The Matrix"), tv.opened)
    }

    @Test
    fun refusalsReachThePageAndNamesAreEscaped() {
        val token = paired()
        assertTrue(post("/api/film", "target=search&q=x", token).text.contains("background_blocked"))
        tv.channelsAllowed = false
        assertTrue(get("/api/channels", token).text.contains("no_channel_permission"))
        assertTrue(get("/api/apps", token).text.contains("Video <b>\\\"x\\\"</b>"))
    }

    @Test
    fun pairingThroughThePageAndUnpairing() {
        val code = pairing.currentCode()!!
        assertEquals(403, post("/pair", "code=$code", origin = null).status)
        val answer = post("/pair", "code=$code")
        assertEquals(200, answer.status)
        val token = answer.text.substringAfter("\"token\":\"").substringBefore('"')
        assertEquals(200, get("/api/state", token).status)
        assertEquals(409, post("/pair", "code=$code").status)
        post("/api/unpair", token = token)
        assertEquals(401, get("/api/state", token).status)
    }

    @Test
    fun theReaderRefusesOversizedAndAmbiguousRequests() {
        fun read(text: String) = HttpReader.read(text.byteInputStream())
        assertEquals("/api/apps", read("GET /api/apps?x=1 HTTP/1.1\r\nHost: a\r\n\r\n")!!.path)
        assertEquals("a=1", read("POST /x HTTP/1.1\r\nContent-Length: 3\r\n\r\na=1")!!.body)
        assertNull(read("GET / HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n"))
        assertNull(read("POST / HTTP/1.1\r\nContent-Length: 999999\r\n\r\n"))
        assertNull(read("POST / HTTP/1.1\r\nContent-Length: -1\r\n\r\n"))
        assertNull(read("POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n"))
        assertNull(read("GET / HTTP/1.1\r\nX: " + "a".repeat(9000) + "\r\n\r\n"))
        assertNull(read("GET http://a/ HTTP/1.1\r\n\r\n"))
        assertNull(read("GET / HTTP/1.1\r\n"))
    }

    @Test
    fun onlyHomeNetworkAddressesAndARealConnection() {
        assertTrue(Server.isLocal(InetAddress.getByName("192.168.1.5")))
        assertTrue(Server.isLocal(InetAddress.getByName("10.0.0.2")))
        assertFalse(Server.isLocal(InetAddress.getByName("8.8.8.8")))
        var port = 0
        val server = Server(Api(tv, pairing, { "page".toByteArray() }, { setOf("127.0.0.1:$port") }))
        server.start(0)
        port = server.port
        try {
            Socket("127.0.0.1", port).use {
                it.getOutputStream().write("GET / HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n\r\n".toByteArray())
                val reply = it.getInputStream().readBytes().decodeToString()
                assertTrue(reply.startsWith("HTTP/1.1 200"))
                assertTrue(reply.endsWith("\r\n\r\npage"))
            }
        } finally {
            server.stop()
        }
    }

    @Test
    fun theQrCodeHasTheExpectedShape() {
        val short = Qr.encode("http://192.168.1.20:47800/#ABCD2345")
        assertEquals(29, short.size)
        val finder = BooleanArray(7) { true }
        assertArrayEquals(finder, short[0].copyOfRange(0, 7))
        assertArrayEquals(finder, short[0].copyOfRange(22, 29))
        assertEquals(41, Qr.encode("a".repeat(106)).size)
    }
}
