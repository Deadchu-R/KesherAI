package dev.kesherai.llm;

import android.content.Context;
import android.os.Build;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.Locale;

/**
 * Detects the phone's Qualcomm Snapdragon system-on-chip and binds an isolated
 * copy of the Hexagon HTP (QNN) dispatch libraries for LiteRT-LM's NPU backend.
 *
 * Snapdragon 8 Elite (SM8750) uses the HTP V79 skeleton, Snapdragon 8 Gen 3
 * (SM8650) the V73 one. Each SoC gets its own dispatch directory under the app
 * cache, so two different SoC profiles never load skeleton .so files into the
 * same process from the same path (which would collide), and the app log shows
 * which HTP version the NPU backend initialized with.
 */
public final class SoCProfileDetector {
    private static final String TAG = "KesherAI";

    /** A known Snapdragon profile, or UNKNOWN. */
    public enum Profile {
        SM8750("SM8750", "Snapdragon 8 Elite", "V79"),
        SM8650("SM8650", "Snapdragon 8 Gen 3", "V73"),
        UNKNOWN("", "unknown", "");

        /** The SoC model string as Build.SOC_MODEL / ro.soc.model reports it. */
        public final String socModel;
        /** Human-readable chip name. */
        public final String chipName;
        /** Hexagon HTP skeleton version this chip needs. */
        public final String htpVersion;

        Profile(String socModel, String chipName, String htpVersion) {
            this.socModel = socModel;
            this.chipName = chipName;
            this.htpVersion = htpVersion;
        }

        public boolean isQualcommHtp() {
            return this != UNKNOWN;
        }
    }

    private SoCProfileDetector() {}

    /**
     * Reads the SoC model from Build.SOC_MODEL (API 31+), then Build.HARDWARE,
     * then the ro.soc.model / ro.board.platform system properties, and matches
     * it against the known Snapdragon profiles.
     */
    public static Profile detect() {
        String soc = Build.VERSION.SDK_INT >= 31 && Build.SOC_MODEL != null ? Build.SOC_MODEL : "";
        String hw = Build.HARDWARE != null ? Build.HARDWARE : "";
        String combined = (soc + " " + hw + " " + prop("ro.soc.model") + " " + prop("ro.board.platform")).toUpperCase(Locale.ROOT);
        if (combined.contains("SM8750")) return Profile.SM8750;
        if (combined.contains("SM8650")) return Profile.SM8650;
        return Profile.UNKNOWN;
    }

    /**
     * Copies the QNN / Hexagon HTP dispatch libraries from the app's native
     * library dir into an isolated per-SoC directory under the app cache and
     * points the runtime's library path at it. Only the HTP skeleton matching
     * the detected chip is copied, so the NPU backend initializes with exactly
     * one skeleton (HTP V79 on SM8750, V73 on SM8650) and no other SoC's
     * dispatch .so can collide with it. Returns the bound directory, or null
     * when there is nothing to bind (not a known Snapdragon, or no libs).
     */
    public static File bindDispatchDirs(Context ctx, Profile profile) {
        if (ctx == null || !profile.isQualcommHtp()) return null;
        File nativeDir = new File(ctx.getApplicationInfo().nativeLibraryDir);
        String skel = "libQnnHtp" + profile.htpVersion + "Skel.so";
        File skelSrc = new File(nativeDir, skel);
        File htpSrc = new File(nativeDir, "libQnnHtp.so");
        if (!skelSrc.exists() && !htpSrc.exists()) {
            Log.w(TAG, "Backend.NPU: no QNN HTP dispatch libraries in " + nativeDir + " for " + profile.socModel);
            return null;
        }
        File out = new File(ctx.getCacheDir(), "kesher-htp-dispatch/" + profile.socModel.toLowerCase(Locale.ROOT));
        if (!out.exists()) out.mkdirs();
        copyIfExists(skelSrc, new File(out, skel));
        copyIfExists(htpSrc, new File(out, "libQnnHtp.so"));
        // The core QNN libraries are shared (same ABI); the per-SoC skeleton is what must stay isolated.
        for (String lib : new String[]{"libQnnSystem.so", "libQnnHtpPrepare.so", "libQnnHtpNetRunExtensions.so"}) {
            copyIfExists(new File(nativeDir, lib), new File(out, lib));
        }
        // Point the QNN runtime at the isolated directory before the engine loads.
        System.setProperty("qnn.htp.dispatch.library.path", out.getAbsolutePath());
        try {
            System.loadLibrary("QnnHtp" + profile.htpVersion + "Skel");
        } catch (Throwable notBundled) {
            // Not fatal: LiteRT-LM loads the skeleton from the dispatch path itself.
            Log.i(TAG, "Backend.NPU: skeleton " + skel + " not preloaded (" + notBundled.getMessage() + "), using dispatch path");
        }
        return out;
    }

    /**
     * The line the app log shows when the NPU backend initializes:
     * "Backend.NPU initialization with HTP V79 on SM8750 (Snapdragon 8 Elite), dispatch <dir>".
     */
    public static String logLine(Profile profile, File dispatchDir) {
        if (!profile.isQualcommHtp()) return "Backend.NPU initialization: no known Snapdragon HTP profile";
        return "Backend.NPU initialization with HTP " + profile.htpVersion + " on " + profile.socModel
                + " (" + profile.chipName + "), dispatch " + (dispatchDir != null ? dispatchDir.getAbsolutePath() : "none");
    }

    private static void copyIfExists(File src, File dst) {
        if (!src.exists()) return;
        try (InputStream in = new FileInputStream(src); FileOutputStream out = new FileOutputStream(dst)) {
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        } catch (Throwable t) {
            Log.w(TAG, "SoCProfileDetector: could not copy " + src.getName() + ": " + t.getMessage());
        }
    }

    private static String prop(String name) {
        try {
            Process p = Runtime.getRuntime().exec(new String[]{"/system/bin/getprop", name});
            byte[] b = new byte[256];
            int n = p.getInputStream().read(b);
            p.waitFor();
            return n > 0 ? new String(b, 0, n).trim() : "";
        } catch (Throwable t) {
            return "";
        }
    }
}
