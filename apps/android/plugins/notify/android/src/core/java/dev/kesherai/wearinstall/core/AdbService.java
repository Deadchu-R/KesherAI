package dev.kesherai.wearinstall.core;

import java.util.Locale;

/**
 * One watch address for wireless debugging: found over mDNS ({@code _adb-tls-pairing._tcp} or
 * {@code _adb-tls-connect._tcp}) or typed by the user as "ip:port" (the manual fallback). Plain Java so the checks
 * run in JVM tests: only literal local addresses and real ports get through.
 */
public final class AdbService {
    /** The mDNS service type the watch announces while "Pair new device" is open. */
    public static final String PAIRING_TYPE = "_adb-tls-pairing._tcp";
    /** The mDNS service type the watch announces while wireless debugging is on. */
    public static final String CONNECT_TYPE = "_adb-tls-connect._tcp";

    /** True for the pairing service, false for the connect service. */
    public final boolean pairing;
    /** The literal local IP address (IPv6 without brackets). */
    public final String host;
    /** The TCP port, 1 to 65535. */
    public final int port;

    private AdbService(boolean pairing, String host, int port) {
        this.pairing = pairing;
        this.host = host;
        this.port = port;
    }

    /**
     * Normalizes an mDNS service type as Android reports it ("._adb-tls-pairing._tcp", "_adb-tls-connect._tcp.local.").
     *
     * @param serviceType the type from {@code NsdServiceInfo.getServiceType()}
     * @return {@link #PAIRING_TYPE}, {@link #CONNECT_TYPE}, or null for any other service
     */
    public static String normalizeType(String serviceType) {
        if (serviceType == null) return null;
        String t = serviceType.trim().toLowerCase(Locale.ROOT);
        while (t.startsWith(".")) t = t.substring(1);
        while (t.endsWith(".")) t = t.substring(0, t.length() - 1);
        if (t.endsWith(".local")) t = t.substring(0, t.length() - ".local".length());
        if (t.equals(PAIRING_TYPE)) return PAIRING_TYPE;
        if (t.equals(CONNECT_TYPE)) return CONNECT_TYPE;
        return null;
    }

    /**
     * Builds a service from a resolved mDNS record.
     *
     * @param serviceType the record's service type (any spelling {@link #normalizeType} accepts)
     * @param host the resolved address as text
     * @param port the resolved port
     * @return the service, or null when the type is not adb's, the address is not local, or the port is out of range
     */
    public static AdbService fromRecord(String serviceType, String host, int port) {
        String type = normalizeType(serviceType);
        if (type == null || !validPort(port)) return null;
        String h = bare(host);
        if (h == null || !LocalAddress.isLocal(h)) return null;
        return new AdbService(PAIRING_TYPE.equals(type), h, port);
    }

    /**
     * The manual fallback: parses what the user typed from the watch's screen ("192.168.1.50:41235" or
     * "[fe80::1%wlan0]:41235").
     *
     * @param typed the typed text
     * @param pairing true for the pairing address, false for the connect address
     * @return the service, or null when it is not a local "ip:port"
     */
    public static AdbService fromTyped(String typed, boolean pairing) {
        String[] p = LocalAddress.split(typed);
        if (p == null) return null;
        String h = bare(p[0]);
        if (h == null || !LocalAddress.isLocal(h)) return null;
        return new AdbService(pairing, h, Integer.parseInt(p[1]));
    }

    /**
     * @param port a port number
     * @return true for 1 to 65535
     */
    public static boolean validPort(int port) {
        return port > 0 && port <= 65535;
    }

    /** "ip:port" for the screen (IPv6 in brackets). */
    @Override
    public String toString() {
        return (host.contains(":") ? "[" + host + "]" : host) + ":" + port;
    }

    private static String bare(String host) {
        if (host == null) return null;
        String h = host.trim();
        if (h.startsWith("/")) h = h.substring(1); // InetAddress.toString() style
        if (h.startsWith("[") && h.endsWith("]")) h = h.substring(1, h.length() - 1);
        return h.isEmpty() ? null : h;
    }
}
