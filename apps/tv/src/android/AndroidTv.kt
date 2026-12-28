package dev.kesherai.tv

import android.app.SearchManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.tv.TvContract
import android.net.Uri
import android.os.Build
import android.provider.Settings
import dev.kesherai.tv.core.Access
import dev.kesherai.tv.core.FilmTarget
import dev.kesherai.tv.core.Outcome
import dev.kesherai.tv.core.Refusal
import dev.kesherai.tv.core.Tv
import dev.kesherai.tv.core.TvApp
import dev.kesherai.tv.core.TvChannel

/** The TV as this Android device offers it to an ordinary app. */
class AndroidTv(private val context: Context) : Tv {
    override fun name(): String = Build.MODEL ?: "TV"

    override fun access() = Access(mayReadChannels(), mayOpenNow())

    override fun apps(): List<TvApp> {
        val manager = context.packageManager
        return listOf(Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER)
            .flatMap { manager.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(it), 0) }
            .distinctBy { it.activityInfo.packageName }
            .filter { it.activityInfo.packageName != context.packageName }
            .map { TvApp(it.activityInfo.packageName, it.loadLabel(manager).toString()) }
            .sortedBy { it.name.lowercase() }
    }

    override fun channels(): List<TvChannel>? {
        if (!mayReadChannels()) return null
        val columns = arrayOf(
            TvContract.Channels._ID,
            TvContract.Channels.COLUMN_DISPLAY_NUMBER,
            TvContract.Channels.COLUMN_DISPLAY_NAME,
        )
        return try {
            // No selection or sort order: the TV's channel provider refuses them from ordinary apps.
            context.contentResolver.query(TvContract.Channels.CONTENT_URI, columns, null, null, null)?.use { rows ->
                val list = ArrayList<TvChannel>()
                while (rows.moveToNext() && list.size < MAX_CHANNELS) {
                    list.add(TvChannel(rows.getLong(0), rows.getString(1).orEmpty(), rows.getString(2).orEmpty()))
                }
                list
            } ?: emptyList()
        } catch (e: SecurityException) {
            null
        }
    }

    override fun openApp(id: String): Outcome {
        val manager = context.packageManager
        val intent = manager.getLeanbackLaunchIntentForPackage(id) ?: manager.getLaunchIntentForPackage(id)
            ?: return Outcome(Refusal.APP_MISSING)
        return start(intent, Refusal.APP_MISSING)
    }

    override fun openChannel(id: Long): Outcome =
        start(Intent(Intent.ACTION_VIEW, TvContract.buildChannelUri(id)), Refusal.NO_PLAYER)

    override fun openFilm(target: FilmTarget, query: String): Outcome {
        val encoded = Uri.encode(query)
        val intent = when (target) {
            // An IMDb id opens the film's own page in Stremio; a name opens Stremio's search.
            FilmTarget.STREMIO -> Intent(
                Intent.ACTION_VIEW,
                Uri.parse(
                    if (IMDB.matches(query)) "stremio:///detail/movie/$query/$query"
                    else "stremio:///search?search=$encoded",
                ),
            ).setPackage("com.stremio.one")
            FilmTarget.YOUTUBE -> Intent(
                Intent.ACTION_VIEW,
                Uri.parse("https://www.youtube.com/results?search_query=$encoded"),
            ).setPackage("com.google.android.youtube.tv")
            FilmTarget.SEARCH -> Intent("android.search.action.GLOBAL_SEARCH").putExtra(SearchManager.QUERY, query)
        }
        return start(intent, Refusal.APP_MISSING)
    }

    /** Android drops a start from the background without saying so, so it is checked first and reported. */
    private fun start(intent: Intent, missing: Refusal): Outcome {
        if (!mayOpenNow()) return Outcome(Refusal.BACKGROUND_BLOCKED)
        return try {
            context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            Outcome()
        } catch (e: android.content.ActivityNotFoundException) {
            Outcome(missing)
        } catch (e: SecurityException) {
            Outcome(Refusal.ANDROID_REFUSED, e.message.orEmpty().take(200))
        }
    }

    fun mayReadChannels(): Boolean =
        context.checkSelfPermission(CHANNELS_PERMISSION) == PackageManager.PERMISSION_GRANTED

    private fun mayOpenNow(): Boolean = onScreen || mayOpenFromBackground()

    /** Android 10 and newer let an app open others from the background only with one of these. */
    fun mayOpenFromBackground(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || Settings.canDrawOverlays(context) || openerOn()

    private fun openerOn(): Boolean {
        val enabled = Settings.Secure.getString(
            context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
        ) ?: return false
        val mine = ComponentName(context, OpenerService::class.java)
        return enabled.split(':').any { ComponentName.unflattenFromString(it) == mine }
    }

    companion object {
        const val CHANNELS_PERMISSION = "android.permission.READ_TV_LISTINGS"
        private const val MAX_CHANNELS = 500
        private val IMDB = Regex("tt\\d{6,10}")

        /** Set by the activity while it is visible. */
        @Volatile
        var onScreen = false
    }
}
