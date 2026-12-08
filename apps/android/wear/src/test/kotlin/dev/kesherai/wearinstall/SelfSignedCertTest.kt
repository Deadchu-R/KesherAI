package dev.kesherai.wearinstall

import dev.kesherai.wearinstall.core.SelfSignedCert
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate

/** The hand-written certificate parses as X.509 and verifies with its own key. */
class SelfSignedCertTest {
    @Test fun parsesAndVerifies() {
        val keys = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        // Fixed dates (2026-01-01 and 2056-01-01): one UTCTime, one GeneralizedTime.
        val der = SelfSignedCert.build(keys, "KesherAI phone", BigInteger.valueOf(42), 1767225600000L, 2714083200000L)
        val cert = CertificateFactory.getInstance("X.509").generateCertificate(der.inputStream()) as X509Certificate
        cert.verify(keys.public)
        assertEquals(3, cert.version)
        assertEquals(BigInteger.valueOf(42), cert.serialNumber)
        assertTrue(cert.subjectX500Principal.name.contains("CN=KesherAI phone"))
        assertEquals(1767225600000L, cert.notBefore.time)
        assertEquals(2714083200000L, cert.notAfter.time)
        assertEquals(keys.public, cert.publicKey)
    }
}
