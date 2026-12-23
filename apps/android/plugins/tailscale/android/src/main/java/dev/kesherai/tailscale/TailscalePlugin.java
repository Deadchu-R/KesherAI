package dev.kesherai.tailscale;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Turns Tailscale on from KesherAI, so the phone reaches the PC directly when it is away from home.
 *
 * The Tailscale Android app has an exported receiver (com.tailscale.ipn/.IPNReceiver) that connects or
 * disconnects its VPN when it gets the CONNECT_VPN / DISCONNECT_VPN broadcast (the same one Tasker uses). It
 * works once Tailscale was set up and allowed as the phone's VPN. When the broadcast cannot be sent (Tailscale
 * not installed, an older version), open() starts the Tailscale app so the person taps Connect there.
 * Nothing else is sent: no data, no addresses.
 */
@CapacitorPlugin(name = "KesherTailscale")
public class TailscalePlugin extends Plugin {

    private static final String PACKAGE = "com.tailscale.ipn";
    private static final String RECEIVER = "com.tailscale.ipn.IPNReceiver";
    private static final String CONNECT = "com.tailscale.ipn.CONNECT_VPN";
    private static final String DISCONNECT = "com.tailscale.ipn.DISCONNECT_VPN";

    /** Whether the Tailscale app is installed: { installed: boolean }. */
    @PluginMethod
    public void installed(PluginCall call) {
        JSObject out = new JSObject();
        out.put("installed", isInstalled());
        call.resolve(out);
    }

    /**
     * Sends Tailscale's CONNECT_VPN broadcast to its receiver (explicit: only Tailscale gets it). Resolves with
     * { wasOn: boolean }: whether a VPN was already up before (then it is the person's, and KesherAI leaves it on).
     */
    @PluginMethod
    public void connect(PluginCall call) {
        JSObject out = new JSObject();
        out.put("wasOn", vpnUp());
        send(call, CONNECT, out);
    }

    /** Sends Tailscale's DISCONNECT_VPN broadcast: the phone's page calls it only for a VPN that KesherAI turned on. */
    @PluginMethod
    public void disconnect(PluginCall call) {
        send(call, DISCONNECT, new JSObject());
    }

    private void send(PluginCall call, String action, JSObject out) {
        if (!isInstalled()) {
            call.reject("Tailscale is not installed", "NOT_INSTALLED");
            return;
        }
        try {
            Intent intent = new Intent(action);
            intent.setComponent(new ComponentName(PACKAGE, RECEIVER));
            getContext().sendBroadcast(intent);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Could not ask Tailscale: " + e.getMessage(), "SEND_FAILED");
        }
    }

    /** Opens the Tailscale app (the fallback: the person taps Connect there). */
    @PluginMethod
    public void open(PluginCall call) {
        Intent launch = getContext().getPackageManager().getLaunchIntentForPackage(PACKAGE);
        if (launch == null) {
            call.reject("Tailscale is not installed", "NOT_INSTALLED");
            return;
        }
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(launch);
        call.resolve();
    }

    /** Whether any VPN is up now; true when it cannot be told (so a VPN is never turned off by mistake). */
    private boolean vpnUp() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(n);
                if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return true;
            }
            return false;
        } catch (Exception e) {
            return true;
        }
    }

    private boolean isInstalled() {
        try {
            getContext().getPackageManager().getPackageInfo(PACKAGE, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }
}
