package dev.kesherai.wearinstall

import dev.kesherai.wearinstall.core.AdbService
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The watch's mDNS records and the typed "ip:port" fallback: only adb's services, local addresses and real ports. */
class AdbServiceTest {
    @Test
    fun normalizesTheWaysAndroidSpellsTheType() {
        assertEquals(AdbService.PAIRING_TYPE, AdbService.normalizeType("._adb-tls-pairing._tcp"))
        assertEquals(AdbService.PAIRING_TYPE, AdbService.normalizeType("_adb-tls-pairing._tcp."))
        assertEquals(AdbService.CONNECT_TYPE, AdbService.normalizeType("_ADB-TLS-CONNECT._tcp.local."))
        assertNull(AdbService.normalizeType("_adb._tcp"))
        assertNull(AdbService.normalizeType("_http._tcp"))
        assertNull(AdbService.normalizeType(null))
    }

    @Test
    fun acceptsALocalPairingRecord() {
        val s = AdbService.fromRecord("._adb-tls-pairing._tcp", "192.168.1.50", 37099)!!
        assertTrue(s.pairing)
        assertEquals("192.168.1.50", s.host)
        assertEquals(37099, s.port)
        assertEquals("192.168.1.50:37099", s.toString())
    }

    @Test
    fun acceptsAConnectRecordWithInetAddressSlash() {
        val s = AdbService.fromRecord("_adb-tls-connect._tcp", "/10.0.0.7", 41235)!!
        assertFalse(s.pairing)
        assertEquals("10.0.0.7", s.host)
    }

    @Test
    fun rejectsPublicAddressesBadPortsAndOtherServices() {
        assertNull(AdbService.fromRecord(AdbService.CONNECT_TYPE, "8.8.8.8", 5555))
        assertNull(AdbService.fromRecord(AdbService.CONNECT_TYPE, "watch.local", 5555))
        assertNull(AdbService.fromRecord(AdbService.CONNECT_TYPE, "192.168.1.5", 0))
        assertNull(AdbService.fromRecord(AdbService.CONNECT_TYPE, "192.168.1.5", 70000))
        assertNull(AdbService.fromRecord("_http._tcp", "192.168.1.5", 80))
        assertNull(AdbService.fromRecord(AdbService.CONNECT_TYPE, null, 5555))
    }

    @Test
    fun manualFallbackParsesWhatTheWatchShows() {
        val s = AdbService.fromTyped(" 192.168.1.50:41235 ", false)!!
        assertEquals("192.168.1.50", s.host)
        assertEquals(41235, s.port)
        assertFalse(s.pairing)
        val v6 = AdbService.fromTyped("[fe80::1%wlan0]:41235", true)!!
        assertEquals("fe80::1%wlan0", v6.host)
        assertTrue(v6.pairing)
        assertEquals("[fe80::1%wlan0]:41235", v6.toString())
    }

    @Test
    fun manualFallbackRejectsNonLocalOrMalformed() {
        assertNull(AdbService.fromTyped("1.2.3.4:5555", false))
        assertNull(AdbService.fromTyped("192.168.1.50", false))
        assertNull(AdbService.fromTyped("192.168.1.50:", false))
        assertNull(AdbService.fromTyped("192.168.1.50:99999", false))
        assertNull(AdbService.fromTyped("192.168.1.300:5555", false))
        assertNull(AdbService.fromTyped("", false))
        assertNull(AdbService.fromTyped(null, false))
    }

    @Test
    fun validPortRange() {
        assertFalse(AdbService.validPort(0))
        assertTrue(AdbService.validPort(1))
        assertTrue(AdbService.validPort(65535))
        assertFalse(AdbService.validPort(65536))
    }
}
