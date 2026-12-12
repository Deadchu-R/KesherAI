package dev.kesherai.notify

import dev.kesherai.notify.core.WearRpcRules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The phone relays only the watch scope for the watch (WearRpcRules, in the notify plugin's pure-Java core). */
class WearRpcRulesTest {
    @Test fun allowsTheWatchScope() {
        assertEquals("api/watch/approvals", WearRpcRules.allowed("GET", "api/watch/approvals"))
        assertEquals("api/watch/approvals", WearRpcRules.allowed("GET", "/api/watch/approvals"))
        assertEquals("api/watch/status", WearRpcRules.allowed("GET", "api/watch/status"))
        assertEquals("api/watch/approvals/c1/req-12345678/approve", WearRpcRules.allowed("POST", "api/watch/approvals/c1/req-12345678/approve"))
        assertEquals("api/watch/approvals/c1/req-12345678/deny", WearRpcRules.allowed("POST", "/api/watch/approvals/c1/req-12345678/deny"))
    }

    @Test fun refusesEverythingElse() {
        val refused = listOf(
            "GET" to "api/settings",
            "GET" to "api/watch/devices",
            "DELETE" to "api/watch/devices",
            "POST" to "api/watch/pair",
            "POST" to "api/watch/approvals",
            "GET" to "api/watch/approvals/c1/r1/approve",
            "POST" to "api/watch/approvals/c1/r1/allow",
            "POST" to "api/watch/approvals/../../settings/x/deny",
            "POST" to "api/watch/approvals/c1/r1/deny?x=1",
            "POST" to "api/watch/approvals/c%2F1/r1/deny",
            "GET" to "api/watch/approvals#x",
            "GET" to "//evil/api/watch/approvals",
            "PUT" to "api/watch/approvals",
            "GET" to "",
        )
        for ((m, p) in refused) assertNull("$m $p", WearRpcRules.allowed(m, p))
        assertNull(WearRpcRules.allowed(null, "api/watch/approvals"))
        assertNull(WearRpcRules.allowed("GET", null))
    }
}
