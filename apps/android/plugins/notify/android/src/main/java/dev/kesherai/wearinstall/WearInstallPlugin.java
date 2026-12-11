package dev.kesherai.wearinstall;

import android.app.Activity;
import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.view.WindowManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.tasks.Tasks;
import com.google.android.gms.wearable.CapabilityClient;
import com.google.android.gms.wearable.CapabilityInfo;
import com.google.android.gms.wearable.Node;
import com.google.android.gms.wearable.Wearable;

import dev.kesherai.wearinstall.core.AdbClient;
import dev.kesherai.wearinstall.core.InstallFlow;
import dev.kesherai.wearinstall.core.InstalledVersion;
import dev.kesherai.wearinstall.core.AdbService;
import dev.kesherai.wearinstall.core.LocalAddress;
import dev.kesherai.wearinstall.core.NetworkHint;
import dev.kesherai.wearinstall.core.Pairing;
import dev.kesherai.wearinstall.core.Problem;
import dev.kesherai.wearinstall.core.WearInstallException;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLSocket;

/**
 * Settings → Watch → "Install on watch": puts the KesherAI watch app (shipped inside this phone app, assets/wear/)
 * on a Wear OS watch from the phone itself, with no computer and no Play Store.
 *
 * <p>The phone acts as a small adb client over the home Wi-Fi: it pairs with the watch's wireless debugging using
 * the six-digit code ({@link Pairing}), then streams the APK to {@code cmd package install} ({@link AdbClient}). The
 * same screen later updates the watch app in place. The guide's state lives here ({@link InstallFlow}) so a reload of
 * the page keeps the place; every change is sent to the page as a "state" event.
 *
 * <p>JS: {@code Capacitor.Plugins.KesherWearInstall}: state(), check(), next(), back(), retry(), restart(),
 * skipPairing(), discover({ on }), pair({ code, address? }), install({ address? }); event "state".
 */
@CapacitorPlugin(name = "KesherWearInstall")
public class WearInstallPlugin extends Plugin {
    private static final String APK_ASSET = "wear/KesherAI-wear.apk";
    private static final String INFO_ASSET = "wear/wear.json";
    private static final String WATCH_PACKAGE = "dev.kesherai.app";
    private static final String WATCH_ACTIVITY = WATCH_PACKAGE + "/dev.kesherai.wear.MainActivity";
    /** How long the watch may take to answer (covers waiting for a tap on "Allow debugging?"). */
    private static final int READ_TIMEOUT_MS = 90_000;

    private final InstallFlow flow = new InstallFlow();
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private WearDiscovery discovery;
    /** The last same-network check (refreshWifi): {vpn on, phone IPv4 on Wi-Fi, prefix length}. */
    private volatile Object[] lastNetwork = {false, null, -1};
    private long watchVersion = -2; // -2 unknown, -1 not installed
    private Boolean watchAppFound;
    private boolean keepingScreenOn;

    @PluginMethod
    public void state(PluginCall call) {
        call.resolve(snapshot());
    }

    /** Looks again for the paired watch (Wear Data Layer) and the phone's Wi-Fi. */
    @PluginMethod
    public void check(PluginCall call) {
        work(() -> {
            refreshWatch();
            refreshWifi();
            publish();
            call.resolve(snapshot());
        });
    }

    @PluginMethod
    public void next(PluginCall call) {
        synchronized (flow) { flow.next(); }
        if (flow.step() == InstallFlow.Step.NETWORK) refreshWifi();
        publishAndResolve(call);
    }

    @PluginMethod
    public void back(PluginCall call) {
        synchronized (flow) { flow.back(); }
        publishAndResolve(call);
    }

    @PluginMethod
    public void retry(PluginCall call) {
        synchronized (flow) { flow.retry(); }
        publishAndResolve(call);
    }

    /** Starts the guide again (also the way to update the watch app later). */
    @PluginMethod
    public void restart(PluginCall call) {
        synchronized (flow) { flow.restart(); }
        watchVersion = -2;
        publishAndResolve(call);
    }

    @PluginMethod
    public void skipPairing(PluginCall call) {
        synchronized (flow) { flow.skipPairing(); }
        publishAndResolve(call);
    }

    /** Starts or stops looking for the watch's wireless debugging on the Wi-Fi (mDNS). */
    @PluginMethod
    public void discover(PluginCall call) {
        boolean on = call.getBoolean("on", true);
        synchronized (this) {
            if (discovery == null) {
                discovery = new WearDiscovery(getContext(), (pairing, host, port) -> {
                    synchronized (flow) { flow.address(pairing, host, port); }
                    publish();
                });
            }
            if (on) discovery.start();
            else discovery.stop();
        }
        call.resolve(snapshot());
    }

