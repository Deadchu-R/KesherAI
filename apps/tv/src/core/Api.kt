package dev.kesherai.tv.core

/** The files of the phone page. */
fun interface Pages {
    fun load(name: String): ByteArray
}

/**
 * Checks a request and answers it. Every request needs a Host that is this TV's own address (stops DNS rebinding),
 * every change needs the page's own Origin, and everything under /api needs the paired phone's token. The commands
 * are a fixed list; no request can name an intent, a URL or a file.
 */
class Api(
    private val tv: Tv,
    private val pairing: Pairing,
    private val pages: Pages,
    /** The `address:port` values this TV is reachable at right now. */
    private val hosts: () -> Set<String>,
) {
    fun handle(request: Request): Response {
        val host = request.headers["host"]
        if (host == null || host !in hosts()) return error(403, "bad_host")
        if (request.method != "GET" && request.method != "POST") return error(405, "bad_method")
        val origin = request.headers["origin"]
        if (origin != null && origin != "http://$host") return error(403, "bad_origin")
        if (request.method == "POST") {
            if (origin == null) return error(403, "bad_origin")
            val type = request.headers["content-type"].orEmpty()
            if (!type.startsWith("application/x-www-form-urlencoded")) return error(400, "bad_type")
        }
        STATIC[request.path]?.let { (file, type) ->
            return if (request.method == "GET") Response(200, type, pages.load(file)) else error(405, "bad_method")
        }
        if (request.method == "POST" && request.path == "/pair") return pair(request.form()["code"].orEmpty())
        if (!request.path.startsWith("/api/")) return error(404, "not_found")
        val token = request.headers["authorization"]?.removePrefix("Bearer ").orEmpty()
        if (!pairing.accepts(token)) return error(401, "not_paired")
        return when (request.method + " " + request.path) {
            "GET /api/state" -> state()
            "GET /api/apps" -> ok(mapOf("apps" to tv.apps().map { mapOf("id" to it.id, "name" to it.name) }))
            "GET /api/channels" -> channels()
            "POST /api/open-app" -> openApp(request.form()["id"].orEmpty())
            "POST /api/open-channel" -> openChannel(request.form()["id"]?.toLongOrNull())
            "POST /api/film" -> film(request.form())
            "POST /api/unpair" -> {
                pairing.unpair()
                ok(emptyMap())
            }
            else -> error(404, "not_found")
        }
    }

    private fun pair(code: String): Response = when (val result = pairing.pair(code)) {
        is PairResult.Paired -> ok(mapOf("token" to result.token))
        PairResult.WrongCode -> error(401, "wrong_code")
        PairResult.Locked -> error(429, "locked")
        PairResult.Closed -> error(409, "closed")
    }

    private fun state(): Response {
        val access = tv.access()
        return ok(mapOf("name" to tv.name(), "channels" to access.channels, "background" to access.openFromBackground))
    }

    private fun channels(): Response {
        val list = tv.channels() ?: return done(Outcome(Refusal.NO_CHANNEL_PERMISSION))
        return ok(mapOf("channels" to list.map { mapOf("id" to it.id, "number" to it.number, "name" to it.name) }))
    }

    private fun openApp(id: String): Response {
        if (tv.apps().none { it.id == id }) return done(Outcome(Refusal.UNKNOWN_ITEM))
        return done(tv.openApp(id))
    }

    private fun openChannel(id: Long?): Response {
        val list = tv.channels() ?: return done(Outcome(Refusal.NO_CHANNEL_PERMISSION))
        if (id == null || list.none { it.id == id }) return done(Outcome(Refusal.UNKNOWN_ITEM))
        return done(tv.openChannel(id))
    }

    private fun film(form: Map<String, String>): Response {
        val target = FilmTarget.values().firstOrNull { it.name.lowercase() == form["target"] }
        val query = form["q"].orEmpty().filterNot { it.isISOControl() }.trim()
        if (target == null || query.isEmpty() || query.length > MAX_QUERY) return error(400, "bad_film")
        return done(tv.openFilm(target, query))
    }

    private fun done(outcome: Outcome): Response {
        val refusal = outcome.refusal ?: return ok(emptyMap())
        return json(200, mapOf("ok" to false, "error" to refusal.code, "detail" to outcome.detail))
    }

    private fun ok(fields: Map<String, Any?>) = json(200, mapOf("ok" to true) + fields)
    private fun error(status: Int, code: String) = json(status, mapOf("ok" to false, "error" to code))
    private fun json(status: Int, value: Map<String, Any?>) =
        Response(status, "application/json; charset=utf-8", Json.write(value).toByteArray(Charsets.UTF_8))

    companion object {
        const val MAX_QUERY = 100
        private val STATIC = mapOf(
            "/" to ("index.html" to "text/html; charset=utf-8"),
            "/app.js" to ("app.js" to "text/javascript; charset=utf-8"),
            "/app.css" to ("app.css" to "text/css; charset=utf-8"),
        )
    }
}
