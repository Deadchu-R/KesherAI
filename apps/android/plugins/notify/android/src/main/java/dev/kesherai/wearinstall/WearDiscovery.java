package dev.kesherai.wearinstall;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;

import dev.kesherai.wearinstall.core.LocalAddress;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

/**
 * Finds the watch on the Wi-Fi the way {@code adb} does: wireless debugging announces itself over mDNS as
 * {@code _adb-tls-pairing._tcp} (while "Pair new device" is open) and {@code _adb-tls-connect._tcp}. So the user
 * usually types only the six-digit code. Only local addresses are reported, and never the phone's own.
 */
final class WearDiscovery {
    /** Gets each address found. */
    interface Found {
        void found(boolean pairing, String host, int port);
    }

    static final String PAIRING = "_adb-tls-pairing._tcp";
    static final String CONNECT = "_adb-tls-connect._tcp";

    private final NsdManager nsd;
    private final Found sink;
    private final ArrayDeque<NsdServiceInfo> toResolve = new ArrayDeque<>();
    private final Set<NsdManager.DiscoveryListener> running = new HashSet<>();
    private boolean resolving;

    WearDiscovery(Context context, Found sink) {
        this.nsd = (NsdManager) context.getSystemService(Context.NSD_SERVICE);
        this.sink = sink;
    }

    /** Starts looking (both service types); safe to call again. */
    synchronized void start() {
        if (nsd == null || !running.isEmpty()) return;
        for (String type : new String[] {PAIRING, CONNECT}) {
            NsdManager.DiscoveryListener l = listener();
            running.add(l);
            try {
                nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, l);
            } catch (RuntimeException e) {
                running.remove(l);
            }
        }
    }

    /** Stops looking. */
    synchronized void stop() {
        for (NsdManager.DiscoveryListener l : running) {
            try {
                nsd.stopServiceDiscovery(l);
            } catch (RuntimeException ignored) {
                // already stopped
            }
        }
        running.clear();
        toResolve.clear();
    }

    private NsdManager.DiscoveryListener listener() {
        return new NsdManager.DiscoveryListener() {
            @Override public void onDiscoveryStarted(String type) {}
            @Override public void onDiscoveryStopped(String type) {}
            @Override public void onStartDiscoveryFailed(String type, int code) {}
            @Override public void onStopDiscoveryFailed(String type, int code) {}
            @Override public void onServiceLost(NsdServiceInfo info) {}
            @Override public void onServiceFound(NsdServiceInfo info) {
                synchronized (WearDiscovery.this) {
                    toResolve.add(info);
                    resolveNext();
                }
            }
        };
    }

    /** NsdManager resolves one service at a time on older Android versions. */
    @SuppressWarnings("deprecation")
    private synchronized void resolveNext() {
        if (resolving || toResolve.isEmpty()) return;
        resolving = true;
        NsdServiceInfo info = toResolve.poll();
        try {
            resolveOne(info);
        } catch (RuntimeException e) {
            // NsdManager refused (e.g. a listener still in use): skip this one; an error here ends the app.
            done();
        }
    }

    @SuppressWarnings("deprecation")
    private void resolveOne(NsdServiceInfo info) {
        nsd.resolveService(info, new NsdManager.ResolveListener() {
            @Override public void onResolveFailed(NsdServiceInfo i, int code) { done(); }
            @Override public void onServiceResolved(NsdServiceInfo i) {
                InetAddress a = i.getHost();
                String type = i.getServiceType() == null ? "" : i.getServiceType();
                if (a != null && !own(a)) {
                    String host = a.getHostAddress();
                    if (LocalAddress.isLocal(host)) sink.found(type.contains("pairing"), host, i.getPort());
                }
                done();
            }
        });
    }

    private synchronized void done() {
        resolving = false;
        resolveNext();
    }

    /** True when the address is this phone's own (its own wireless debugging must not be picked). */
    private static boolean own(InetAddress a) {
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                for (InetAddress mine : Collections.list(n.getInetAddresses())) {
                    if (mine instanceof Inet4Address && mine.equals(a)) return true;
                }
            }
        } catch (Exception ignored) {
            // no interfaces listed: treat as not ours
        }
        return false;
    }
}
