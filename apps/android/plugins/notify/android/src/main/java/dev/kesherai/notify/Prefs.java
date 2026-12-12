package dev.kesherai.notify;

import android.content.Context;
import android.content.SharedPreferences;

/** Where the computer is, this phone's key for it, and which ways of notifying are on. */
final class Prefs {
    private Prefs() {}

    static SharedPreferences of(Context c) {
        return c.getSharedPreferences("kesher-notify", Context.MODE_PRIVATE);
    }

    static String base(Context c) {
        return of(c).getString("base", "");
    }

    /** The computer's internet link (Access from anywhere), for when the home address cannot be reached. */
    static String alt(Context c) {
        return of(c).getString("alt", "");
    }

    /** The addresses to try, the one that worked last first. */
    static java.util.List<String> bases(Context c) {
        java.util.List<String> l = new java.util.ArrayList<>();
        for (String b : new String[] { LiveService.working, base(c), alt(c) }) {
            if (b != null && !b.isEmpty() && !l.contains(b)) l.add(b);
        }
        return l;
    }

    /** This phone's key, from the encrypted store (SecureStore); a key left in plain preferences moves there once. */
    static String key(Context c) {
        String k = SecureStore.get(c, "key");
        if (k != null) return k;
        String plain = of(c).getString("key", "");
        if (!plain.isEmpty() && SecureStore.put(c, "key", plain)) of(c).edit().remove("key").apply();
        return plain;
    }

    /** Keeps this phone's key encrypted; only a phone whose Keystore does not work keeps it in plain preferences. */
    static void setKey(Context c, String key) {
        if (SecureStore.put(c, "key", key)) of(c).edit().remove("key").apply();
        else of(c).edit().putString("key", key).apply();
    }

    static boolean live(Context c) {
        return of(c).getBoolean("live", false);
    }

    static boolean push(Context c) {
        return of(c).getBoolean("push", false);
    }
}
