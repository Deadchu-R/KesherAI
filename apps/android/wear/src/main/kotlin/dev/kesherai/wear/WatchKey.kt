package dev.kesherai.wear

import android.content.Context
import android.os.Build
import androidx.datastore.core.DataStore
import androidx.datastore.core.DataStoreFactory
import androidx.datastore.core.Serializer
import com.google.crypto.tink.Aead
import com.google.crypto.tink.KeyTemplates
import com.google.crypto.tink.aead.AeadConfig
import com.google.crypto.tink.integration.android.AndroidKeysetManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * The watch's own key for the computer (`kw_…`, CONTRACT.md "Direct watch keys") and the calls made with it.
 * Stored in one DataStore file encrypted with a Tink AEAD (AES-256-GCM) whose keyset is sealed by an Android
 * Keystore key: never plain SharedPreferences, never logged. Sent only as `Authorization: Bearer` to the computer the
 * phone named; a 401 (revoked or expired) forgets it at once and the screen asks to pair again.
 */
object WatchKey {
    /** What is kept: the computer's address (from the phone) and, once paired, the key. */
    data class Saved(val base: String? = null, val id: String? = null, val token: String? = null, val computer: String? = null) {
        /** Whether a key is kept. */
        val paired: Boolean get() = !token.isNullOrEmpty() && !base.isNullOrEmpty()
    }

    /** The current state for the screen (loaded by [load], changed by every write). */
    val state = MutableStateFlow(Saved())

    private val AD = "kesher-watch-key-v1".toByteArray(Charsets.UTF_8)
    @Volatile private var store: DataStore<ByteArray>? = null
    @Volatile private var aead: Aead? = null

    /**
     * Reads what is kept (once per process it opens the Keystore and the file).
     *
     * @param context - Any context.
     * @return The saved state; an empty one when nothing is kept or the store cannot be read.
     */
    suspend fun load(context: Context): Saved = withContext(Dispatchers.IO) {
        val s = try {
            val sealed = open(context).data.first()
            if (sealed.isEmpty()) Saved() else fromJson(String(aead!!.decrypt(sealed, AD), Charsets.UTF_8))
        } catch (_: Exception) {
            Saved()
        }
        state.value = s
        s
    }

    /**
     * Keeps the computer's address the phone sent (the key, if any, stays only if the address is the same computer).
     *
     * @param context - Any context.
     * @param base - The computer's origin ([WatchPairing.originOf]).
     */
    suspend fun saveBase(context: Context, base: String) {
        val old = load(context)
        write(context, if (old.base == base) old else Saved(base = base))
    }

    /**
     * Trades a pairing code for this watch's key (`POST /api/watch/redeem`) and keeps the key.
     *
     * @param context - Any context.
     * @param typed - The code as typed.
     * @return OK, or why it did not work.
     */
    suspend fun pair(context: Context, typed: String): WatchPairing.Outcome {
        val code = WatchPairing.cleanCode(typed) ?: return WatchPairing.Outcome.WRONG_CODE
        val base = load(context).base ?: return WatchPairing.Outcome.UNREACHABLE
        val (status, body) = call(base, "POST", "api/watch/redeem", WatchPairing.redeemBody(code, Build.MODEL ?: "Watch"), null)
        val outcome = WatchPairing.redeemOutcome(status)
        if (outcome != WatchPairing.Outcome.OK) return outcome
        val p = WatchPairing.parseRedeem(body) ?: return WatchPairing.Outcome.FAILED
        write(context, Saved(base = base, id = p.id, token = p.token, computer = p.computer))
        return outcome
    }

    /**
     * Lists the approvals waiting on the computer (`GET /api/watch/approvals`).
     *
     * @param context - Any context.
     * @return The outcome (PAIR_AGAIN after a 401, the key then forgotten) and the approvals.
     */
    suspend fun approvals(context: Context): Pair<WatchPairing.Outcome, List<WatchPairing.Approval>> {
        val (status, body) = keyed(context, "GET", "api/watch/approvals") ?: return WatchPairing.Outcome.PAIR_AGAIN to emptyList()
        val outcome = WatchPairing.outcome(status)
        return outcome to (if (outcome == WatchPairing.Outcome.OK) WatchPairing.parseApprovals(body) else emptyList())
    }

