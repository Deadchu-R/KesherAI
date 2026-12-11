package dev.kesherai.wearinstall

import dev.kesherai.wearinstall.core.InstallFlow
import dev.kesherai.wearinstall.core.InstallFlow.Status
import dev.kesherai.wearinstall.core.InstallFlow.Step
import dev.kesherai.wearinstall.core.Problem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The guided steps: order, what each needs before Next, back / retry, and where errors lead. */
class InstallFlowTest {
    private fun at(step: Step): InstallFlow {
        val f = InstallFlow()
        f.network(true)
        while (f.step() != step) {
            when (f.step()) {
                Step.PAIR -> f.pairedOk()
                else -> {}
            }
            assertTrue("can move on from ${f.step()}", f.next())
        }
        return f
    }

    @Test fun walksAllStepsInOrder() {
        val f = InstallFlow()
        assertEquals(Step.WATCH, f.step())
        assertFalse(f.canBack())
        f.watch("Galaxy Watch")
        assertEquals(Status.DONE, f.status())
        assertTrue(f.next()); assertEquals(Step.DEVELOPER, f.step())
        assertTrue(f.next()); assertEquals(Step.NETWORK, f.step())
        assertFalse("needs Wi-Fi", f.canNext())
        f.network(true)
        assertEquals(Status.DONE, f.status())
        assertTrue(f.next()); assertEquals(Step.WIRELESS, f.step())
        f.address(false, "192.168.1.50", 41235)
        assertEquals("found on the network", Status.DONE, f.status())
        assertTrue(f.next()); assertEquals(Step.PAIR, f.step())
        assertFalse(f.canNext())
        f.working(); assertFalse(f.canBack())
        f.pairedOk()
        assertTrue(f.next()); assertEquals(Step.INSTALL, f.step())
        f.working()
        f.progress(50, 200); assertEquals(25, f.percent())
        f.installedOk()
        assertTrue(f.next()); assertEquals(Step.FINISH, f.step())
        assertFalse(f.canNext())
    }

    @Test fun noWatchFoundStillLetsTheUserGoOn() {
        val f = InstallFlow()
        f.watch(null)
        assertTrue(f.watchChecked())
        assertEquals(Status.IDLE, f.status())
        assertTrue(f.canNext())
    }

    @Test fun wrongCodeCanBeRetried() {
        val f = at(Step.PAIR)
        f.working()
        f.failed(Problem.WRONG_CODE, "closed")
        assertEquals(Status.ERROR, f.status())
        assertEquals(Problem.WRONG_CODE, f.problem())
        assertTrue(f.canBack())
        f.retry()
        assertEquals(Status.IDLE, f.status())
        assertEquals(null, f.problem())
    }

    @Test fun notPairedDuringInstallGoesBackToPairing() {
        val f = at(Step.INSTALL)
        f.working()
        f.failed(Problem.NOT_PAIRED, "TLS refused")
        assertEquals(Step.PAIR, f.step())
        assertFalse(f.paired())
        assertEquals(Problem.NOT_PAIRED, f.problem())
    }

    @Test fun alreadyPairedSkipsToInstall_andUpdateStartsOver() {
        val f = InstallFlow()
        f.network(true)
        repeat(4) { f.next() }
        assertEquals(Step.PAIR, f.step())
        f.skipPairing()
        assertEquals(Step.INSTALL, f.step())
        f.installedOk(); f.next()
        f.restart()
        assertEquals(Step.WATCH, f.step())
        assertFalse(f.installed())
        assertTrue("the Wi-Fi fact is kept", f.phoneOnWifi())
    }

    @Test fun askOnWatchClearsWhenDone_andBadAddressesAreIgnored() {
        val f = at(Step.INSTALL)
        f.working(); f.askingOnWatch()
        assertTrue(f.askOnWatch())
        f.installedOk()
        assertFalse(f.askOnWatch())
        f.address(true, "", 5)
        f.address(true, "10.0.0.2", 70000)
        assertEquals(0, f.pairPort())
        val before = f.revision()
        f.address(true, "10.0.0.2", 37000)
        assertEquals(37000, f.pairPort())
        assertTrue(f.revision() > before)
    }

    @Test fun leavingWifiOnTheNetworkStepExplainsWhy() {
        val f = at(Step.NETWORK)
        f.network(false)
        assertEquals(Problem.NOT_ON_WIFI, f.problem())
        assertFalse(f.canNext())
    }
}

/** Only local addresses are ever contacted. */
class LocalAddressTest {
    @Test fun privateAndLinkLocalOnly() {
        for (ok in listOf("192.168.1.50", "10.0.0.7", "172.16.4.1", "172.31.255.1", "169.254.3.3", "fe80::1%wlan0", "fd12:3456::9")) {
            assertTrue(ok, dev.kesherai.wearinstall.core.LocalAddress.isLocal(ok))
        }
        for (bad in listOf("8.8.8.8", "172.32.0.1", "192.169.0.1", "watch.example.com", "300.1.1.1", "2001:db8::1", "", "localhost", "fd::1", "fe8::1", "fc:1::2")) {
            assertFalse(bad, dev.kesherai.wearinstall.core.LocalAddress.isLocal(bad))
        }
    }

    @Test fun splitsWhatTheWatchShows() {
        val p = dev.kesherai.wearinstall.core.LocalAddress.split(" 192.168.1.50:41235 ")!!
        assertEquals("192.168.1.50", p[0]); assertEquals("41235", p[1])
        assertEquals(null, dev.kesherai.wearinstall.core.LocalAddress.split("192.168.1.50"))
        assertEquals(null, dev.kesherai.wearinstall.core.LocalAddress.split("192.168.1.50:99999"))
    }

    @Test fun verifyingThenVerifiedVersion_orMismatchIsAnError() {
        val f = at(Step.INSTALL)
        f.working()
        f.progress(200, 200)
        f.verifyingVersion()
        assertTrue(f.verifying()); assertEquals(Status.WORKING, f.status())
        f.installedOk("0.6.610 (412)")
        assertFalse(f.verifying()); assertEquals(Status.DONE, f.status())
        assertEquals("0.6.610 (412)", f.verifiedVersion())
        val g = at(Step.INSTALL)
        g.working(); g.verifyingVersion()
        g.failed(Problem.VERSION_MISMATCH, "watch has 400")
        assertFalse(g.verifying()); assertEquals(Status.ERROR, g.status())
        assertEquals("stays on install", Step.INSTALL, g.step())
        g.retry(); g.working()
        assertEquals("", g.verifiedVersion())
    }
}
