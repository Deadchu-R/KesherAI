package dev.kesherai.tv.core

import java.io.File

/** The phone page against a made-up TV, to try it in a browser on this computer. */
fun main(args: Array<String>) {
    val pairing = Pairing(MemoryStore())
    var port = 0
    val api = Api(FakeTv(), pairing, { File(args[0], it).readBytes() }, { setOf("127.0.0.1:$port") })
    val server = Server(api)
    server.start(args[1].toInt())
    port = server.port
    println("http://127.0.0.1:$port/#${pairing.currentCode()}")
}
