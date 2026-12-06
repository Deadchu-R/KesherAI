package dev.kesherai.llm

import android.os.Build
import android.util.Log
import java.io.File

/**
 * Detects the phone's SoC and binds an isolated Qualcomm Hexagon HTP dispatch
 * directory for LiteRT-LM's `Backend.NPU`.
 *
 * The Snapdragon 8 Elite (SM8750) and 8 Gen 3 (SM8650) run the NPU through
 * different HTP architecture versions (V79 / V73). When the app's library path
 * holds dispatch `.so` files of more than one version, the runtime can map two
 * of them at once and the load fails. This class copies only the dispatch
 * libraries of the detected profile into `<cacheDir>/htp/<soc>/<htp>/`, loads
 * them from that isolated directory before the engine starts, and logs which
 * HTP versions the process ended up with.
 *
 * The SoC comes from `Build.SOC_MODEL`, `Build.BOARD` and `Build.HARDWARE`
 * (fields that only exist on newer Android, read through reflection) plus the
 * system properties `ro.soc.model`, `ro.product.soctype`, `ro.board.platform`
 * and `ro.hardware`; the platform codenames are `sun` (SM8750) and
 * `pineapple` (SM8650).
 */
object SoCProfileDetector {
    /** Log tag of this class. */
    private const val TAG = "SoCProfileDetector"

    /** One SoC we know the Hexagon HTP architecture of. */
    data class Profile(val soc: String, val htp: String)

    /** The two phones this was written for: 8 Elite and 8 Gen 3. */
    private val profiles = listOf(Profile("SM8750", "V79"), Profile("SM8650", "V73"))

    /** Board / platform codenames of those SoCs. */
    private val codenames = mapOf("sun" to "SM8750", "pineapple" to "SM8650")

    /** Reads a static string field of `android.os.Build` (empty when it does not exist). */
    private fun buildField(name: String): String = try {
        Build::class.java.getField(name).get(null) as? String ?: ""
    } catch (_: Throwable) { "" }

    /** Reads a system property such as `ro.board.platform` (empty when unavailable). */
    private fun prop(name: String): String = try {
        val c = Class.forName("android.os.SystemProperties")
        (c.getMethod("get", String::class.java).invoke(null, name) as? String) ?: ""
    } catch (_: Throwable) { "" }

    /** The values the SoC can be recognised in, most specific first. */
    private fun candidates(): List<String> = listOf(
        buildField("SOC_MODEL"), prop("ro.soc.model"), prop("ro.product.soctype"),
        buildField("BOARD"), buildField("HARDWARE"),
        prop("ro.board.platform"), prop("ro.hardware"), prop("ro.product.board"),
    ).map { it.trim() }.filter { it.isNotEmpty() }

    /** The profile of this phone's SoC, or null when it is not one we know. */
    fun detect(): Profile? {
        for (value in candidates()) {
            val up = value.uppercase()
            profiles.firstOrNull { up.contains(it.soc) }?.let { return it }
            val tokens = up.split(Regex("[^A-Z0-9]+")).filter { it.isNotEmpty() }
            for ((code, soc) in codenames) {
                if (tokens.any { it == code.uppercase() }) profiles.firstOrNull { it.soc == soc }?.let { return it }
            }
        }
        return null
    }

    /**
     * Detects the SoC and binds the isolated Hexagon HTP dispatch directory for it:
     * copies this profile's `libQnn*Htp*.so` files out of the app's native library
     * directory, loads them from `<cacheDir>/htp/<soc>/<htp>/` (this version first,
     * other versions are left unloaded), and logs `Backend.NPU init` with the HTP
     * version and whether more than one version is mapped — a dispatch `.so`
     * collision.
     *
     * @param cacheDir the app cache directory; the dispatch directory is made under it.
     * @return the phone's profile, or null when the SoC is not one we know.
     */
    fun bind(cacheDir: String): Profile? {
        val profile = detect()
        if (profile == null) {
            Log.i(TAG, "no HTP profile for this SoC (${candidates().joinToString(", ")}); Backend.NPU skipped")
            return null
        }
        val dir = File(cacheDir, "htp/${profile.soc}/${profile.htp}")
        try { dir.mkdirs() } catch (_: Throwable) { }
        val loaded = copyAndLoad(dir, profile.htp)
        val versions = mappedHtpVersions()
        Log.i(
            TAG, "Backend.NPU init: soc=${profile.soc} htp=${profile.htp} dispatch=$dir" +
                " libs=${loaded.joinToString(",").ifEmpty { "-" }}" +
                " mapped=${versions.joinToString(",").ifEmpty { "-" }}" +
                " collisions=${if (versions.size > 1) versions.joinToString(",") else "none"}",
        )
        return profile
    }

    /**
     * Logs which HTP versions are mapped after the engine opened: more than one
     * version here is a dispatch `.so` collision.
     *
     * @param profile the bound profile of this phone.
     */
    fun reportMapped(profile: Profile) {
        val versions = mappedHtpVersions()
        Log.i(
            TAG, "Backend.NPU running: soc=${profile.soc} htp=${profile.htp}" +
                " mapped=${versions.joinToString(",").ifEmpty { "-" }}" +
                " collisions=${if (versions.size > 1) versions.joinToString(",") else "none"}",
        )
    }

    /**
     * Copies this profile's HTP dispatch libraries into [dir] and loads them from
     * there. Only this version's `libQnn*Htp*V…` files and the version-less
     * dispatcher are taken; libraries of other versions stay unloaded.
     *
     * @param dir the isolated dispatch directory.
     * @param htp the profile's HTP version, such as `V79`.
     * @return the file names loaded, in load order.
     */
    private fun copyAndLoad(dir: File, htp: String): List<String> {
        val nativeDir = File(nativeLibDir())
        val libs = try { nativeDir.listFiles()?.toList() ?: emptyList() } catch (_: Throwable) { emptyList() }
        val version = Regex("V\\d+", RegexOption.IGNORE_CASE)
        val wanted = libs.filter {
            it.isFile && it.name.startsWith("libQnn") && it.name.contains("Htp", ignoreCase = true) &&
                (!version.containsMatchIn(it.name) || it.name.contains(htp, ignoreCase = true))
        }.sortedByDescending { it.name.contains(htp, ignoreCase = true) }
        val loaded = mutableListOf<String>()
        for (src in wanted) {
            try {
                val dst = File(dir, src.name)
                if (!dst.exists() || dst.length() != src.length()) src.copyTo(dst, overwrite = true)
                System.load(dst.absolutePath)
                loaded.add(src.name)
            } catch (e: Throwable) {
                Log.i(TAG, "dispatch ${src.name} not loaded: ${e.message}")
            }
        }
        return loaded
    }

    /** The app's native library directory, where the packaged `.so` files live ("" when unknown). */
    private fun nativeLibDir(): String = try {
        val app = Class.forName("android.app.ActivityThread").getMethod("currentApplication").invoke(null)
        (app as? android.app.Application)?.applicationInfo?.nativeLibraryDir ?: ""
    } catch (_: Throwable) { "" }

    /** The HTP architecture versions mapped into this process right now (`V79`, …). */
    private fun mappedHtpVersions(): Set<String> = try {
        File("/proc/self/maps").readLines()
            .mapNotNull { Regex("libQnnHtp(V\\d+)").find(it)?.groupValues?.get(1) }
            .toSet()
    } catch (_: Throwable) { emptySet() }
}