    /**
     * Answers one approval. The caller keeps the watch's rules (press-and-hold, unlocked watch with a screen lock);
     * a high-risk approve is never sent (PHONE_ONLY).
     *
     * @param context - Any context.
     * @param a - The approval.
     * @param approve - Approve (true) or deny.
     */
    suspend fun answer(context: Context, a: WatchPairing.Approval, approve: Boolean): WatchPairing.Outcome {
        val path = WatchPairing.answerPath(a, approve) ?: return WatchPairing.Outcome.PHONE_ONLY
        val (status, _) = keyed(context, "POST", path, "{}") ?: return WatchPairing.Outcome.PAIR_AGAIN
        return WatchPairing.outcome(status)
    }

    /**
     * Forgets the key (the person chose "Forget", or the computer said 401); the computer's address stays.
     *
     * @param context - Any context.
     */
    suspend fun forget(context: Context) {
        write(context, Saved(base = load(context).base))
    }

    /** A call with the key; null when there is none. A 401 forgets the key before returning. */
    private suspend fun keyed(context: Context, method: String, path: String, json: String? = null): Pair<Int, String>? {
        val s = load(context)
        if (!s.paired) return null
        val r = call(s.base!!, method, path, json, s.token)
        if (WatchPairing.forgetsKey(r.first)) forget(context)
        return r
    }

    /** One HTTP request to the computer: (status, body); (-1, "") when it could not be reached. */
    private suspend fun call(base: String, method: String, path: String, json: String?, token: String?): Pair<Int, String> = withContext(Dispatchers.IO) {
        var h: HttpURLConnection? = null
        try {
            val c = URL("${base.trimEnd('/')}/$path").openConnection() as HttpURLConnection
            h = c
            c.requestMethod = method
            c.connectTimeout = 8000
            c.readTimeout = 10000
            c.instanceFollowRedirects = false
            if (token != null) c.setRequestProperty("Authorization", "Bearer $token")
            if (json != null) {
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(json.toByteArray(Charsets.UTF_8)) }
            }
            val status = c.responseCode
            val stream = if (status in 200..299) c.inputStream else c.errorStream
            status to (stream?.use { String(it.readBytes(), Charsets.UTF_8) } ?: "")
        } catch (_: Exception) {
            -1 to ""
        } finally {
            h?.disconnect()
        }
    }

    private suspend fun write(context: Context, s: Saved) = withContext(Dispatchers.IO) {
        try {
            val store = open(context)
            val sealed = aead!!.encrypt(toJson(s).toByteArray(Charsets.UTF_8), AD)
            store.updateData { sealed }
            state.value = s
        } catch (_: Exception) {
            // Keystore or file not usable: nothing is kept (never a plain copy).
        }
    }

    /** Opens the AEAD (Tink keyset in the app's preferences, sealed by the Keystore master key) and the DataStore file. */
    @Synchronized
    @Suppress("DEPRECATION") // KeysetHandle.getPrimitive(Class): still the simplest call that works on every Tink 1.x.
    private fun open(context: Context): DataStore<ByteArray> {
        val app = context.applicationContext
        if (aead == null) {
            AeadConfig.register()
            aead = AndroidKeysetManager.Builder()
                .withSharedPref(app, "kesher_watch_keyset", "kesher_watch_keys")
                .withKeyTemplate(KeyTemplates.get("AES256_GCM"))
                .withMasterKeyUri("android-keystore://kesher_watch_master")
                .build()
                .keysetHandle
                .getPrimitive(Aead::class.java)
        }
        return store ?: DataStoreFactory.create(serializer = Bytes, produceFile = { File(app.filesDir, "datastore/kesher_watch_key.pb") }).also { store = it }
    }

    private fun toJson(s: Saved): String = JSONObject().apply {
        s.base?.let { put("base", it) }
        s.id?.let { put("id", it) }
        s.token?.let { put("token", it) }
        s.computer?.let { put("computer", it) }
    }.toString()

    private fun fromJson(text: String): Saved {
        val o = JSONObject(text)
        fun opt(k: String) = o.optString(k).takeIf { it.isNotEmpty() }
        return Saved(base = opt("base"), id = opt("id"), token = opt("token"), computer = opt("computer"))
    }

    /** DataStore's file format here: the ciphertext's raw bytes (empty when nothing is kept yet). */
    private object Bytes : Serializer<ByteArray> {
        override val defaultValue: ByteArray = ByteArray(0)
        override suspend fun readFrom(input: InputStream): ByteArray = input.readBytes()
        override suspend fun writeTo(t: ByteArray, output: OutputStream) = output.write(t)
    }
}
