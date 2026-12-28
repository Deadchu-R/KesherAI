package dev.kesherai.notify;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;


/**
 * KesherAI's own notifications on the phone (window.Capacitor.Plugins.KesherNotify): the web app tells
 * it where the computer is and this phone's key, and which ways are on (live connection, UnifiedPush).
 */
@CapacitorPlugin(name = "KesherNotify", permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) })
public class NotifyPlugin extends Plugin {

    /** Opens a Stremio destination in the installed Android app, including on TV. */
    @PluginMethod
    public void openStremio(PluginCall call) {
        String link = call.getString("link", "");
        Uri uri = Uri.parse(link);
        if (!link.startsWith("stremio://") || uri.getFragment() != null) {
            call.reject("Invalid Stremio link.");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW, uri).setPackage("com.stremio.one");
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException | SecurityException e) {
            call.reject("Stremio could not open this link.");
        }
    }

    /** The query marker with which a page asks for an address to open in the phone's browser. */
    private static final String EXTERNAL = "kesher-external";

    /** Whether an address carries the "open in the phone's browser" marker. */
    static boolean wantsBrowser(android.net.Uri u) {
        try {
            return u != null && u.isHierarchical() && "1".equals(u.getQueryParameter(EXTERNAL));
        } catch (Exception e) {
            return false;
        }
    }

    /** Whether an address is Google's sign-in (accounts.google.com), which refuses to run inside a WebView. */
    static boolean isGoogleSignIn(android.net.Uri u) {
        return u != null && "https".equals(u.getScheme()) && "accounts.google.com".equals(u.getHost());
    }

    /** The address without the "open in the phone's browser" marker (the browser does not need it). */
    static android.net.Uri withoutMarker(android.net.Uri u) {
        if (!wantsBrowser(u)) return u;
        android.net.Uri.Builder b = u.buildUpon().clearQuery();
        for (String name : u.getQueryParameterNames()) {
            if (EXTERNAL.equals(name)) continue;
            for (String v : u.getQueryParameters(name)) b.appendQueryParameter(name, v);
        }
        return b.build();
    }

    @Override
    public void load() {
        // Nothing here may stop the plugin from loading (then the app would have no notifications at all).
        Notes.foreground = true;
        // A crash anywhere in the app is written down first, so the next start can say what it was.
        Crashes.install(getContext());
        // The page's renderer can die (memory, a GPU driver): by default the whole app then closes with no trace.
        // Instead it is written down (shown on the home screen and sent to the computer) and the app starts again.
        try {
            getBridge().setWebViewClient(new com.getcapacitor.BridgeWebViewClient(getBridge()) {
                /**
                 * A link on a paired computer's page that leads to another site opens in the phone's browser, not in
                 * the app (the app allows any address so it can reach the user's own computer, but a web page must
                 * never replace the KesherAI interface). The app's own pages still open the computer as before.
                 */
                @Override
                public boolean shouldOverrideUrlLoading(android.webkit.WebView view, android.webkit.WebResourceRequest request) {
                    try {
                        if (request != null && request.isForMainFrame()) {
                            String target = RemoteBridge.origin(request.getUrl().toString());
                            String here = view != null && view.getUrl() != null ? RemoteBridge.origin(view.getUrl()) : null;
                            String own = RemoteBridge.origin(getBridge().getLocalUrl());
                            boolean onComputer = here != null && RemoteBridge.saved(getContext()).contains(here);
                            boolean onOtherSite = here != null && !here.equals(own);
                            // A page asks to be opened in the phone's browser (the Kesher Cloud hub's "Open in the
                            // phone's browser", ?kesher-external=1), or a page other than the app's own goes to
                            // Google's sign-in, which Google blocks inside apps (it would leave a blank page here).
                            if (target != null && !target.equals(own) && (wantsBrowser(request.getUrl()) || (onOtherSite && isGoogleSignIn(request.getUrl())))) {
                                android.content.Intent open = new android.content.Intent(android.content.Intent.ACTION_VIEW, withoutMarker(request.getUrl()));
                                open.addCategory(android.content.Intent.CATEGORY_BROWSABLE);
                                open.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                                getContext().startActivity(open);
                                return true;
                            }
                            if (onComputer && target != null && !target.equals(here) && !target.equals(own)) {
                                android.content.Intent open = new android.content.Intent(android.content.Intent.ACTION_VIEW, request.getUrl());
                                open.addCategory(android.content.Intent.CATEGORY_BROWSABLE);
                                open.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                                getContext().startActivity(open);
                                return true;
                            }
                        }
                    } catch (Throwable ignored) {
                        // fall through to Capacitor's own handling
                    }
                    return super.shouldOverrideUrlLoading(view, request);
                }

                /**
                 * The app's own pages are "cross-origin isolated" (llama.cpp in WebAssembly then uses every core). This
                 * was the speech plugin's own client; there is one client now (Capacitor keeps only the last one set).
                 */
                @Override
                public android.webkit.WebResourceResponse shouldInterceptRequest(android.webkit.WebView view, android.webkit.WebResourceRequest request) {
                    android.webkit.WebResourceResponse r = super.shouldInterceptRequest(view, request);
                    if (r != null && getBridge().getHost().equals(request.getUrl().getHost())) {
                        java.util.Map<String, String> h = r.getResponseHeaders() == null ? new java.util.HashMap<>() : new java.util.HashMap<>(r.getResponseHeaders());
                        h.put("Cross-Origin-Opener-Policy", "same-origin");
                        h.put("Cross-Origin-Embedder-Policy", "require-corp");
                        h.put("Cross-Origin-Resource-Policy", "same-origin");
                        r.setResponseHeaders(h);
                    }
                    return r;
                }

                @Override
                public boolean onRenderProcessGone(android.webkit.WebView view, android.webkit.RenderProcessGoneDetail detail) {
                    boolean crashed = android.os.Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
                    Crashes.note(getContext(), "webview: " + (view != null && view.getUrl() != null ? String.valueOf(android.net.Uri.parse(view.getUrl()).getPath()) : ""), new RuntimeException(crashed ? "The page's renderer crashed" : "The page's renderer was stopped by Android (memory)"));
                    try {
                        android.app.Activity a = (android.app.Activity) getContext();
                        // Started again once or twice; a third crash within five minutes closes the app instead, so a
                        // page that keeps crashing never loops (and never drains the battery).
                        android.content.SharedPreferences p = getContext().getSharedPreferences("kesher-renderer", android.content.Context.MODE_PRIVATE);
                        long now = System.currentTimeMillis();
                        long first = p.getLong("first", 0);
                        int count = now - first < 5 * 60_000 ? p.getInt("count", 0) + 1 : 1;
                        p.edit().putLong("first", count == 1 ? now : first).putInt("count", count).apply();
                        if (count >= 3) a.runOnUiThread(a::finishAndRemoveTask);
                        else a.runOnUiThread(a::recreate);
                    } catch (Throwable ignored) {}
                    return true;
                }
            });
            System.setProperty("kesher.webclient", "notify");
        } catch (Throwable ignored) {
            // an older Capacitor: the default handling stays
        }
        try {
            Notes.channels(getContext());
            remember(getActivity() != null ? getActivity().getIntent() : null);
        } catch (Throwable t) {
            // channels are made again before each notification
        }
    }

    /** The computers' pages get the native parts again after the app restarts (after every plugin is loaded). */
    @Override
    protected void handleOnStart() {
        super.handleOnStart();
        if (bridgeApplied) return;
        bridgeApplied = true;
        try {
            getBridge().getWebView().post(() -> RemoteBridge.apply(getBridge()));
        } catch (Throwable t) {
            // the home screen asks again before it opens a computer
        }
    }

    private boolean bridgeApplied;

    /**
     * { origin: "https://hub.example.com" }: the owner's hub page may use the app's native parts, and may hand the
     * PC's providers over ({@link #providersPcSet}). Only the app's own home screen may set it.
     */
    @PluginMethod
    public void allowHub(PluginCall call) {
        String origin = RemoteBridge.origin(call.getString("origin", ""));
        getActivity().runOnUiThread(() -> {
            String page = getBridge().getWebView().getUrl();
            if (origin == null || !isOwnPage(page)) {
                call.reject("Only the app's own screen can choose the hub.");
                return;
            }
            Prefs.of(getContext()).edit().putString(RemoteBridge.HUB_PREF, origin).apply();
            call.resolve();
            getBridge().getWebView().post(() -> {
                String error = RemoteBridge.apply(getBridge());
                if (error != null) android.util.Log.w("KesherNotify", "bridge: " + error);
            });
        });
    }

    /** Whether the page is the app's own (its local screens), not a computer's or the hub's. */
    private boolean isOwnPage(String page) {
        String own = getBridge().getScheme() + "://" + getBridge().getHost();
        return page != null && own.equals(RemoteBridge.origin(page));
    }

    /** Whether the page is the owner's hub page (the origin cloud.html chose with allowHub). */
    private boolean isHubPage(String page) {
        String hub = Prefs.of(getContext()).getString(RemoteBridge.HUB_PREF, "");
        return page != null && hub != null && !hub.isEmpty() && hub.equals(RemoteBridge.origin(page));
    }

    /** One thread for every secure-store step, so calls apply in the order they were made (a set then a wipe never swaps). */
    private final java.util.concurrent.ExecutorService secureExec = java.util.concurrent.Executors.newSingleThreadExecutor();

    /** The newest snapshot time (ms) kept next to providers_pc: an older PC message is refused, even after a wipe. */
    private long pcAt() {
        try {
            String v = SecureStore.get(getContext(), "providers_pc_at");
            return v == null || v.isEmpty() ? 0 : Long.parseLong(v);
        } catch (Throwable t) {
            return 0;
        }
    }

    /** Runs a secure-storage step off the main thread (the Keystore store blocks), for the app's own page, or also the hub's page. */
    private void secure(PluginCall call, boolean hubMayCall, java.util.function.Function<Void, com.getcapacitor.JSObject> work) {
        getActivity().runOnUiThread(() -> {
            String page = getBridge().getWebView().getUrl();
            if (!(isOwnPage(page) || (hubMayCall && isHubPage(page)))) {
                call.reject("This page may not use the stored providers.");
                return;
            }
            secureExec.execute(() -> {
                com.getcapacitor.JSObject out = null;
                try {
                    out = work.apply(null);
                } catch (Throwable t) {
                    out = null;
                }
                if (out == null) call.reject("The phone's secure storage cannot be used.");
                else call.resolve(out);
            });
        });
    }

    /** The PC's snapshot (JSON text; from the hub page) in the secure store. Never logged. */
    @PluginMethod
    public void providersPcSet(PluginCall call) {
        String json = call.getString("json", "");
        if (json == null || json.isEmpty() || json.length() > 60_000) {
            call.reject("Nothing to keep.");
            return;
        }
        long at;
        try {
            at = new org.json.JSONObject(json).optLong("at", 0);
        } catch (Throwable t) {
            call.reject("Nothing to keep.");
            return;
        }
        secure(call, true, v -> {
            if (at < pcAt()) return null; // an older snapshot than the newest seen (replay): refused
            // The time first: if the second write fails, an old snapshot is left under a newer tombstone, never the reverse.
            return SecureStore.put(getContext(), "providers_pc_at", String.valueOf(at)) && SecureStore.put(getContext(), "providers_pc", json) ? new com.getcapacitor.JSObject() : null;
        });
    }

    /**
     * Erases the PC's snapshot. With { at } (the PC turned the switch off) the time is kept as a tombstone, so an older
     * snapshot cannot come back; without it (this phone was unpaired) everything of the PC's goes, tombstone included.
     */
    @PluginMethod
    public void providersPcWipe(PluginCall call) {
        long at = call.getData().optLong("at", 0);
        secure(call, true, v -> {
            if (at > 0 && at < pcAt()) return new com.getcapacitor.JSObject(); // older than what is kept: nothing to do
            return SecureStore.put(getContext(), "providers_pc", "") && SecureStore.put(getContext(), "providers_pc_at", at > 0 ? String.valueOf(at) : "") ? new com.getcapacitor.JSObject() : null;
        });
    }

    /** The phone's own providers (JSON text), from the app's own chat page only. */
    @PluginMethod
    public void providersOwnSet(PluginCall call) {
        String json = call.getString("json", "");
        if (json == null || json.length() > 60_000) {
            call.reject("Too much to keep.");
            return;
        }
        secure(call, false, v -> SecureStore.put(getContext(), "providers_own", json) ? new com.getcapacitor.JSObject() : null);
    }

    /** { pc, own }: both stored lists as JSON text ("" when none), for the app's own chat page only (never the hub's). */
    @PluginMethod
    public void providersGet(PluginCall call) {
        secure(call, false, v -> {
            if (!SecureStore.ready(getContext())) return null;
            com.getcapacitor.JSObject o = new com.getcapacitor.JSObject();
            o.put("pc", SecureStore.get(getContext(), "providers_pc"));
            o.put("own", SecureStore.get(getContext(), "providers_own"));
            return o;
        });
    }


    /**
     * { origins: ["http://192.168.1.5:7420", …] }: the paired computers whose pages may use the app's native
     * parts. Only the app's own home screen may set this (a computer's page cannot add another origin).
     */
    @PluginMethod
    public void allowBridge(PluginCall call) {
        java.util.Set<String> origins = new java.util.HashSet<>();
        try {
            org.json.JSONArray list = call.getArray("origins");
            for (int i = 0; list != null && i < list.length() && origins.size() < 40; i++) {
                String o = RemoteBridge.origin(list.optString(i));
                if (o != null) origins.add(o);
            }
        } catch (Exception e) {
            // an empty list
        }
        getActivity().runOnUiThread(() -> {
            String page = getBridge().getWebView().getUrl();
            String own = getBridge().getScheme() + "://" + getBridge().getHost();
            if (page == null || !own.equals(RemoteBridge.origin(page))) {
                call.reject("Only the app's own screen can choose the computers.");
                return;
            }
            // This call came through the message channel that allow() replaces: answer it first, on the channel it
            // came on, and replace the channel after (answering on a removed channel ended the app natively when
            // connecting).
            Prefs.of(getContext()).edit().putStringSet(RemoteBridge.PREF, new java.util.HashSet<>(origins)).apply();
            call.resolve();
            getBridge().getWebView().post(() -> {
                String error = RemoteBridge.apply(getBridge());
                if (error != null) android.util.Log.w("KesherNotify", "bridge: " + error);
            });
        });
    }

    /** A tapped notification opened the app: keep its page until the web app asks (takeOpen). */
    private void remember(Intent i) {
        if (i == null) return;
        String path = i.getStringExtra(Notes.EXTRA_PATH);
        if (path == null || !path.startsWith("#/")) return;
        i.removeExtra(Notes.EXTRA_PATH);
        // The widget's buttons open the phone's own screens (no computer needed): a separate channel, so a page of the
        // computer's interface never takes them.
        if (path.startsWith("#/phone/")) {
            Prefs.of(getContext()).edit().putString("openPhone", path).apply();
            JSObject p = new JSObject();
            p.put("path", path);
            notifyListeners("openPhone", p);
            return;
        }
        Prefs.of(getContext()).edit().putString("open", path).apply();
        JSObject o = new JSObject();
        o.put("path", path);
        notifyListeners("open", o);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        remember(intent);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        Notes.foreground = true;
        LiveService.poke();
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        Notes.foreground = false;
    }

    /** { base, key, live, push }: saves them, asks for the notification permission once, and applies them. */
    @PluginMethod
    public void configure(PluginCall call) {
        // Only the computer the app has open may point notifications at itself (not another page).
        getActivity().runOnUiThread(() -> {
            String page = getBridge().getWebView().getUrl();
            new Thread(() -> configureFrom(call, page)).start();
        });
    }

    /** The internet link, only https (it travels over the internet). */
    private static String altOf(String alt) {
        return alt != null && alt.matches("^https://[^\\s/]+.*") ? alt : "";
    }

    private static String originOf(String url) {
        try {
            java.net.URL u = new java.net.URL(url);
            return u.getProtocol() + "://" + u.getAuthority();
        } catch (Exception e) {
            return "";
        }
    }

    private void configureFrom(PluginCall call, String page) {
        String base = call.getString("base", "");
        String key = call.getString("key", "");
        if (base == null || !base.matches("^https?://[^\\s/]+.*") || key == null || !key.startsWith("kd_")) {
            call.reject("This phone needs its own key from the computer (pair it again in Settings → Phone).");
            return;
        }
        if (page == null || !originOf(page).equals(originOf(base))) {
            call.reject("Notifications can be set only from the computer the app has open.");
            return;
        }
        Prefs.of(getContext()).edit()
            .putString("base", base)
            .putString("key", key)
            .putString("alt", altOf(call.getString("alt", "")))
            .putBoolean("live", Boolean.TRUE.equals(call.getBoolean("live", false)))
            .putBoolean("push", Boolean.TRUE.equals(call.getBoolean("push", false)))
            .apply();
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            getActivity().runOnUiThread(() -> requestPermissionForAlias("notifications", call, "afterPermission"));
            return;
        }
        apply(call);
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        apply(call);
    }

    private void apply(PluginCall call) {
        Context c = getContext();
        Intent live = new Intent(c, LiveService.class);
        if (Prefs.live(c)) {
            try {
                // Already running: starting it again would post the fixed notification again.
                if (!LiveService.alive) Crashes.startLive(c, live);
            } catch (Exception e) {
                call.reject("Android did not let the live connection start: " + e.getMessage());
                return;
            }
        } else {
            c.stopService(live);
        }
        if (Prefs.push(c)) {
            if (!Up.register(c)) Prefs.of(c).edit().putString("pushState", "no-distributor").apply();
        } else {
            Up.unregister(c);
        }
        call.resolve(state());
    }

    private JSObject state() {
        Context c = getContext();
        JSObject o = new JSObject();
        o.put("permission", NotificationManagerCompat.from(c).areNotificationsEnabled());
        o.put("live", Prefs.live(c));
        o.put("connected", LiveService.connected);
        o.put("chosen", Prefs.of(c).getBoolean("chosen", false));
        o.put("paired", !Prefs.base(c).isEmpty() && !Prefs.key(c).isEmpty());
        o.put("push", Prefs.push(c));
        o.put("pushState", Prefs.of(c).getString("pushState", ""));
        o.put("distributor", Up.distributor(c));
        o.put("distributors", Up.count(c));
        return o;
    }

    /**
     * Asks Android for the notification permission (the app's home screen does this the first time it opens, and
     * from its settings). Android shows its question at most twice; after that the state comes back unchanged
     * and the app offers Android's own settings instead.
     */
    @PluginMethod
    public void askPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            getActivity().runOnUiThread(() -> requestPermissionForAlias("notifications", call, "afterAsk"));
            return;
        }
        call.resolve(state());
    }

    @PermissionCallback
    private void afterAsk(PluginCall call) {
        call.resolve(state());
    }

    /**
     * { live }: the app's own switch for notifications, from its home screen. It takes effect at once when the
     * phone already knows a computer; otherwise at the next connection.
     */
    @PluginMethod
    public void setLive(PluginCall call) {
        Context c = getContext();
        boolean live = Boolean.TRUE.equals(call.getBoolean("live", false));
        Prefs.of(c).edit().putBoolean("live", live).putBoolean("chosen", true).apply();
        Intent service = new Intent(c, LiveService.class);
        try {
            if (live && !Prefs.base(c).isEmpty() && !Prefs.key(c).isEmpty()) { if (!LiveService.alive) Crashes.startLive(c, service); }
            else if (!live) c.stopService(service);
        } catch (Exception e) {
            call.reject("Android did not let the live connection start: " + e.getMessage());
            return;
        }
        call.resolve(state());
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(state());
    }

    /** { at, title, body }: the focus timer's "time's up" notification at `at` (ms), also with the app closed. */
    @PluginMethod
    public void focusAlarm(PluginCall call) {
        Long at = call.getLong("at");
        if (at == null || at < System.currentTimeMillis()) { call.reject("at"); return; }
        String title = call.getString("title", "KesherAI");
        String body = call.getString("body", "");
        FocusAlarm.set(getContext(), at, title.length() > 120 ? title.substring(0, 120) : title, body.length() > 300 ? body.substring(0, 300) : body);
        call.resolve();
    }

    /** { id, at, title, body }: a study reminder (the day before an assignment or exam), also with the app closed. */
    @PluginMethod
    public void remind(PluginCall call) {
        String id = call.getString("id");
        Long at = call.getLong("at");
        if (id == null || !id.matches("^[\\w-]{1,80}$") || at == null || at < System.currentTimeMillis()) { call.reject("id/at"); return; }
        String title = call.getString("title", "KesherAI");
        String body = call.getString("body", "");
        FocusAlarm.set(getContext(), "r-" + id, at, title.length() > 120 ? title.substring(0, 120) : title, body.length() > 300 ? body.substring(0, 300) : body);
        call.resolve();
    }

    /** { id }: the reminder is no longer needed (the syllabus changed). */
    @PluginMethod
    public void remindCancel(PluginCall call) {
        String id = call.getString("id");
        if (id != null) FocusAlarm.cancel(getContext(), "r-" + id);
        call.resolve();
    }

    /** The focus timer was stopped: no "time's up" notification. */
    @PluginMethod
    public void focusAlarmCancel(PluginCall call) {
        FocusAlarm.cancel(getContext());
        call.resolve();
    }

    /** { id }: the app opened this chat, so its notifications go (as in messaging apps). */
    @PluginMethod
    public void clear(PluginCall call) {
        String id = call.getString("id");
        if (id != null) Notes.cancel(getContext(), id);
        call.resolve();
    }

    /** The last crash, once: { at, where, error, stack } (empty when there was none). */
    @PluginMethod
    public void takeCrash(PluginCall call) {
        call.resolve(Crashes.take(getContext()));
    }

    /** The page a tapped notification asked for, once. */
    @PluginMethod
    public void takeOpen(PluginCall call) {
        String path = Prefs.of(getContext()).getString("open", null);
        Prefs.of(getContext()).edit().remove("open").apply();
        JSObject o = new JSObject();
        if (path != null) o.put("path", path);
        call.resolve(o);
    }

    /** The phone screen a widget button asked for (#/phone/new, live, study, chats), once. */
    @PluginMethod
    public void takeOpenPhone(PluginCall call) {
        String path = Prefs.of(getContext()).getString("openPhone", null);
        Prefs.of(getContext()).edit().remove("openPhone").apply();
        JSObject o = new JSObject();
        if (path != null) o.put("path", path);
        call.resolve(o);
    }

    /** Opens Android's settings for the fixed "connection" notification, where it can be turned off (the connection stays). */
    @PluginMethod
    public void hideFixed(PluginCall call) {
        Intent i = new Intent("android.settings.CHANNEL_NOTIFICATION_SETTINGS")
            .putExtra("android.provider.extra.APP_PACKAGE", getContext().getPackageName())
            .putExtra("android.provider.extra.CHANNEL_ID", Notes.CONNECTION)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    /** Opens Android's notification settings for KesherAI (each kind can be muted there). */
    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent i = new Intent("android.settings.APP_NOTIFICATION_SETTINGS").putExtra("android.provider.extra.APP_PACKAGE", getContext().getPackageName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }
    /**
     * True when this call comes from the app's own screen (never a computer's page): other apps' notifications are
     * private. Main thread only: WebView refuses to be read from any other thread.
     */
    private boolean ownPage() {
        String page = getBridge().getWebView().getUrl();
        String own = getBridge().getScheme() + "://" + getBridge().getHost();
        return page != null && own.equals(RemoteBridge.origin(page));
    }

    /**
     * Runs {@code body} for a call from the app's own screen only. Plugin methods run on Capacitor's plugin thread,
     * where reading the WebView's address throws; Capacitor rethrows any exception there, which ends the whole app
     * (found on a phone, 0.6.606: the app closed as soon as the phone's own screen opened, because its
     * Translate block asks {@link #otherAccess} on load). So the check and the body run on the main thread, and any
     * error rejects the call instead.
     */
    private void onOwnPage(PluginCall call, Runnable body) {
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            try {
                if (!ownPage()) {
                    call.reject("Only the app's own screen can use this.");
                    return;
                }
                body.run();
            } catch (Throwable t) {
                Crashes.note(getContext(), "KesherNotify (refused, app kept running)", t);
                call.reject(String.valueOf(t.getMessage()));
            }
        });
    }

    /** { enabled }: whether the owner allowed "Notification access" for KesherAI (the app's own screen only). */
    @PluginMethod
    public void otherAccess(PluginCall call) {
        onOwnPage(call, () -> {
            String on = android.provider.Settings.Secure.getString(getContext().getContentResolver(), "enabled_notification_listeners");
            JSObject r = new JSObject();
            r.put("enabled", on != null && on.contains(getContext().getPackageName()));
            call.resolve(r);
        });
    }

    /** Opens Android's "Notification access" screen, where the owner switches KesherAI on or off. */
    @PluginMethod
    public void openOtherAccess(PluginCall call) {
        onOwnPage(call, () -> {
            Intent i = new Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        });
    }

    /** { notes: [{ app, title, body, at }] }: the last few notifications other apps posted, newest first (memory only). */
    @PluginMethod
    public void otherList(PluginCall call) {
        onOwnPage(call, () -> {
            JSObject r = new JSObject();
            r.put("notes", OtherNotes.list());
            call.resolve(r);
        });
    }

    /** Forgets the kept notifications. */
    @PluginMethod
    public void otherClear(PluginCall call) {
        onOwnPage(call, () -> {
            OtherNotes.clear();
            call.resolve();
        });
    }

    /**
     * { name, at, text } of the newest crash file (Crashes keeps the last three in the app's private files), without
     * removing it: the phone's Settings shows it until dismissed there. Empty when there is none.
     */
    @PluginMethod
    public void crashLog(PluginCall call) {
        try {
            call.resolve(Crashes.newestFile(getContext()));
        } catch (Throwable t) {
            call.resolve(new JSObject());
        }
    }
}