    /** Pairs with the code shown on the watch ("Pair new device"); address "ip:port" when not found automatically. */
    @PluginMethod
    public void pair(PluginCall call) {
        String code = call.getString("code", "");
        String[] where = address(call.getString("address"), true);
        if (!ready(call, where)) return;
        synchronized (flow) { flow.working(); }
        publishAndResolve(call);
        work(() -> {
            Socket plain = null;
            try {
                WearAdbKey key = WearAdbKey.load(getContext());
                SSLContext tls = WearTls.context(key);
                plain = WearTls.tcp(where[0], Integer.parseInt(where[1]), 30_000);
                final SSLSocket ssl;
                try {
                    ssl = WearTls.upgrade(tls, plain, where[0], Integer.parseInt(where[1]));
                } catch (SSLException e) {
                    throw new WearInstallException(Problem.PAIRING_CLOSED, e.getMessage());
                }
                Pairing.pair(new Pairing.Channel() {
                    @Override public InputStream in() throws IOException { return ssl.getInputStream(); }
                    @Override public OutputStream out() throws IOException { return ssl.getOutputStream(); }
                    @Override public byte[] exportKeyingMaterial(String label, int length) throws IOException {
                        return WearTls.export(ssl, label, length);
                    }
                }, code, key.publicKey(), new SecureRandom());
                synchronized (flow) { flow.pairedOk(); }
            } catch (Exception e) {
                fail(e);
            } finally {
                close(plain);
                publish();
            }
        });
    }

    /** Connects to the watch and installs (or updates) the watch app; address "ip:port" of wireless debugging. */
    @PluginMethod
    public void install(PluginCall call) {
        String[] where = address(call.getString("address"), false);
        if (!ready(call, where)) return;
        if (!hasBundledApk()) {
            synchronized (flow) { flow.failed(Problem.NO_APK_IN_BUILD, ""); }
            publishAndResolve(call);
            return;
        }
        synchronized (flow) { flow.working(); }
        publishAndResolve(call);
        work(() -> runInstall(where[0], Integer.parseInt(where[1])));
    }

    /**
     * Runs a step on the worker thread. An error that escapes there (an Error such as a missing class, not only an
     * Exception) would end the whole app; here it becomes the guide's "something went wrong" step instead.
     */
    private void work(Runnable step) {
        worker.execute(() -> {
            try {
                step.run();
            } catch (Throwable t) {
                String detail = t.getClass().getSimpleName() + (t.getMessage() == null ? "" : ": " + t.getMessage());
                synchronized (flow) { flow.failed(Problem.OTHER, detail.length() > 300 ? detail.substring(0, 300) : detail); }
                publish();
            }
        });
    }

    private void runInstall(String host, int port) {
        File apk = new File(getContext().getCacheDir(), "wear-install.apk");
        Socket[] sockets = new Socket[2];
        try {
            copyAsset(APK_ASSET, apk);
            WearAdbKey key = WearAdbKey.load(getContext());
            SSLContext tls = WearTls.context(key);
            sockets[0] = WearTls.tcp(host, port, READ_TIMEOUT_MS);
            AdbClient.Transport transport = new AdbClient.Transport() {
                @Override public InputStream in() throws IOException { return (sockets[1] != null ? sockets[1] : sockets[0]).getInputStream(); }
                @Override public OutputStream out() throws IOException { return (sockets[1] != null ? sockets[1] : sockets[0]).getOutputStream(); }
                @Override public void startTls() throws IOException { sockets[1] = WearTls.upgrade(tls, sockets[0], host, port); }
            };
            AdbClient client = new AdbClient(transport, key, new AdbClient.Listener() {
                @Override public void askOnWatch() {
                    synchronized (flow) { flow.askingOnWatch(); }
                    publish();
                }
                @Override public void progress(long sent, long total) {
                    int before = flow.percent();
                    synchronized (flow) { flow.progress(sent, total); }
                    if (flow.percent() != before) publish();
                }
            });
            client.connect();
            try {
                watchVersion = AdbClient.versionCodeIn(client.exec("dumpsys package " + WATCH_PACKAGE));
            } catch (IOException e) {
                watchVersion = -2;
            }
            try (InputStream in = new FileInputStream(apk)) {
                client.install(in, apk.length());
            }
            synchronized (flow) { flow.verifyingVersion(); }
            publish();
            // Read the version back from the watch: "Success" alone does not prove the new build is the one installed.
            JSONObject info = bundledInfo();
            long expectedCode = info == null ? -1 : info.optLong("versionCode", -1);
            String expectedName = info == null ? "" : info.optString("versionName", "");
            AdbClient.Verified v;
            try {
                v = client.verifyInstalled(WATCH_PACKAGE, expectedCode, expectedName);
            } catch (IOException e) {
                v = null; // could not ask (the watch went to sleep right after): the installer's "Success" stands
            }
            if (v != null && (v.verdict == InstalledVersion.Verdict.MISMATCH || v.verdict == InstalledVersion.Verdict.NOT_INSTALLED)) {
                watchVersion = v.version.versionCode;
                String found = v.version.label().isEmpty() ? "none" : v.version.label();
                throw new WearInstallException(Problem.VERSION_MISMATCH, "expected " + expectedName + " (" + expectedCode + "), watch has " + found);
            }
            if (v != null && v.version.versionCode >= 0) watchVersion = v.version.versionCode;
            else if (expectedCode >= 0) watchVersion = expectedCode;
            synchronized (flow) { flow.installedOk(v == null ? "" : v.version.label()); }
            publish();
            try {
                client.exec("am start -n " + WATCH_ACTIVITY); // open it on the watch; fine if this fails
            } catch (IOException ignored) {
                // the app is installed; the user can open it from the watch's app list
            }
        } catch (Exception e) {
            fail(e);
        } finally {
            close(sockets[1]);
            close(sockets[0]);
            //noinspection ResultOfMethodCallIgnored
            apk.delete();
            publish();
        }
    }

