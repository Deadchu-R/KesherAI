package dev.kesherai.wearinstall.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.math.BigInteger

/** Byte layouts: ADB messages, pairing packets, peer info, the adb public key. */
class FramingTest {
    @Test fun adbMessageLayout() {
        val m = AdbMessage.withString(AdbMessage.OPEN, 1, 0, "exec:id")
        val b = m.encode()
        assertEquals(24 + 8, b.size)
        assertArrayEquals("OPEN".toByteArray(), b.copyOfRange(0, 4)) // the command reads as ASCII, little-endian
        assertEquals(8, b[12].toInt())
        assertEquals(AdbMessage.checksum(m.payload, 0, m.payload.size), java.nio.ByteBuffer.wrap(b, 16, 4).order(java.nio.ByteOrder.LITTLE_ENDIAN).int)
        val back = AdbMessage.read(ByteArrayInputStream(b), AdbMessage.MAX_DATA)
        assertEquals(AdbMessage.OPEN, back.command)
        assertEquals("exec:id", back.text())
    }

    @Test fun adbMessageRejectsBadMagicAndOversize() {
        val b = AdbMessage(AdbMessage.WRTE, 1, 2, ByteArray(10)).encode()
        b[20] = (b[20] + 1).toByte()
        assertTrue(runCatching { AdbMessage.read(ByteArrayInputStream(b), 100) }.exceptionOrNull() is IOException)
        val big = AdbMessage(AdbMessage.WRTE, 1, 2, ByteArray(10)).encode()
        assertTrue(runCatching { AdbMessage.read(ByteArrayInputStream(big), 5) }.exceptionOrNull() is IOException)
    }

    @Test fun checksumIsTheUnsignedSum() {
        assertEquals(255 + 1 + 2, AdbMessage.checksum(byteArrayOf(-1, 1, 2), 0, 3))
    }

    @Test fun pairingPacketIsBigEndian() {
        val out = ByteArrayOutputStream()
        Pairing.writePacket(out, Pairing.TYPE_PEER_INFO, ByteArray(300))
        val b = out.toByteArray()
        assertArrayEquals(byteArrayOf(1, 1, 0, 0, 1, 44), b.copyOfRange(0, 6))
        assertEquals(300, Pairing.readPacket(ByteArrayInputStream(b), Pairing.TYPE_PEER_INFO).size)
        assertTrue(runCatching { Pairing.readPacket(ByteArrayInputStream(b), Pairing.TYPE_SPAKE2) }.exceptionOrNull() is WearInstallException)
    }

    @Test fun peerInfoIsTypeKeyPadding() {
        val p = Pairing.peerInfo("abc".toByteArray())
        assertEquals(8192, p.size)
        assertEquals(0, p[0].toInt())
        assertEquals('a'.code, p[1].toInt())
        assertEquals(0, p[4].toInt())
    }

    @Test fun gcmNoncesCountPerDirection() {
        val key = ByteArray(16) { 3 }
        val a = Pairing.Gcm(key)
        val b = Pairing.Gcm(key)
        val first = a.seal("one".toByteArray())
        val second = a.seal("two".toByteArray())
        assertEquals("one", String(b.open(first)!!))
        assertEquals("two", String(b.open(second)!!))
        assertEquals(null, Pairing.Gcm(key).open(second)) // the wrong counter fails the tag
    }

    @Test fun adbPublicKeyFormat() {
        // A fixed 2048-bit odd modulus (not a real key; the format only needs the numbers).
        val n = BigInteger.ONE.shiftLeft(2047).add(BigInteger.valueOf(0x10001))
        val e = BigInteger.valueOf(65537)
        val raw = AdbPublicKey.encode(n, e)
        assertEquals(524, raw.size)
        val bb = java.nio.ByteBuffer.wrap(raw).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        assertEquals(64, bb.int)
        val n0inv = bb.int.toLong() and 0xffffffffL
        // n0inv = -1 / n mod 2^32
        assertEquals(BigInteger.ONE.shiftLeft(32).subtract(BigInteger.ONE), n.multiply(BigInteger.valueOf(n0inv)).mod(BigInteger.ONE.shiftLeft(32)))
        assertEquals(65537, java.nio.ByteBuffer.wrap(raw, 520, 4).order(java.nio.ByteOrder.LITTLE_ENDIAN).int)
        val text = String(AdbPublicKey.withName(n, e, "KesherAI phone"))
        assertTrue(text.endsWith(" KesherAI phone\u0000"))
        assertEquals(700, text.indexOf(' '))
    }

    @Test fun signatureInputHasTheSha1Prefix() {
        val s = AdbPublicKey.signatureInput(ByteArray(20) { 1 })
        assertEquals(35, s.size)
        assertEquals(0x30, s[0].toInt())
        assertEquals(1, s[34].toInt())
    }
}
