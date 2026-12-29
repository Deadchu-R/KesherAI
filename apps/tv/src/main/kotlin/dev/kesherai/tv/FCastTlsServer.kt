package dev.kesherai.tv

import java.net.SocketTimeoutException
import java.security.KeyStore
import java.security.MessageDigest
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket

/** TLS 1.3-only FCast receiver. [keyStore] holds the receiver's self-signed key; its SHA-256 is the `fp` TXT value. */
class FCastTlsServer(
    private val keyStore: KeyStore,
    private val password: CharArray,
    private val onChunk: (ByteArray) -> Unit,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    @Volatile private var server: SSLServerSocket? = null
    private var thread: Thread? = null

    fun fingerprint(alias: String): String {
        val cert = keyStore.getCertificate(alias).encoded
        return MessageDigest.getInstance("SHA-256").digest(cert).joinToString("") { b -> String.format("%02x", b) }
    }

    fun start() {
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
        kmf.init(keyStore, password)
        val ctx = SSLContext.getInstance("TLSv1.3")
        ctx.init(kmf.keyManagers, null, null)
        val s = ctx.serverSocketFactory.createServerSocket(FCAST_PORT) as SSLServerSocket
        s.enabledProtocols = arrayOf("TLSv1.3")
        server = s
        val t = Thread({
            while (!s.isClosed) {
                try {
                    (s.accept() as SSLSocket).use { serve(it) }
                } catch (_: Exception) {
                }
            }
        }, "fcast-tls")
        t.isDaemon = true
        t.start()
        thread = t
    }

    fun stop() {
        server?.close()
        server = null
        thread?.interrupt()
        thread = null
    }

    private fun serve(sock: SSLSocket) {
        sock.soTimeout = 500
        val input = sock.inputStream
        val out = sock.outputStream
        val ka = Keepalive(clock())
        while (!sock.isClosed) {
            val now = clock()
            if (ka.timedOut(now)) return
            if (ka.shouldPing(now)) writeFrame(out, Op.PING)
            val f = try {
                readFrame(input) ?: return
            } catch (_: SocketTimeoutException) {
                continue
            }
            ka.heard(clock())
            when (f.op) {
                Op.PING -> writeFrame(out, Op.PONG)
                Op.FILE_CHUNK -> onChunk(f.body)
            }
        }
    }
}