    /** Turns an exception into a plain problem code on the flow. */
    private void fail(Exception e) {
        Problem p;
        if (e instanceof WearInstallException) p = ((WearInstallException) e).problem;
        else if (e instanceof ConnectException || e instanceof NoRouteToHostException || e instanceof UnknownHostException
                || e instanceof SocketTimeoutException) p = Problem.UNREACHABLE;
        else if (e instanceof IOException) p = Problem.DROPPED;
        else p = Problem.OTHER;
        String detail = e.getClass().getSimpleName() + (e.getMessage() == null ? "" : ": " + e.getMessage());
        synchronized (flow) { flow.failed(p, detail.length() > 300 ? detail.substring(0, 300) : detail); }
    }

    /** Checks the phone and the address before any network work; rejects the call (as a flow error) otherwise. */
    private boolean ready(PluginCall call, String[] where) {
        Problem p = null;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) p = Problem.OLD_PHONE;
        else if (where == null) p = Problem.UNREACHABLE;
        if (p == null) return true;
        synchronized (flow) { flow.failed(p, where == null ? "no local address" : ""); }
        publishAndResolve(call);
        return false;
    }

    /** The typed "ip:port", or the one found on the network; null unless it is a local address. */
    private String[] address(String typed, boolean pairing) {
        if (typed != null && !typed.trim().isEmpty()) {
            // The manual fallback: the "ip:port" the user read off the watch.
            AdbService s = AdbService.fromTyped(typed, pairing);
            if (s != null) {
                synchronized (flow) { flow.address(pairing, s.host, s.port); }
                return new String[] {s.host, String.valueOf(s.port)};
            }
            if (LocalAddress.split(typed) != null) return null; // an "ip:port", but not a local one
        }
        String[] p;
        synchronized (flow) {
            String host = pairing ? flow.pairHost() : flow.connectHost();
            int port = pairing ? flow.pairPort() : flow.connectPort();
            if (host.isEmpty() || port <= 0) return null;
            p = new String[] {host, String.valueOf(port)};
        }
        return LocalAddress.isLocal(p[0]) ? p : null;
    }

    private void refreshWatch() {
        Context c = getContext();
        String name = null;
        try {
            List<Node> nodes = Tasks.await(Wearable.getNodeClient(c).getConnectedNodes(), 5, TimeUnit.SECONDS);
            for (Node n : nodes) {
                if (n.isNearby() || name == null) name = n.getDisplayName();
            }
            CapabilityInfo info = Tasks.await(Wearable.getCapabilityClient(c)
                    .getCapability("kesher_wear_approvals", CapabilityClient.FILTER_REACHABLE), 5, TimeUnit.SECONDS);
            watchAppFound = !info.getNodes().isEmpty();
        } catch (Exception e) {
            // No Google Play services or no Wear OS app on this phone: no watch found; the guide still works.
            watchAppFound = null;
        }
        synchronized (flow) { flow.watch(name); }
    }

    /** Same-network check: on Wi-Fi? a VPN on? the phone's Wi-Fi IPv4 address and prefix, for the subnet hint. */
    private void refreshWifi() {
        boolean wifi = false, vpn = false;
        String ip = null;
        int prefix = -1;
        ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm != null) {
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(n);
                if (caps == null) continue;
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) vpn = true;
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                    wifi = true;
                    LinkProperties lp = cm.getLinkProperties(n);
                    if (lp != null && ip == null) {
                        for (LinkAddress la : lp.getLinkAddresses()) {
                            if (la.getAddress() instanceof java.net.Inet4Address) {
                                ip = la.getAddress().getHostAddress();
                                prefix = la.getPrefixLength();
                                break;
                            }
                        }
                    }
                }
            }
        }
        lastNetwork = new Object[] {vpn, ip, prefix};
        synchronized (flow) { flow.network(wifi); }
    }

    private boolean hasBundledApk() {
        try (InputStream in = getContext().getAssets().open(APK_ASSET)) {
            return in.read() >= 0;
        } catch (IOException e) {
            return false;
        }
    }

    /** assets/wear/wear.json, written by the Android workflow: { versionCode, versionName }. */
    private JSONObject bundledInfo() {
        try (InputStream in = getContext().getAssets().open(INFO_ASSET)) {
            byte[] b = new byte[4096];
            int n = in.read(b);
            return new JSONObject(new String(b, 0, Math.max(n, 0), StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    private void copyAsset(String asset, File to) throws IOException {
        try (InputStream in = getContext().getAssets().open(asset); OutputStream out = new FileOutputStream(to)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        }
    }

    private JSObject snapshot() {
        JSObject o = new JSObject();
        synchronized (flow) {
            o.put("step", flow.step().name());
            o.put("status", flow.status().name());
            o.put("problem", flow.problem() == null ? null : flow.problem().name());
            o.put("detail", flow.detail());
            o.put("percent", flow.percent());
            o.put("askOnWatch", flow.askOnWatch());
            o.put("verifying", flow.verifying());
            o.put("verifiedVersion", flow.verifiedVersion());
            o.put("canNext", flow.canNext());
            o.put("canBack", flow.canBack());
            o.put("revision", flow.revision());
            o.put("watchName", flow.watchName());
            o.put("watchChecked", flow.watchChecked());
            o.put("phoneOnWifi", flow.phoneOnWifi());
            String watchHost = !flow.connectHost().isEmpty() ? flow.connectHost() : flow.pairHost();
            Object[] net = lastNetwork;
            boolean vpn = (Boolean) net[0];
            o.put("phoneVpn", vpn);
            NetworkHint hint = NetworkHint.choose(flow.phoneOnWifi(), vpn, (String) net[1], (Integer) net[2], watchHost);
            o.put("networkHint", hint.name());
            o.put("networkHintText", new JSObject().put("he", hint.words(true)).put("en", hint.words(false)));
            o.put("paired", flow.paired());
            o.put("installed", flow.installed());
            o.put("pairAddress", flow.pairPort() > 0 ? flow.pairHost() + ":" + flow.pairPort() : "");
            o.put("connectAddress", flow.connectPort() > 0 ? flow.connectHost() + ":" + flow.connectPort() : "");
        }
        o.put("watchAppFound", watchAppFound);
        o.put("watchVersion", watchVersion);
        o.put("phoneSupported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        JSONObject info = bundledInfo();
        JSObject b = new JSObject();
        b.put("available", hasBundledApk());
        b.put("versionCode", info == null ? -1 : info.optLong("versionCode", -1));
        b.put("versionName", info == null ? "" : info.optString("versionName", ""));
        o.put("bundled", b);
        return o;
    }

    private void publishAndResolve(PluginCall call) {
        publish();
        call.resolve(snapshot());
    }

    /** Sends the state to the page, and keeps the phone's screen on while working (leaving it can stop the transfer). */
    private void publish() {
        boolean working = flow.status() == InstallFlow.Status.WORKING;
        Activity a = getActivity();
        if (a != null && working != keepingScreenOn) {
            keepingScreenOn = working;
            a.runOnUiThread(() -> {
                if (working) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }
        notifyListeners("state", snapshot());
    }

    private static void close(Socket s) {
        if (s == null) return;
        try {
            s.close();
        } catch (IOException ignored) {
            // closing anyway
        }
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (this) {
            if (discovery != null) discovery.stop();
        }
        worker.shutdownNow();
    }
}
