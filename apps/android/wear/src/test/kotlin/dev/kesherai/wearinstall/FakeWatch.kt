package dev.kesherai.wearinstall

import dev.kesherai.wearinstall.core.AdbClient
import dev.kesherai.wearinstall.core.AdbMessage
import java.io.InputStream
import java.io.OutputStream
import java.io.PipedInputStream
import java.io.PipedOutputStream

/**
 * An in-memory connection between the phone side (the code under test) and a fake watch running on its own thread.
 * No sockets, no sleeps: each side blocks on the other's pipe.
 */
class Wire {
    private val toWatch = PipedOutputStream()
    private val fromPhone = PipedInputStream(toWatch, 1 shl 20)
    private val toPhone = PipedOutputStream()
    private val fromWatch = PipedInputStream(toPhone, 1 shl 20)

    /** The watch's ends. */
    val watchIn: InputStream get() = fromPhone
    val watchOut: OutputStream get() = toPhone

    /** The phone's ends, as an adb transport; TLS is a no-op that is only counted. */
    var tlsStarted = 0
    val transport = object : AdbClient.Transport {
        override fun `in`(): InputStream = fromWatch
        override fun out(): OutputStream = toWatch
        override fun startTls() { tlsStarted++ }
    }
    val phoneIn: InputStream get() = fromWatch
    val phoneOut: OutputStream get() = toWatch

    /** Closes the watch's side (the watch hangs up). */
    fun hangUp() { toPhone.close() }
}

/** Runs [body] as the watch on a thread; [join] rethrows anything it failed with. */
class WatchThread(body: () -> Unit) {
    @Volatile private var error: Throwable? = null
    private val thread = Thread { try { body() } catch (t: Throwable) { error = t } }.apply { isDaemon = true; start() }
    fun join() { thread.join(); error?.let { throw it } }
}

fun AdbMessage.send(out: OutputStream) { out.write(encode()); out.flush() }
fun readMsg(input: InputStream): AdbMessage = AdbMessage.read(input, AdbMessage.MAX_DATA)
