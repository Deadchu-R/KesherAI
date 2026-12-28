package dev.kesherai.tv.core

import java.io.InputStream
import java.net.URLDecoder

/** A parsed request. Header names are lower case. */
data class Request(val method: String, val path: String, val headers: Map<String, String>, val body: String = "") {
    /** The fields of a `application/x-www-form-urlencoded` body. */
    fun form(): Map<String, String> = try {
        body.split('&').filter { '=' in it }.associate {
            val (key, value) = it.split('=', limit = 2)
            URLDecoder.decode(key, "UTF-8") to URLDecoder.decode(value, "UTF-8")
        }
    } catch (e: IllegalArgumentException) {
        emptyMap()
    }
}

/** A response: status, content type and body. */
class Response(val status: Int, val type: String, val body: ByteArray) {
    val text: String get() = String(body, Charsets.UTF_8)

    fun bytes(): ByteArray {
        val head = "HTTP/1.1 $status ${REASONS[status] ?: "Error"}\r\n" +
            "Content-Type: $type\r\nContent-Length: ${body.size}\r\nConnection: close\r\n" +
            "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n" +
            "Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
            "base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n\r\n"
        return head.toByteArray(Charsets.US_ASCII) + body
    }

    companion object {
        private val REASONS = mapOf(
            200 to "OK", 400 to "Bad Request", 401 to "Unauthorized", 403 to "Forbidden", 404 to "Not Found",
            405 to "Method Not Allowed", 409 to "Conflict", 429 to "Too Many Requests",
        )
    }
}

/** Reads one request with hard limits; null for anything malformed, oversized or too slow. */
object HttpReader {
    const val MAX_HEAD = 8 * 1024
    const val MAX_BODY = 2 * 1024
    const val MAX_MILLIS = 5_000L

    fun read(input: InputStream, clock: () -> Long = System::currentTimeMillis): Request? {
        val deadline = clock() + MAX_MILLIS
        val head = StringBuilder()
        while (!head.endsWith("\r\n\r\n")) {
            val next = input.read()
            if (next < 0 || head.length >= MAX_HEAD || clock() > deadline) return null
            head.append(next.toChar())
        }
        val lines = head.toString().trimEnd().split("\r\n")
        val first = lines[0].split(' ')
        if (first.size != 3 || !first[2].startsWith("HTTP/1.") || !first[1].startsWith("/")) return null
        val headers = HashMap<String, String>()
        for (line in lines.drop(1)) {
            val colon = line.indexOf(':')
            if (colon <= 0) return null
            val name = line.substring(0, colon).lowercase()
            // A repeated header could let one check read one value and another the other.
            if (headers.put(name, line.substring(colon + 1).trim()) != null) return null
        }
        if ("transfer-encoding" in headers) return null
        val length = headers["content-length"]?.let { it.toIntOrNull() ?: return null } ?: 0
        if (length < 0 || length > MAX_BODY) return null
        val body = ByteArray(length)
        var got = 0
        while (got < length) {
            val count = input.read(body, got, length - got)
            if (count < 0 || clock() > deadline) return null
            got += count
        }
        return Request(first[0], first[1].substringBefore('?'), headers, String(body, Charsets.UTF_8))
    }
}
