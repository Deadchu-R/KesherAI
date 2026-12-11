package dev.kesherai.wearinstall.core;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The watch app's version as the watch itself reports it after an install, read from the output of
 * {@code dumpsys package <pkg>} ("versionCode=412 minSdk=30 …" and "versionName=0.6.610") or, as a fallback, of
 * {@code pm list packages --show-versioncode <pkg>} ("package:dev.kesherai.app versionCode:412"). Pure Java, so the
 * check that "what is on the watch is what we sent" is unit tested byte for byte.
 */
public final class InstalledVersion {
    /** What the check found. */
    public enum Verdict {
        /** The watch has exactly the version that was sent. */
        MATCH,
        /** The watch has the package, but another version (the install did not take). */
        MISMATCH,
        /** The watch does not list the package at all. */
        NOT_INSTALLED,
        /** The output could not be read (an old watch, a cut connection): not counted as a failure. */
        UNKNOWN
    }

    private static final Pattern DUMPSYS_CODE = Pattern.compile("\\bversionCode=(\\d+)");
    private static final Pattern DUMPSYS_NAME = Pattern.compile("\\bversionName=([^\\r\\n]*)");
    private static final Pattern NOT_FOUND = Pattern.compile("Unable to find package|not found", Pattern.CASE_INSENSITIVE);

    /** The versionCode, or -1 when the output names none. */
    public final long versionCode;
    /** The versionName, or "" when the output names none. */
    public final String versionName;

    private InstalledVersion(long versionCode, String versionName) {
        this.versionCode = versionCode;
        this.versionName = versionName;
    }

    /**
     * Reads {@code dumpsys package <pkg>} output (the first package block counts: dumpsys lists the installed copy
     * before any hidden system copy).
     *
     * @param dumpsys what the watch printed; null reads as empty
     * @return the version; versionCode -1 when there is none
     */
    public static InstalledVersion fromDumpsys(String dumpsys) {
        String s = dumpsys == null ? "" : dumpsys;
        Matcher c = DUMPSYS_CODE.matcher(s);
        Matcher n = DUMPSYS_NAME.matcher(s);
        long code = c.find() ? parse(c.group(1)) : -1;
        // dumpsys gives versionName a line of its own; the name may hold a space ("0.6.610 (412)").
        return new InstalledVersion(code, n.find() ? n.group(1).trim() : "");
    }

    /**
     * Reads {@code pm list packages --show-versioncode <pkg>} output. {@code pm list packages} matches by substring,
     * so only the line whose name is exactly {@code pkg} counts.
     *
     * @param output what the watch printed; null reads as empty
     * @param pkg the package name, e.g. {@code dev.kesherai.app}
     * @return the version (no versionName in this form); versionCode -1 when the package is not listed
     */
    public static InstalledVersion fromPmList(String output, String pkg) {
        String s = output == null ? "" : output;
        for (String line : s.split("\\r?\\n")) {
            String t = line.trim();
            if (!t.startsWith("package:")) continue;
            String[] parts = t.substring("package:".length()).split("\\s+");
            if (parts.length == 0 || !parts[0].equals(pkg)) continue;
            for (int i = 1; i < parts.length; i++) {
                if (parts[i].startsWith("versionCode:")) return new InstalledVersion(parse(parts[i].substring("versionCode:".length())), "");
            }
            return new InstalledVersion(-1, "");
        }
        return new InstalledVersion(-1, "");
    }

    /** True when the output says plainly that the package is not there (not just "could not read"). */
    public static boolean saysNotFound(String output) {
        return output != null && NOT_FOUND.matcher(output).find();
    }

    /**
     * Compares what the watch reports with what was sent. The versionCode decides; the versionName is compared only
     * when both sides have one (the pm-list fallback has none).
     *
     * @param expectedCode the bundled APK's versionCode (from wear.json); -1 or less when unknown
     * @param expectedName the bundled APK's versionName; may be empty
     * @param notFound true when the watch said the package does not exist
     * @return the verdict
     */
    public Verdict check(long expectedCode, String expectedName, boolean notFound) {
        if (versionCode < 0) return notFound ? Verdict.NOT_INSTALLED : Verdict.UNKNOWN;
        if (expectedCode < 0) return Verdict.UNKNOWN;
        if (versionCode != expectedCode) return Verdict.MISMATCH;
        if (expectedName != null && !expectedName.isEmpty() && !versionName.isEmpty() && !versionName.equals(expectedName)) {
            return Verdict.MISMATCH;
        }
        return Verdict.MATCH;
    }

    /** "0.6.610 (412)", "412" or "" for the screen. */
    public String label() {
        if (versionCode < 0) return "";
        if (versionName.isEmpty()) return String.valueOf(versionCode);
        // KesherAI's own names already end in "(412)"; do not repeat the code.
        return versionName.contains("(" + versionCode + ")") ? versionName : versionName + " (" + versionCode + ")";
    }

    private static long parse(String digits) {
        try {
            return Long.parseLong(digits);
        } catch (NumberFormatException e) {
            return -1;
        }
    }
}
