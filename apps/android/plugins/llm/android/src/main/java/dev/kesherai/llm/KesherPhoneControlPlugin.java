package dev.kesherai.llm;

import android.app.Activity;
import android.app.AlertDialog;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import dev.kesherai.llm.control.PhoneControlService;

import org.json.JSONException;

/** Capacitor bridge for user-confirmed Android phone control. */
@CapacitorPlugin(name = "KesherPhoneControl")
public class KesherPhoneControlPlugin extends Plugin {
    private AlertDialog controlConsent;
    private boolean controlActive;
    private final PhoneControlService.Observer controlObserver = json -> {
        if (json == null) {
            controlActive = false;
            notifyListeners("controlStopped", new JSObject());
        } else {
            try {
                notifyListeners("controlTree", new JSObject(json));
            } catch (JSONException e) {
                endPhoneControl();
            }
        }
    };

    /** Reports whether Android has connected the accessibility service and this client is active. */
    @PluginMethod
    public void controlStatus(PluginCall call) {
        getBridge().executeOnMainThread(() -> call.resolve(new JSObject()
            .put("available", PhoneControlService.getConnected() != null)
            .put("active", controlActive)));
    }

    /** Requests native confirmation before any tree is collected or an action is accepted. */
    @PluginMethod
    public void startControl(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            PhoneControlService service = PhoneControlService.getConnected();
            if (service == null) {
                call.reject("Enable KesherAI phone control in Android Accessibility settings first.");
                return;
            }
            if (controlActive || controlConsent != null) {
                call.reject("Phone control is already active or awaiting confirmation.");
                return;
            }
            Activity activity = getActivity();
            if (activity.isFinishing() || activity.isDestroyed() || !activity.hasWindowFocus()) {
                call.reject("Open KesherAI to start phone control.");
                return;
            }
            controlConsent = new AlertDialog.Builder(activity)
                .setTitle(R.string.phone_control_consent_title)
                .setMessage(R.string.phone_control_consent_message)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.phone_control_start, (dialog, which) -> {
                    controlConsent = null;
                    controlActive = service.startControl(controlObserver);
                    if (controlActive) call.resolve(new JSObject().put("active", true));
                    else call.reject("Phone control could not show its Stop button.");
                })
                .create();
            controlConsent.setOnDismissListener(dialog -> {
                if (controlConsent != dialog) return;
                controlConsent = null;
                call.reject("Phone control was cancelled.");
            });
            controlConsent.show();
        });
    }

    /** Stops phone control or cancels a confirmation that is still open. */
    @PluginMethod
    public void stopControl(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            endPhoneControl();
            call.resolve();
        });
    }

    /** Performs an action listed for a node in the supplied tree. */
    @PluginMethod
    public void controlNode(PluginCall call) {
        Long treeId = treeId(call);
        Integer nodeId = call.getInt("nodeId");
        String action = call.getString("action");
        if (treeId == null || nodeId == null || action == null) {
            call.reject("Provide treeId, nodeId, and action.");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            PhoneControlService service = PhoneControlService.getConnected();
            boolean performed = service != null && service.performNodeAction(
                controlObserver, treeId, nodeId, action, call.getString("text"));
            call.resolve(new JSObject().put("performed", performed));
        });
    }

    /** Taps a point or swipes between two points in the supplied tree's screen bounds. */
    @PluginMethod
    public void controlGesture(PluginCall call) {
        Long treeId = treeId(call);
        Double x = call.getDouble("x");
        Double y = call.getDouble("y");
        boolean swipe = call.getData().has("endX") || call.getData().has("endY");
        Double endX = swipe ? call.getDouble("endX") : x;
        Double endY = swipe ? call.getDouble("endY") : y;
        if (treeId == null || x == null || y == null || endX == null || endY == null) {
            call.reject("Provide treeId, x, and y, with both endX and endY for a swipe.");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            PhoneControlService service = PhoneControlService.getConnected();
            if (service == null) {
                call.resolve(new JSObject().put("completed", false));
                return;
            }
            service.performGesture(controlObserver, treeId, x, y, endX, endY,
                completed -> call.resolve(new JSObject().put("completed", completed)));
        });
    }

    @Override
    protected void handleOnDestroy() {
        getBridge().executeOnMainThread(this::endPhoneControl);
        super.handleOnDestroy();
    }

    private void endPhoneControl() {
        if (controlConsent != null) controlConsent.dismiss();
        PhoneControlService service = PhoneControlService.getConnected();
        if (service != null) service.stopControl(controlObserver);
    }

    private static Long treeId(PluginCall call) {
        Integer id = call.getInt("treeId");
        return id != null ? Long.valueOf(id) : call.getLong("treeId");
    }
}
