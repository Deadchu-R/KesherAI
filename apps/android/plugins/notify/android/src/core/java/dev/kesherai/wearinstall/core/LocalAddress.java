package dev.kesherai.wearinstall.core;

/**
 * Guards "nothing leaves the local network": the watch's address must be a literal private or link-local IP
 * (no host names, so nothing is looked up in DNS either).
 */
public final class LocalAddress {
    private LocalAddress() {}

    /**
     * @param host what the user typed or the network discovery found
     * @return true for 10/8, 172.16/12, 192.168/16, 169.254/16 and IPv6 link-local (fe80::/10) or unique-local (fc00::/7)
     */
    public static boolean isLocal(String host) {
        if (host == null) return false;
        String h = host.trim();
        if (h.matches("\\d{1,3}(\\.\\d{1,3}){3}")) {
            String[] p = h.split("\\.");
            int[] o = new int[4];
            for (int i = 0; i < 4; i++) {
                o[i] = Integer.parseInt(p[i]);
                if (o[i] > 255) return false;
            }
            return o[0] == 10 || (o[0] == 172 && o[1] >= 16 && o[1] <= 31) || (o[0] == 192 && o[1] == 168)
                    || (o[0] == 169 && o[1] == 254);
        }
        String v6 = h.toLowerCase(java.util.Locale.ROOT);
        if (v6.startsWith("[") && v6.endsWith("]")) v6 = v6.substring(1, v6.length() - 1);
        if (!v6.matches("[0-9a-f:]+(%[0-9a-z._-]+)?") || !v6.contains(":")) return false;
        // The first group must be written in full: "fd::1" is 00fd::1 and "fe8::1" is 0fe8::1, neither local.
        return v6.matches("fe[89ab][0-9a-f]:.*") || v6.matches("f[cd][0-9a-f]{2}:.*");
    }

    /**
     * Splits "192.168.1.50:41235" (what the watch shows) into host and port.
     *
     * @return {host, port} or null when it is not that shape
     */
    public static String[] split(String hostPort) {
        if (hostPort == null) return null;
        String s = hostPort.trim();
        int i = s.lastIndexOf(':');
        if (i <= 0 || i == s.length() - 1) return null;
        String host = s.substring(0, i), port = s.substring(i + 1);
        if (!port.matches("\\d{1,5}") || Integer.parseInt(port) > 65535 || Integer.parseInt(port) == 0) return null;
        return new String[] {host, port};
    }
}
