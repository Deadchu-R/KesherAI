package dev.kesherai.llm

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.core.DataStoreFactory
import androidx.datastore.core.Serializer
import com.google.crypto.tink.Aead
import com.google.crypto.tink.KeyTemplates
import com.google.crypto.tink.aead.AeadConfig
import com.google.crypto.tink.integration.android.AndroidKeysetManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.OutputStream

/**
 * Encrypted phone storage for AppMemory trajectories and pairing credentials (the computer's address and key).
 * One Jetpack DataStore file per name, sealed with a Tink AEAD (AES-256-GCM) whose keyset is wrapped by an Android
 * Keystore key. Never EncryptedSharedPreferences, never a plain copy, never logged. Same scheme as the watch's WatchKey.
 */
object SealedStore {
    /** Two names are kept: AppMemory trajectories and the pairing credentials. */
    const val APP_MEMORY = "app_memory"
    const val PAIRING = "pairing"

    private val stores = HashMap<String, DataStore<ByteArray>>()
    @Volatile private var aead: Aead? = null

    /**
     * Reads one record.
     *
     * @param context - Any context.
     * @param name - [APP_MEMORY] or [PAIRING].
     * @return The saved JSON object; an empty one when nothing is kept or it cannot be read or decrypted.
     */
    suspend fun read(context: Context, name: String): JSONObject = withContext(Dispatchers.IO) {
        try {
            val sealed = open(context, name).data.first()
            if (sealed.isEmpty()) JSONObject() else JSONObject(String(aead!!.decrypt(sealed, ad(name)), Charsets.UTF_8))
        } catch (_: Exception) {
            JSONObject()
        }
    }

    /**
     * Replaces one record with an encrypted copy.
     *
     * @param context - Any context.
     * @param name - [APP_MEMORY] or [PAIRING].
     * @param value - What to keep.
     * @return True when it was kept; false when the Keystore or file is unusable (then nothing is written).
     */
    suspend fun write(context: Context, name: String, value: JSONObject): Boolean = withContext(Dispatchers.IO) {
        try {
            val store = open(context, name)
            val sealed = aead!!.encrypt(value.toString().toByteArray(Charsets.UTF_8), ad(name))
            store.updateData { sealed }
            true
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Forgets one record.
     *
     * @param context - Any context.
     * @param name - [APP_MEMORY] or [PAIRING].
     */
    suspend fun clear(context: Context, name: String) {
        try {
            withContext(Dispatchers.IO) { open(context, name).updateData { ByteArray(0) } }
        } catch (_: Exception) {
            // Nothing readable is kept either way.
        }
    }

    /** The record name is bound into the ciphertext, so one file cannot be swapped for another. */
    private fun ad(name: String) = "kesher-sealed-$name-v1".toByteArray(Charsets.UTF_8)

    @Synchronized
    @Suppress("DEPRECATION") // KeysetHandle.getPrimitive(Class): works on every Tink 1.x.
    private fun open(context: Context, name: String): DataStore<ByteArray> {
        val app = context.applicationContext
        if (aead == null) {
            AeadConfig.register()
            aead = AndroidKeysetManager.Builder()
                .withSharedPref(app, "kesher_sealed_keyset", "kesher_sealed_keys")
                .withKeyTemplate(KeyTemplates.get("AES256_GCM"))
                .withMasterKeyUri("android-keystore://kesher_sealed_master")
                .build()
                .keysetHandle
                .getPrimitive(Aead::class.java)
        }
        return stores.getOrPut(name) {
            DataStoreFactory.create(serializer = Bytes, produceFile = { File(app.filesDir, "datastore/kesher_$name.pb") })
        }
    }

    /** The file holds the ciphertext's raw bytes (empty when nothing is kept yet). */
    private object Bytes : Serializer<ByteArray> {
        override val defaultValue: ByteArray = ByteArray(0)
        override suspend fun readFrom(input: InputStream): ByteArray = input.readBytes()
        override suspend fun writeTo(t: ByteArray, output: OutputStream) = output.write(t)
    }
}
