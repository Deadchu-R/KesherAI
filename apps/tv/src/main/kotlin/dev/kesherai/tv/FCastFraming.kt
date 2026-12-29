package dev.kesherai.tv

import java.io.InputStream
import java.io.OutputStream

/** FCast opcodes the receiver uses. */
object Op {
    const val PING = 11
    const val PONG = 12
    /** FCompanion: a chunk of a local file the phone or computer serves. */
    const val FILE_CHUNK = 40
}

const val FCAST_PORT = 46899
const val PING_INTERVAL_MS = 3_000L
const val PING_TIMEOUT_MS = 6_000L
const val MAX_FRAME = 4 * 1024 * 1024

class Frame(val op: Int, val body: ByteArray)

/** Writes one frame: size (opcode + body) as 4 bytes little-endian, the opcode, then the body. */
fun writeFrame(out: OutputStream, op: Int, body: ByteArray = ByteArray(0)) {
    val size = body.size + 1
    out.write(byteArrayOf(size.toByte(), (size shr 8).toByte(), (size shr 16).toByte(), (size shr 24).toByte(), op.toByte()))
    out.write(body)
    out.flush()
}

/** Reads one frame; null at a clean end of stream. Refuses sizes over [MAX_FRAME]. */
fun readFrame(input: InputStream): Frame? {
    val h = ByteArray(4)
    if (!readFully(input, h, true)) return null
    val size = (h[0].toInt() and 0xff) or ((h[1].toInt() and 0xff) shl 8) or ((h[2].toInt() and 0xff) shl 16) or ((h[3].toInt() and 0xff) shl 24)
    if (size < 1 || size > MAX_FRAME) throw java.io.IOException("bad frame size " + size)
    val rest = ByteArray(size)
    readFully(input, rest, false)
    return Frame(rest[0].toInt() and 0xff, rest.copyOfRange(1, size))
}

private fun readFully(input: InputStream, buf: ByteArray, eofOk: Boolean): Boolean {
    var n = 0
    while (n < buf.size) {
        val r = input.read(buf, n, buf.size - n)
        if (r < 0) {
            if (eofOk && n == 0) return false
            throw java.io.EOFException()
        }
        n += r
    }
    return true
}

/** Keepalive: ping every 3 s, dead when nothing arrived for 6 s. Pure, so tests can drive the clock. */
class Keepalive(private var lastSeen: Long) {
    private var lastPing = lastSeen
    fun heard(now: Long) { lastSeen = now }
    fun shouldPing(now: Long): Boolean {
        val due = now - lastPing >= PING_INTERVAL_MS
        if (due) lastPing = now
        return due
    }
    fun timedOut(now: Long): Boolean = now - lastSeen >= PING_TIMEOUT_MS
}
