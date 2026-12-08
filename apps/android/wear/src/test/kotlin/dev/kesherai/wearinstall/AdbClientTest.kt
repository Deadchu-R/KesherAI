package dev.kesherai.wearinstall

import dev.kesherai.wearinstall.core.AdbClient
import dev.kesherai.wearinstall.core.AdbMessage
import dev.kesherai.wearinstall.core.Problem
import dev.kesherai.wearinstall.core.WearInstallException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream

/** The ADB client against a fake watch: both connect styles, the install stream, and failures. */
class AdbClientTest {
    private val signer = object : AdbClient.Signer {
        override fun sign(token: ByteArray) = byteArrayOf(9, 9) + token
        override fun publicKey() = "KEY KesherAI phone\u0000".toByteArray()
    }

    /** The watch's side of connect: STLS (wireless debugging) or AUTH (older Wi-Fi debugging). */
    private fun watchConnect(w: Wire, tls: Boolean, acceptKey: Boolean = true): Boolean {
        val cnxn = readMsg(w.watchIn)
        assertEquals(AdbMessage.CNXN, cnxn.command)
        assertEquals("host::", cnxn.text())
        if (tls) {
            AdbMessage(AdbMessage.STLS, AdbMessage.STLS_VERSION, 0, null).send(w.watchOut)
            assertEquals(AdbMessage.STLS, readMsg(w.watchIn).command)
        } else {
            AdbMessage(AdbMessage.AUTH, AdbMessage.AUTH_TOKEN, 0, ByteArray(20) { 4 }).send(w.watchOut)
            val sig = readMsg(w.watchIn)
            assertEquals(AdbMessage.AUTH_SIGNATURE, sig.arg0)
            // Unknown signature: ask again, the phone then sends its public key and the watch shows "Allow?".
            AdbMessage(AdbMessage.AUTH, AdbMessage.AUTH_TOKEN, 0, ByteArray(20) { 5 }).send(w.watchOut)
            val key = readMsg(w.watchIn)
            assertEquals(AdbMessage.AUTH_RSAPUBLICKEY, key.arg0)
            if (!acceptKey) { w.hangUp(); return false }
        }
        AdbMessage.withString(AdbMessage.CNXN, AdbMessage.VERSION, 4096, "device::ro.product.name=watch;").send(w.watchOut)
        return true
    }

    /** The watch's side of `cmd package install -S`: reads the bytes, answers OKAY per chunk, prints [result]. */
    private fun watchInstall(w: Wire, result: String, received: ByteArrayOutputStream) {
        val open = readMsg(w.watchIn)
        assertEquals(AdbMessage.OPEN, open.command)
        val size = open.text().substringAfter("-S ").trim().toInt()
        assertTrue(open.text().startsWith("exec:cmd package install -r -S "))
        AdbMessage(AdbMessage.OKAY, 77, open.arg0, null).send(w.watchOut)
        while (received.size() < size) {
            val m = readMsg(w.watchIn)
            assertEquals(AdbMessage.WRTE, m.command)
            assertTrue("chunks respect the watch's limit", m.payload.size <= 4096)
            received.write(m.payload)
            AdbMessage(AdbMessage.OKAY, 77, open.arg0, null).send(w.watchOut)
        }
        AdbMessage(AdbMessage.WRTE, 77, open.arg0, result.toByteArray()).send(w.watchOut)
        assertEquals(AdbMessage.OKAY, readMsg(w.watchIn).command)
        AdbMessage(AdbMessage.CLSE, 77, open.arg0, null).send(w.watchOut)
        assertEquals(AdbMessage.CLSE, readMsg(w.watchIn).command)
    }

    @Test fun wirelessDebuggingInstall() {
        val w = Wire()
        val apk = ByteArray(10_000) { (it % 251).toByte() }
        val got = ByteArrayOutputStream()
        val watch = WatchThread { watchConnect(w, tls = true); watchInstall(w, "Success\n", got) }
        val progress = mutableListOf<Long>()
        val client = AdbClient(w.transport, signer, object : AdbClient.Listener {
            override fun progress(sent: Long, total: Long) { progress += sent }
        })
        client.connect()
        assertEquals("Success", client.install(ByteArrayInputStream(apk), apk.size.toLong()))
        watch.join()
        assertEquals(1, w.tlsStarted)
        assertTrue(apk.contentEquals(got.toByteArray()))
        assertEquals(listOf(4096L, 8192L, 10_000L), progress)
    }

    @Test fun olderWifiDebuggingAsksOnTheWatch() {
        val w = Wire()
        var asked = 0
        val watch = WatchThread { watchConnect(w, tls = false) }
        AdbClient(w.transport, signer, object : AdbClient.Listener { override fun askOnWatch() { asked++ } }).connect()
        watch.join()
        assertEquals(0, w.tlsStarted)
        assertEquals(1, asked)
    }

    @Test fun declinedOnTheWatch() {
        val w = Wire()
        val watch = WatchThread { watchConnect(w, tls = false, acceptKey = false) }
        val err = runCatching { AdbClient(w.transport, signer, null).connect() }.exceptionOrNull()
        watch.join()
        assertEquals(Problem.AUTH_DENIED, (err as WearInstallException).problem)
    }

    @Test fun installFailureIsMapped() {
        val w = Wire()
        val apk = ByteArray(100)
        val watch = WatchThread { watchConnect(w, tls = true); watchInstall(w, "Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]", ByteArrayOutputStream()) }
        val client = AdbClient(w.transport, signer, null)
        client.connect()
        val err = runCatching { client.install(ByteArrayInputStream(apk), 100) }.exceptionOrNull()
        watch.join()
        assertEquals(Problem.OTHER_SIGNATURE, (err as WearInstallException).problem)
    }

    @Test fun watchGoingAwayMidInstallIsDropped() {
        val w = Wire()
        val watch = WatchThread {
            watchConnect(w, tls = true)
            val open = readMsg(w.watchIn)
            AdbMessage(AdbMessage.OKAY, 77, open.arg0, null).send(w.watchOut)
            readMsg(w.watchIn)
            w.hangUp()
        }
        val client = AdbClient(w.transport, signer, null)
        client.connect()
        val err = runCatching { client.install(ByteArrayInputStream(ByteArray(9000)), 9000) }.exceptionOrNull()
        watch.join()
        assertEquals(Problem.DROPPED, (err as WearInstallException).problem)
    }

    @Test fun installOutputAndVersionParsing() {
        assertEquals(null, Problem.fromInstallOutput("Success"))
        assertEquals(Problem.NO_SPACE, Problem.fromInstallOutput("Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]"))
        assertEquals(Problem.DOWNGRADE, Problem.fromInstallOutput("Failure [INSTALL_FAILED_VERSION_DOWNGRADE]"))
        assertEquals(Problem.OLD_WATCH, Problem.fromInstallOutput("Failure [INSTALL_FAILED_OLDER_SDK]"))
        assertEquals(Problem.OTHER, Problem.fromInstallOutput("Failure [WHATEVER]"))
        assertEquals(412L, AdbClient.versionCodeIn("  Packages:\n    versionCode=412 minSdk=30 targetSdk=34\n"))
        assertEquals(-1L, AdbClient.versionCodeIn("Unable to find package"))
    }
}
