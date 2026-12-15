package dev.kesherai.screen;

import android.accessibilityservice.AccessibilityService;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.hardware.HardwareBuffer;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;

import androidx.annotation.RequiresApi;

import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

import java.io.ByteArrayOutputStream;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;

/** Captures the default display only while Android has this accessibility service enabled. */
public class ScreenshotService extends AccessibilityService {
    private static final long CAPTURE_INTERVAL_MS = 1000;
    private static final Executor CAPTURE_WORKER = Executors.newSingleThreadExecutor();
    // Keep the cooldown across service reconnects. Accessed only on the main thread.
    private static long nextCaptureAt;
    private static ScreenshotService connected;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private PluginCall pending;

    @Override
    protected void onServiceConnected() {
        connected = this;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {}

    @Override
    public void onInterrupt() {}

    @Override
    public boolean onUnbind(Intent intent) {
        disconnect();
        return super.onUnbind(intent);
    }

    @Override
    public void onDestroy() {
        disconnect();
        super.onDestroy();
    }

    private void disconnect() {
        if (connected == this) connected = null;
        handler.removeCallbacksAndMessages(null);
        if (pending != null) reject(pending, "Screen capture service disconnected.", "CAPTURE_UNAVAILABLE");
    }

    static void capture(PluginCall call, BooleanSupplier isOwnPage) {
        // Capacitor calls plugins off the main thread; serialize service state with its lifecycle.
        new Handler(Looper.getMainLooper()).post(() -> {
            if (!isOwnPage.getAsBoolean()) {
                call.reject("Only the app's own page can capture the screen.", "CAPTURE_UNAVAILABLE");
                return;
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
                call.reject("Screen capture requires Android 11 or newer.", "CAPTURE_UNAVAILABLE");
                return;
            }
            if (connected == null) {
                call.reject("Enable KesherAI screen capture in Android accessibility settings.", "CAPTURE_UNAVAILABLE");
                return;
            }
            if (connected.pending != null) {
                call.reject("A screen capture is already pending.", "CAPTURE_BUSY");
                return;
            }
            connected.pending = call;
            connected.scheduleCapture(call, isOwnPage, true);
        });
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private void scheduleCapture(PluginCall call, BooleanSupplier isOwnPage, boolean retry) {
        handler.postAtTime(() -> requestCapture(call, isOwnPage, retry), nextCaptureAt);
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private void requestCapture(PluginCall call, BooleanSupplier isOwnPage, boolean retry) {
        if (pending != call) return;
        if (!isOwnPage.getAsBoolean()) {
            reject(call, "Only the app's own page can capture the screen.", "CAPTURE_UNAVAILABLE");
            return;
        }
        nextCaptureAt = SystemClock.uptimeMillis() + CAPTURE_INTERVAL_MS;
        try {
            takeScreenshot(Display.DEFAULT_DISPLAY, CAPTURE_WORKER, new TakeScreenshotCallback() {
                @Override
                public void onSuccess(ScreenshotResult screenshot) {
                    try {
                        JSObject image = encode(screenshot);
                        handler.post(() -> {
                            if (pending != call) return;
                            if (!isOwnPage.getAsBoolean()) {
                                reject(call, "Only the app's own page can receive a screen capture.", "CAPTURE_UNAVAILABLE");
                                return;
                            }
                            pending = null;
                            call.resolve(image);
                        });
                    } catch (RuntimeException e) {
                        handler.post(() -> reject(call, "Could not encode the captured screen.", "CAPTURE_FAILED"));
                    }
                }

                @Override
                public void onFailure(int errorCode) {
                    handler.post(() -> {
                        if (pending != call) return;
                        if (errorCode == ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) {
                            nextCaptureAt = SystemClock.uptimeMillis() + CAPTURE_INTERVAL_MS;
                            if (retry) scheduleCapture(call, isOwnPage, false);
                            else reject(call, "Android is rate limiting screen capture.", "CAPTURE_RATE_LIMITED");
                        } else {
                            reject(call, "Android screen capture failed (" + errorCode + ").", "CAPTURE_FAILED");
                        }
                    });
                }
            });
        } catch (RuntimeException e) {
            reject(call, "Could not request Android screen capture.", "CAPTURE_FAILED");
        }
    }

    private void reject(PluginCall call, String message, String code) {
        if (pending != call) return;
        pending = null;
        call.reject(message, code);
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private static JSObject encode(ScreenshotResult screenshot) {
        Bitmap source;
        try (HardwareBuffer buffer = screenshot.getHardwareBuffer()) {
            Bitmap hardware = Bitmap.wrapHardwareBuffer(buffer, screenshot.getColorSpace());
            if (hardware == null) throw new IllegalStateException("Screenshot buffer could not be read.");
            try {
                source = hardware.copy(Bitmap.Config.ARGB_8888, false);
            } finally {
                hardware.recycle();
            }
        }
        if (source == null) throw new IllegalStateException("Screenshot bitmap could not be copied.");
        try {
            ScreenshotGeometry geometry = new ScreenshotGeometry(source.getWidth(), source.getHeight());
            Bitmap image = Bitmap.createBitmap(ScreenshotGeometry.WIDTH, ScreenshotGeometry.HEIGHT, Bitmap.Config.ARGB_8888);
            try {
                Canvas canvas = new Canvas(image);
                canvas.drawColor(Color.BLACK);
                Rect content = new Rect(geometry.left, geometry.top, geometry.left + geometry.width, geometry.top + geometry.height);
                canvas.drawBitmap(source, null, content, new Paint(Paint.FILTER_BITMAP_FLAG));
                ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
                if (!image.compress(Bitmap.CompressFormat.JPEG, 85, jpeg)) {
                    throw new IllegalStateException("Screenshot JPEG could not be encoded.");
                }
                JSObject result = new JSObject();
                result.put("data", Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP));
                result.put("width", ScreenshotGeometry.WIDTH);
                result.put("height", ScreenshotGeometry.HEIGHT);
                result.put("nativeWidth", geometry.nativeWidth);
                result.put("nativeHeight", geometry.nativeHeight);
                return result;
            } finally {
                image.recycle();
            }
        } finally {
            source.recycle();
        }
    }
}
