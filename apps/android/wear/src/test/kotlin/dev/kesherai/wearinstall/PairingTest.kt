package dev.kesherai.wearinstall

import dev.kesherai.wearinstall.core.Pairing
import dev.kesherai.wearinstall.core.PairingWatchSide
import dev.kesherai.wearinstall.core.Problem
import dev.kesherai.wearinstall.core.WearInstallException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.InputStream
import java.io.OutputStream
import java.security.SecureRandom

/** Pairing with a code, against a fake watch that runs adbd's side of the exchange. */
class PairingTest {
    private val exported = ByteArray(64) { it.toByte() }
    private val key = "QUFBQQ== KesherAI phone\u0000".toByteArray()

    private fun channel(wire: Wire) = object : Pairing.Channel {
        override fun `in`(): InputStream = wire.phoneIn
        override fun out(): OutputStream = wire.phoneOut
        override fun exportKeyingMaterial(label: String, length: Int): ByteArray {
            assertEquals("adb-label\u0000", label)
            return exported.copyOf(length)
        }
    }

    private fun pairWith(watchCode: String, phoneCode: String): Pair<Throwable?, ByteArray?> {
        val wire = Wire()
        var got: ByteArray? = null
        val watch = WatchThread {
            got = PairingWatchSide.serve(wire.watchIn, wire.watchOut, watchCode, exported, "watch-key\u0000".toByteArray())
            if (got == null) wire.hangUp()
        }
        val err = runCatching { Pairing.pair(channel(wire), phoneCode, key, SecureRandom()) }.exceptionOrNull()
        watch.join()
        return err to got
    }

    @Test fun rightCodePairsAndTheWatchGetsOurKey() {
        val (err, got) = pairWith("482910", "482 910")
        assertEquals(null, err)
        assertTrue(String(got!!).startsWith("QUFBQQ== KesherAI phone"))
    }

    @Test fun wrongCodeIsExplained() {
        val (err, got) = pairWith("482910", "482911")
        assertEquals(null, got)
        assertEquals(Problem.WRONG_CODE, (err as WearInstallException).problem)
    }

    @Test fun aCodeMustBeSixDigits() {
        val err = runCatching { Pairing.pair(channel(Wire()), "12a45", key, SecureRandom()) }.exceptionOrNull()
        assertEquals(Problem.WRONG_CODE, (err as WearInstallException).problem)
    }
}
