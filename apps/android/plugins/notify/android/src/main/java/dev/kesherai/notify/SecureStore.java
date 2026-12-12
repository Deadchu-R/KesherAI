package dev.kesherai.notify;

import android.content.Context;
import android.util.Base64;

import androidx.datastore.preferences.core.MutablePreferences;
import androidx.datastore.preferences.core.Preferences;
import androidx.datastore.preferences.core.PreferencesKeys;
import androidx.datastore.preferences.rxjava3.RxPreferenceDataStoreBuilder;
import androidx.datastore.rxjava3.RxDataStore;

import com.google.crypto.tink.Aead;
import com.google.crypto.tink.KeyTemplates;
import com.google.crypto.tink.aead.AeadConfig;
import com.google.crypto.tink.integration.android.AndroidKeysetManager;

import io.reactivex.rxjava3.core.Single;

import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Secrets on the phone (this phone's key for the computer): a DataStore file holding each value sealed with Tink
 * (AES-256-GCM, the name as associated data), whose keyset is itself wrapped by a key that never leaves the Android
 * Keystore. Never in plain SharedPreferences, never in logs.
 *
 * <p>Reads are cached, so only the first one touches the disk. On a phone whose Keystore does not work, {@link #get}
 * answers null and {@link #put} false, and the caller keeps its old place (Prefs), so pairing never breaks.
 */
final class SecureStore {
    private SecureStore() {}

    private static final String MASTER_KEY_URI = "android-keystore://kesher_secure_master";
    private static final String KEYSET_PREFS = "kesher_secure_keyset";
    private static final String KEYSET_NAME = "kesher_secure_keyset";

    private static RxDataStore<Preferences> store;
    private static Aead aead;
    private static final Map<String, String> cache = new ConcurrentHashMap<>();

    private static synchronized void open(Context c) throws Exception {
        if (aead != null) return;
        Context app = c.getApplicationContext();
        AeadConfig.register();
        aead = new AndroidKeysetManager.Builder()
            .withSharedPref(app, KEYSET_NAME, KEYSET_PREFS)
            .withKeyTemplate(KeyTemplates.get("AES256_GCM"))
            .withMasterKeyUri(MASTER_KEY_URI)
            .build()
            .getKeysetHandle()
            .getPrimitive(Aead.class);
        // One DataStore per file in the process.
        store = new RxPreferenceDataStoreBuilder(app, "kesher_secure").build();
    }

    /**
     * @return The value, or null when there is none (or the store cannot be opened).
     */
    static String get(Context c, String name) {
        String hit = cache.get(name);
        if (hit != null) return hit;
        try {
            open(c);
            Preferences p = store.data().firstOrError().blockingGet();
            String sealed = p.get(PreferencesKeys.stringKey(name));
            if (sealed == null) return null;
            byte[] plain = aead.decrypt(Base64.decode(sealed, Base64.NO_WRAP), name.getBytes(StandardCharsets.UTF_8));
            String v = new String(plain, StandardCharsets.UTF_8);
            cache.put(name, v);
            return v;
        } catch (Exception e) {
            return null;
        }
    }

    /** Seals and keeps the value (blocks until written). @return false when it could not be kept. */
    static boolean put(Context c, String name, String value) {
        try {
            open(c);
            byte[] sealed = aead.encrypt(value.getBytes(StandardCharsets.UTF_8), name.getBytes(StandardCharsets.UTF_8));
            String text = Base64.encodeToString(sealed, Base64.NO_WRAP);
            Preferences.Key<String> k = PreferencesKeys.stringKey(name);
            store.updateDataAsync(p -> {
                MutablePreferences m = p.toMutablePreferences();
                m.set(k, text);
                return Single.just(m);
            }).blockingGet();
            cache.put(name, value);
            return true;
        } catch (Exception e) {
            return false;
        }
    }
}
