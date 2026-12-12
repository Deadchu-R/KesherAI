package dev.kesherai.wearinstall.core;

/**
 * What went wrong, as a stable code. The phone's screen turns each code into plain Hebrew / English words
 * (apps/web/src/settings/wear-install.ts), so nothing technical reaches the user.
 */
public enum Problem {
    /** The phone runs Android 9 or older: wireless pairing needs Android 10's TLS export. */
    OLD_PHONE,
    /** This phone build has no watch app inside it (the watch part of the build failed). */
    NO_APK_IN_BUILD,
    /** The phone is not on Wi-Fi. */
    NOT_ON_WIFI,
    /** Nothing answered at that address and port (wrong numbers, other network, or the watch fell asleep). */
    UNREACHABLE,
    /** The pairing code did not match (typo, or the code changed because the pairing screen was reopened). */
    WRONG_CODE,
    /** The watch closed the pairing (its pairing screen was closed or timed out). */
    PAIRING_CLOSED,
    /** The watch does not trust this phone yet: pair first. */
    NOT_PAIRED,
    /** "Allow debugging?" on the watch was declined or not answered in time. */
    AUTH_DENIED,
    /** The connection dropped in the middle (usually the watch screen went off or Wi-Fi switched). */
    DROPPED,
    /** A KesherAI watch app signed with another key is installed; it must be uninstalled once. */
    OTHER_SIGNATURE,
    /** Not enough free space on the watch. */
    NO_SPACE,
    /** The watch already has a newer KesherAI build. */
    DOWNGRADE,
    /** The watch runs Wear OS older than 3. */
    OLD_WATCH,
    /** The installer said "Success" but the watch reports another version (or none) afterwards. */
    VERSION_MISMATCH,
    /** Anything else; the detail text holds the watch's own message. */
    OTHER;

    /**
     * Maps the text the watch's package installer printed ("Failure [INSTALL_FAILED_…]") to a problem.
     *
     * @param output what {@code cmd package install} printed
     * @return null when the install succeeded
     */
    public static Problem fromInstallOutput(String output) {
        String s = output == null ? "" : output;
        if (s.contains("Success")) return null;
        if (s.contains("INSTALL_FAILED_UPDATE_INCOMPATIBLE") || s.contains("INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES")) return OTHER_SIGNATURE;
        if (s.contains("INSTALL_FAILED_INSUFFICIENT_STORAGE")) return NO_SPACE;
        if (s.contains("INSTALL_FAILED_VERSION_DOWNGRADE")) return DOWNGRADE;
        if (s.contains("INSTALL_FAILED_OLDER_SDK")) return OLD_WATCH;
        return OTHER;
    }
}
