package dev.kesherai.tv.core

/** An installed app the TV can open; `id` is its package name. */
data class TvApp(val id: String, val name: String)

/** A channel some TV input published to Android's channel list. */
data class TvChannel(val id: Long, val number: String, val name: String)

/** The fixed places a film title can be opened in. The page cannot name any other target. */
enum class FilmTarget { STREMIO, YOUTUBE, SEARCH }

/** Why the TV did not do something. The page and the TV screen turn the code into words. */
enum class Refusal {
    BACKGROUND_BLOCKED, NO_CHANNEL_PERMISSION, APP_MISSING, NO_PLAYER, UNKNOWN_ITEM, ANDROID_REFUSED;

    val code: String get() = name.lowercase()
}

/** The outcome of a command: done when `refusal` is null. */
data class Outcome(val refusal: Refusal? = null, val detail: String = "")

/** What is allowed right now, shown to the person. */
data class Access(val channels: Boolean, val openFromBackground: Boolean)

/** Everything the server may ask of the TV. */
interface Tv {
    fun name(): String
    fun access(): Access
    fun apps(): List<TvApp>
    /** Null when Android does not allow reading the channel list. */
    fun channels(): List<TvChannel>?
    fun openApp(id: String): Outcome
    fun openChannel(id: Long): Outcome
    fun openFilm(target: FilmTarget, query: String): Outcome
}
