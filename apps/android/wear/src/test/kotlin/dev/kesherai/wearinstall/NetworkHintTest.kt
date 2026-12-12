package dev.kesherai.wearinstall

import dev.kesherai.wearinstall.core.NetworkHint
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same-Wi-Fi / VPN hint before pairing with the watch. */
class NetworkHintTest {
    @Test
    fun choosesFromWifiAndVpn() {
        assertEquals(NetworkHint.OK, NetworkHint.choose(true, false))
        assertEquals(NetworkHint.VPN_ON, NetworkHint.choose(true, true))
        assertEquals(NetworkHint.NO_WIFI, NetworkHint.choose(false, false))
        assertEquals(NetworkHint.NO_WIFI_VPN, NetworkHint.choose(false, true))
    }

    @Test
    fun flagsAWatchOnAnotherSubnet() {
        assertEquals(NetworkHint.OK, NetworkHint.choose(true, false, "192.168.1.20", 24, "192.168.1.50"))
        assertEquals(NetworkHint.OTHER_SUBNET, NetworkHint.choose(true, false, "192.168.1.20", 24, "192.168.2.50"))
        // Unknown addresses or prefix: no subnet hint.
        assertEquals(NetworkHint.OK, NetworkHint.choose(true, false, null, 24, "192.168.2.50"))
        assertEquals(NetworkHint.OK, NetworkHint.choose(true, false, "192.168.1.20", -1, "10.0.0.1"))
        assertEquals(NetworkHint.OK, NetworkHint.choose(true, false, "192.168.1.20", 24, ""))
        assertEquals(NetworkHint.OK, NetworkHint.choose(true, false, "192.168.1.20", 24, "fe80::1"))
        // Wi-Fi / VPN hints come first.
        assertEquals(NetworkHint.VPN_ON, NetworkHint.choose(true, true, "192.168.1.20", 24, "10.0.0.1"))
    }

    @Test
    fun subnetMath() {
        assertTrue(NetworkHint.sameSubnet("10.1.2.3", 8, "10.200.0.1"))
        assertFalse(NetworkHint.sameSubnet("10.1.2.3", 16, "10.2.0.1"))
        assertTrue(NetworkHint.sameSubnet("172.16.0.1", 0, "192.168.0.1"))
        assertFalse(NetworkHint.sameSubnet("192.168.1.1", 32, "192.168.1.2"))
        assertTrue(NetworkHint.sameSubnet("192.168.1.1", 33, "10.0.0.1"))
        assertTrue(NetworkHint.sameSubnet("300.1.1.1", 24, "10.0.0.1"))
    }

    @Test
    fun everyHintButOkHasHebrewAndEnglishWords() {
        assertEquals("", NetworkHint.OK.words(true))
        assertEquals("", NetworkHint.OK.words(false))
        for (h in NetworkHint.values()) {
            if (h == NetworkHint.OK) continue
            val he = h.words(true)
            val en = h.words(false)
            assertTrue("$h Hebrew", he.any { it in '֐'..'׿' })
            assertTrue("$h English", en.isNotEmpty() && en.none { it in '֐'..'׿' })
        }
        assertTrue(NetworkHint.VPN_ON.words(false).contains("VPN"))
    }
}
