package dev.kesherai.wearinstall

import dev.kesherai.wearinstall.core.Ed25519
import dev.kesherai.wearinstall.core.Hex
import dev.kesherai.wearinstall.core.Spake2
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigInteger

/** SPAKE2 must match BoringSSL (the watch's adbd) byte for byte. */
class Spake2Test {
    private val client = "adb pair client\u0000".toByteArray()
    private val server = "adb pair server\u0000".toByteArray()

    @Test fun matchesBoringSslAsAlice() {
        // Recorded against BoringSSL's SPAKE2 (spake25519.cc) acting as Bob with the same password.
        val pw = Hex.decode("b28b8bc31180b9039833c3fe2eeaafe95af9421a9094ee228824c982d587890d1735ce974031470d123f84f5d2c9361e2ac345b467322044c475a9dbda036ac2618d109c4d61")
        val rnd = Hex.decode("e2a55f657b9d6f9c6942a408f6e0b689c9aed67efa7a27d04ee6051de5406bbfcd3a9890b6c74e98389437d7aa6142a397592506b6816949bab9fe745267c06c")
        val alice = Spake2(Spake2.Role.ALICE, client, server)
        assertEquals("7c83e1abb4e0fc87a0dde8021887a37a8ed6d61186e0f81f57c55752d8fee68d", Hex.encode(alice.generateMessage(pw, rnd)))
        val key = alice.processMessage(Hex.decode("9bae1b56f414a4eb787283d0aa11b8feeb3e37fa425c57227d4bddb88c933683"))
        assertEquals("85ef75d6148227927f06b4ebb195783246099cec73fae9aa13ce7ccecbaeb1801c0f010ac4f08297b021c24a12cedbd0f3d2bdda32182934ea1ee36fcfd3db69", Hex.encode(key))
    }

    @Test fun maskPointsAreBoringSslsMAndN() {
        // The x / y coordinates BoringSSL lists next to the encodings.
        val m = Ed25519.decode(Hex.decode("5ada7e4bf6ddd9adb6626d32131c6b5c51a1e347a3478f53cfcf441b88eed12e"))
        val n = Ed25519.decode(Hex.decode("10e3df0ae37d8e7a99b5fe74b44672103dbddcbd06af680d71329a11693bc778"))
        val ym = BigInteger("21177308356423958466833845032658859666296341766942662650232962324899758529114")
        val yn = BigInteger("54629554431565467720832445949441049581317094546788069926228343916274969994000")
        assertEquals(Hex.encode(Ed25519.toLittleEndian(ym, 32)).substring(0, 62), Hex.encode(m.encode()).substring(0, 62))
        assertEquals(Hex.encode(Ed25519.toLittleEndian(yn, 32)).substring(0, 62), Hex.encode(n.encode()).substring(0, 62))
        // The base point times the group order is the neutral element.
        assertEquals(Hex.encode(Ed25519.IDENTITY.encode()), Hex.encode(Ed25519.BASE.multiply(Ed25519.L).encode()))
    }

    private fun run(pwA: ByteArray, pwB: ByteArray): Pair<ByteArray, ByteArray> {
        val a = Spake2(Spake2.Role.ALICE, client, server)
        val b = Spake2(Spake2.Role.BOB, server, client)
        val ma = a.generateMessage(pwA, ByteArray(64) { (it * 7 + 1).toByte() })
        val mb = b.generateMessage(pwB, ByteArray(64) { (it * 13 + 5).toByte() })
        return a.processMessage(mb) to b.processMessage(ma)
    }

    @Test fun samePasswordSameKey_otherPasswordOtherKey() {
        val (ka, kb) = run("123456".toByteArray(), "123456".toByteArray())
        assertTrue(ka.contentEquals(kb))
        val (xa, xb) = run("123456".toByteArray(), "123457".toByteArray())
        assertFalse(xa.contentEquals(xb))
    }

    @Test fun rejectsAMessageThatIsNotAPoint() {
        val a = Spake2(Spake2.Role.ALICE, client, server)
        a.generateMessage("1".toByteArray(), ByteArray(64))
        // y = 2 has no x on edwards25519.
        val bad = ByteArray(32).also { it[0] = 2 }
        assertTrue(runCatching { a.processMessage(bad) }.exceptionOrNull() is IllegalArgumentException)
    }
}
