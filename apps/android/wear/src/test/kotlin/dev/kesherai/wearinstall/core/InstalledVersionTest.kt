package dev.kesherai.wearinstall.core

import dev.kesherai.wearinstall.WatchThread
import dev.kesherai.wearinstall.Wire
import dev.kesherai.wearinstall.readMsg
import dev.kesherai.wearinstall.send
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Reading the installed version back from the watch, the check against what was sent, and the STLS bytes. */
class InstalledVersionTest {
    private val dump = """
        Packages:
          Package [dev.kesherai.app] (4f2a1b):
            userId=10123
            versionCode=412 minSdk=30 targetSdk=34
            versionName=0.6.610 (412)
            splits=[base]
    """.trimIndent()

    @Test fun dumpsysGivesCodeAndNameWithItsSpace() {
        val v = InstalledVersion.fromDumpsys(dump)
        assertEquals(412L, v.versionCode)
        assertEquals("0.6.610 (412)", v.versionName)
        assertEquals("0.6.610 (412)", v.label())
        assertEquals("0.6.610 (5)", InstalledVersion.fromDumpsys("versionCode=5\nversionName=0.6.610").label())
        // CRLF from some watches' shells does not leak into the name.
        assertEquals("0.6.610", InstalledVersion.fromDumpsys("versionCode=5\r\nversionName=0.6.610\r\n").versionName)
        assertEquals(-1L, InstalledVersion.fromDumpsys(null).versionCode)
        assertEquals("", InstalledVersion.fromDumpsys("Unable to find package: dev.kesherai.app").label())
    }

    @Test fun pmListMatchesTheExactPackageOnly() {
        val out = "package:dev.kesherai.app.debug versionCode:9\npackage:dev.kesherai.app versionCode:412\n"
        assertEquals(412L, InstalledVersion.fromPmList(out, "dev.kesherai.app").versionCode)
        assertEquals(-1L, InstalledVersion.fromPmList("package:dev.kesherai.app.debug versionCode:9", "dev.kesherai.app").versionCode)
        assertEquals(-1L, InstalledVersion.fromPmList("", "dev.kesherai.app").versionCode)
    }

    @Test fun verdicts() {
        val v = InstalledVersion.fromDumpsys(dump)
        assertEquals(InstalledVersion.Verdict.MATCH, v.check(412, "0.6.610 (412)", false))
        assertEquals(InstalledVersion.Verdict.MATCH, v.check(412, "", false))
        assertEquals(InstalledVersion.Verdict.MISMATCH, v.check(413, "0.6.611 (413)", false))
        assertEquals(InstalledVersion.Verdict.MISMATCH, v.check(412, "0.6.999 (412)", false))
        assertEquals(InstalledVersion.Verdict.UNKNOWN, v.check(-1, "", false))
        val none = InstalledVersion.fromDumpsys("")
        assertEquals(InstalledVersion.Verdict.NOT_INSTALLED, none.check(412, "", true))
        assertEquals(InstalledVersion.Verdict.UNKNOWN, none.check(412, "", false))
        // pm list has no name: the code alone decides.
        assertEquals(InstalledVersion.Verdict.MATCH, InstalledVersion.fromPmList("package:dev.kesherai.app versionCode:412", "dev.kesherai.app").check(412, "0.6.610 (412)", false))
        assertTrue(InstalledVersion.saysNotFound("Unable to find package: x"))
        assertFalse(InstalledVersion.saysNotFound(dump))
    }

    @Test fun stlsAndCnxnBytes() {
        // A_STLS: "STLS", version 0x01000000, arg1 0, no payload, checksum 0, magic = ~command.
        val b = AdbMessage(AdbMessage.STLS, AdbMessage.STLS_VERSION, 0, null).encode()
        assertEquals(24, b.size)
        assertArrayEquals("STLS".toByteArray(), b.copyOfRange(0, 4))
        val h = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(0x01000000, h.getInt(4))
        assertEquals(0, h.getInt(12))
        assertEquals(0, h.getInt(16))
        assertEquals(AdbMessage.STLS.inv(), h.getInt(20))
        // A_CNXN "host::\0" with version 0x01000001 and 1 MiB max data.
        val c = AdbMessage.withString(AdbMessage.CNXN, AdbMessage.VERSION, AdbMessage.MAX_DATA, "host::").encode()
        assertArrayEquals("CNXN".toByteArray(), c.copyOfRange(0, 4))
        val ch = ByteBuffer.wrap(c).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(0x01000001, ch.getInt(4))
        assertEquals(1024 * 1024, ch.getInt(8))
        assertEquals(7, ch.getInt(12))
        assertEquals(AdbMessage.checksum("host::\u0000".toByteArray(), 0, 7), ch.getInt(16))
        assertEquals(0, c[c.size - 1].toInt())
        // A_CLSE and A_OKAY round-trip with their stream ids.
        for (cmd in intArrayOf(AdbMessage.OKAY, AdbMessage.CLSE)) {
            val back = AdbMessage.read(ByteArrayInputStream(AdbMessage(cmd, 3, 77, null).encode()), 16)
            assertEquals(cmd, back.command); assertEquals(3, back.arg0); assertEquals(77, back.arg1)
        }
    }

    @Test fun verifyInstalledAsksTheWatch() {
        val w = Wire()
        val watch = WatchThread {
            readMsg(w.watchIn) // CNXN
            AdbMessage.withString(AdbMessage.CNXN, AdbMessage.VERSION, 4096, "device::").send(w.watchOut)
            val open = readMsg(w.watchIn)
            assertEquals(AdbMessage.OPEN, open.command)
            assertTrue(open.text().startsWith("exec:dumpsys package dev.kesherai.app | grep "))
            AdbMessage(AdbMessage.OKAY, 50, open.arg0, null).send(w.watchOut)
            AdbMessage(AdbMessage.WRTE, 50, open.arg0, "    versionCode=412 minSdk=30\n    versionName=0.6.610 (412)\n".toByteArray()).send(w.watchOut)
            assertEquals(AdbMessage.OKAY, readMsg(w.watchIn).command)
            AdbMessage(AdbMessage.CLSE, 50, open.arg0, null).send(w.watchOut)
            assertEquals(AdbMessage.CLSE, readMsg(w.watchIn).command)
        }
        val signer = object : AdbClient.Signer {
            override fun sign(token: ByteArray) = token
            override fun publicKey() = ByteArray(0)
        }
        val client = AdbClient(w.transport, signer, null)
        client.connect()
        val v = client.verifyInstalled("dev.kesherai.app", 412, "0.6.610 (412)")
        watch.join()
        assertEquals(InstalledVersion.Verdict.MATCH, v.verdict)
        assertEquals(412L, v.version.versionCode)
    }
}
