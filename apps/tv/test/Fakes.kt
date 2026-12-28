package dev.kesherai.tv.core

class FakeTv(var channelsAllowed: Boolean = true) : Tv {
    val opened = mutableListOf<String>()
    override fun name() = "Demo TV"
    override fun access() = Access(channelsAllowed, false)
    override fun apps() = listOf(TvApp("com.example.video", "Video <b>\"x\"</b>"), TvApp("com.stremio.one", "Stremio"))
    override fun channels() = if (channelsAllowed) listOf(TvChannel(7, "12", "ערוץ 12")) else null
    override fun openApp(id: String) = Outcome().also { opened.add("app $id") }
    override fun openChannel(id: Long) = Outcome().also { opened.add("channel $id") }
    override fun openFilm(target: FilmTarget, query: String): Outcome {
        opened.add("film $target $query")
        return if (target == FilmTarget.SEARCH) Outcome(Refusal.BACKGROUND_BLOCKED) else Outcome()
    }
}

class MemoryStore : TokenStore {
    var hash: String? = null
    override fun load() = hash
    override fun save(hash: String?) {
        this.hash = hash
    }
}
