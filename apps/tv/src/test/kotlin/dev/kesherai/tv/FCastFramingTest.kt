package dev.kesherai.tv

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class FCastFramingTest {
    @Test fun frameRoundTrip() {
        val o = ByteArrayOutputStream()
        writeFrame(o, Op.FILE_CHUNK, byteArrayOf(1, 2, 3))
        val f = readFrame(ByteArrayInputStream(o.toByteArray()))!!
        assertEquals(Op.FILE_CHUNK, f.op)
        assertEquals(listOf<Byte>(1, 2, 3), f.body.toList())
    }

    @Test fun keepaliveTimes() {
        val k = Keepalive(0)
        assertFalse(k.shouldPing(2_999))
        assertTrue(k.shouldPing(3_000))
        assertFalse(k.timedOut(5_999))
        assertTrue(k.timedOut(6_000))
        k.heard(6_000)
        assertFalse(k.timedOut(11_999))
    }
}
