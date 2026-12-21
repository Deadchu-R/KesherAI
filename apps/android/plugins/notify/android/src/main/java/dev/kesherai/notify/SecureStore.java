package dev.kesherai.notify;

import android.content.Context;

import androidx.datastore.core.DataStore;
import androidx.datastore.core.DataStoreFactory;
import androidx.datastore.core.Serializer;

import com.google.crypto.tink.Aead;
import com.google.crypto.tink.KeyTemplates;
import com.google.crypto.tink.aead.AeadConfig;
import com.google.crypto.tink.integration.android.AndroidKeysetManager;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;

import kotlin.Unit;
import kotlin.coroutines.Continuation;
import kotlin.coroutines.EmptyCoroutineContext;
import kotlinx.coroutines.BuildersKt;
import kotlinx.coroutines.flow.FlowKt;

/**
 * The phone's secrets (its `kd_` key for the computer), kept in one DataStore file encrypted with a Tink AEAD
 * (AES-256-GCM) whose keyset is sealed by an Android Keystore key: never plain SharedPreferences, never logged.
 * Small and read once (then cached), so the blocking calls are cheap; never call them on the main thread.
 * If the Keystore cannot be used, {@link #put} returns false and the caller keeps its old behaviour.
 */
final class SecureStore {
    private SecureStore() {}

    /** Ties every ciphertext to this store, so a blob copied from elsewhere does not decrypt here. */
    private static final byte[] AD = "kesher-secure-v1".getBytes(StandardCharsets.UTF_8);

    private static DataStore<byte[]> store;
    private static Aead aead;
    /** The decrypted values, after the first read. */
    private static JSONObject cache;

    /**
     * Reads one secret.
     *
     * @param c - Any context.
     * @param name - The secret's name (e.g. "key").
     * @return The value, or "" when it is not set or the store cannot be read.
     */
    static synchronized String get(Context c, String name) {
        JSONObject all = load(c);
        return all == null ? "" : all.optString(name, "");
    }

    /**
     * Whether the store can be read now (the Keystore works): lets a caller tell "nothing stored" from "cannot read".
     *
     * @param c - Any context.
     * @return true when {@link #get} reads for real.
     */
    static synchronized boolean ready(Context c) {
        return load(c) != null;
    }

    /**
     * Sets (or, with an empty value, removes) one secret and writes the store at once.
     *
     * @param c - Any context.
     * @param name - The secret's name.
     * @param value - The value; null or "" removes it.
     * @return true when it was written encrypted.
     */
    static synchronized boolean put(Context c, String name, String value) {
        JSONObject all = load(c);
        if (all == null) return false;
        try {
            JSONObject next = new JSONObject(all.toString());
            if (value == null || value.isEmpty()) next.remove(name);
            else next.put(name, value);
            byte[] sealed = aead.encrypt(next.toString().getBytes(StandardCharsets.UTF_8), AD);
            BuildersKt.runBlocking(EmptyCoroutineContext.INSTANCE, (scope, cont) -> store.updateData((old, k) -> sealed, cont));
            cache = next;
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** Opens the store and decrypts it once; null when the Keystore or the file cannot be used. */
    private static JSONObject load(Context c) {
        if (cache != null) return cache;
        try {
            if (aead == null) aead = open(c.getApplicationContext());
            if (store == null) {
                File file = new File(c.getApplicationContext().getFilesDir(), "datastore/kesher_secure.pb");
                store = DataStoreFactory.INSTANCE.create(new Bytes(), () -> file);
            }
            byte[] sealed = BuildersKt.runBlocking(EmptyCoroutineContext.INSTANCE, (scope, cont) -> FlowKt.first(store.getData(), cont));
            cache = sealed == null || sealed.length == 0 ? new JSONObject() : new JSONObject(new String(aead.decrypt(sealed, AD), StandardCharsets.UTF_8));
            return cache;
        } catch (Exception e) {
            return null;
        }
    }

    /** The AEAD: a Tink keyset in the app's own preferences, encrypted by the Android Keystore master key. */
    private static Aead open(Context app) throws Exception {
        AeadConfig.register();
        return new AndroidKeysetManager.Builder()
            .withSharedPref(app, "kesher_secure_keyset", "kesher_secure_keys")
            .withKeyTemplate(KeyTemplates.get("AES256_GCM"))
            .withMasterKeyUri("android-keystore://kesher_secure_master")
            .build()
            .getKeysetHandle()
            .getPrimitive(Aead.class);
    }

    /** DataStore's file format here: the ciphertext's raw bytes (empty when nothing is stored yet). */
    private static final class Bytes implements Serializer<byte[]> {
        @Override
        public byte[] getDefaultValue() {
            return new byte[0];
        }

        @Override
        public Object readFrom(InputStream input, Continuation<? super byte[]> cont) {
            try {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                for (int n; (n = input.read(buf)) != -1; ) out.write(buf, 0, n);
                return out.toByteArray();
            } catch (java.io.IOException e) {
                throw new UncheckedIOException(e);
            }
        }

        @Override
        public Object writeTo(byte[] value, OutputStream output, Continuation<? super Unit> cont) {
            try {
                output.write(value);
                return Unit.INSTANCE;
            } catch (java.io.IOException e) {
                throw new UncheckedIOException(e);
            }
        }
    }
}
