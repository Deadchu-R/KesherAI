package dev.kesherai.tv.core

import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** A very small HTTP server for the home network: one request per connection, a few at a time. */
class Server(private val api: Api) {
    private var socket: ServerSocket? = null
    private var pool: ThreadPoolExecutor? = null

    val port: Int get() = socket?.localPort ?: 0

    /** Listens on [preferred], or on any free port when it is taken. */
    fun start(preferred: Int) {
        val listening = try {
            ServerSocket(preferred)
        } catch (e: IOException) {
            ServerSocket(0)
        }
        val workers = ThreadPoolExecutor(4, 4, 30, TimeUnit.SECONDS, ArrayBlockingQueue(16))
        workers.allowCoreThreadTimeOut(true)
        socket = listening
        pool = workers
        Thread({
            while (!listening.isClosed) {
                val client = try {
                    listening.accept()
                } catch (e: IOException) {
                    break
                }
                try {
                    workers.execute { serve(client) }
                } catch (e: RejectedExecutionException) {
                    client.close()
                }
            }
        }, "kesher-tv-server").start()
    }

    fun stop() {
        socket?.close()
        pool?.shutdownNow()
        socket = null
    }

    private fun serve(client: Socket) {
        client.use {
            try {
                if (!isLocal(it.inetAddress)) return
                it.soTimeout = HttpReader.MAX_MILLIS.toInt()
                val request = HttpReader.read(it.getInputStream().buffered()) ?: return
                it.getOutputStream().write(api.handle(request).bytes())
            } catch (e: IOException) {
                // The phone went away mid-request.
            } catch (e: RuntimeException) {
                // One bad request must not end the server.
            }
        }
    }

    companion object {
        /** Only addresses of a home network (or this device) get an answer at all. */
        fun isLocal(address: InetAddress): Boolean =
            address.isSiteLocalAddress || address.isLinkLocalAddress || address.isLoopbackAddress
    }
}
