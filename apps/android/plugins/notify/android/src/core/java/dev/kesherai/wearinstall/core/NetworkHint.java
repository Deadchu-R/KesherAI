package dev.kesherai.wearinstall.core;

/**
 * The same-network check before pairing: the phone must be on the watch's Wi-Fi, and a VPN on the phone often
 * hides the local network (mDNS finds nothing, and local addresses go into the tunnel). Picks one hint; plain Java
 * so the choice is covered by JVM tests. The phone's screen shows the words (Hebrew and English, {@link #words}).
 */
public enum NetworkHint {
    /** On Wi-Fi, no VPN: nothing to say. */
    OK,
    /** Not on Wi-Fi (mobile data only, or nothing). */
    NO_WIFI,
    /** On Wi-Fi, but a VPN is on. */
    VPN_ON,
    /** Not on Wi-Fi and a VPN is on. */
    NO_WIFI_VPN,
    /** On Wi-Fi, but the watch's address is not on the phone's Wi-Fi subnet (another network, or a guest network). */
    OTHER_SUBNET;

    /**
     * Picks the hint from what Android's ConnectivityManager reports.
     *
     * @param onWifi true when a Wi-Fi network is connected
     * @param vpnActive true when a VPN network is active
     * @return the hint to show
     */
    public static NetworkHint choose(boolean onWifi, boolean vpnActive) {
        if (!onWifi) return vpnActive ? NO_WIFI_VPN : NO_WIFI;
        return vpnActive ? VPN_ON : OK;
    }

    /**
     * Like {@link #choose(boolean, boolean)}, and also checks the watch's address against the phone's own Wi-Fi
     * address (IPv4 only; anything it cannot compare counts as the same network).
     *
     * @param onWifi true when a Wi-Fi network is connected
     * @param vpnActive true when a VPN network is active
     * @param phoneIp the phone's IPv4 address on the Wi-Fi, or null
     * @param prefixLength the Wi-Fi subnet's prefix length (e.g. 24), or -1 when unknown
     * @param watchIp the watch's address (found or typed), or null
     * @return the hint to show
     */
    public static NetworkHint choose(boolean onWifi, boolean vpnActive, String phoneIp, int prefixLength, String watchIp) {
        NetworkHint base = choose(onWifi, vpnActive);
        if (base != OK) return base;
        return sameSubnet(phoneIp, prefixLength, watchIp) ? OK : OTHER_SUBNET;
    }

    /**
     * @param a an IPv4 address
     * @param prefixLength the subnet prefix length, 0 to 32
     * @param b another IPv4 address
     * @return false only when both are IPv4 and differ inside the prefix; true when it cannot tell
     */
    public static boolean sameSubnet(String a, int prefixLength, String b) {
        long x = ipv4(a), y = ipv4(b);
        if (x < 0 || y < 0 || prefixLength < 0 || prefixLength > 32) return true;
        long mask = prefixLength == 0 ? 0 : (0xFFFFFFFFL << (32 - prefixLength)) & 0xFFFFFFFFL;
        return (x & mask) == (y & mask);
    }

    /**
     * The hint in plain words.
     *
     * @param hebrew true for Hebrew, false for English
     * @return the text, empty for {@link #OK}
     */
    public String words(boolean hebrew) {
        switch (this) {
            case NO_WIFI:
                return hebrew ? "הטלפון לא מחובר ל-Wi-Fi. לחבר אותו לאותה רשת Wi-Fi של השעון."
                        : "This phone is not on Wi-Fi. Connect it to the same Wi-Fi as the watch.";
            case VPN_ON:
                return hebrew ? "VPN פועל בטלפון ועלול להסתיר את הרשת הביתית. אם השעון לא נמצא, לכבות את ה-VPN לרגע."
                        : "A VPN is on and may hide the home network. If the watch is not found, turn the VPN off for a moment.";
            case NO_WIFI_VPN:
                return hebrew ? "הטלפון לא מחובר ל-Wi-Fi ו-VPN פועל. לחבר לאותה רשת Wi-Fi של השעון ולכבות את ה-VPN לרגע."
                        : "This phone is not on Wi-Fi and a VPN is on. Connect to the watch's Wi-Fi and turn the VPN off for a moment.";
            case OTHER_SUBNET:
                return hebrew ? "השעון ברשת אחרת מהטלפון. לחבר את שניהם לאותה רשת Wi-Fi (לא רשת אורחים)."
                        : "The watch is on another network. Connect both to the same Wi-Fi (not a guest network).";
            default:
                return "";
        }
    }

    private static long ipv4(String s) {
        if (s == null || !s.trim().matches("\\d{1,3}(\\.\\d{1,3}){3}")) return -1;
        long v = 0;
        for (String part : s.trim().split("\\.")) {
            int o = Integer.parseInt(part);
            if (o > 255) return -1;
            v = (v << 8) | o;
        }
        return v;
    }
}
