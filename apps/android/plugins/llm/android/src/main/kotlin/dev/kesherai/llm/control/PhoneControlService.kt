package dev.kesherai.llm.control

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Point
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Display
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.Button
import dev.kesherai.llm.R
import kotlin.math.max
import kotlin.math.min

/** Main-thread session for an explicitly authorized phone-control client in this process. */
class PhoneControlService : AccessibilityService() {
    fun interface Observer {
        /** A JSON tree, or null when the session ends. */
        fun onTree(json: String?)
    }

    fun interface GestureResult {
        fun onResult(completed: Boolean)
    }

    private val handler = Handler(Looper.getMainLooper())
    private val windowManager by lazy { checkNotNull(getSystemService(WindowManager::class.java)) }
    private val keyguard by lazy { checkNotNull(getSystemService(KeyguardManager::class.java)) }
    private var observer: Observer? = null
    private var stopButton: Button? = null
    private var tree: ControlTree? = null
    private var firstChangeAt: Long? = null
    private var pendingGesture: GestureResult? = null
    private val publish = Runnable { publishTree() }

    override fun onServiceConnected() {
        connected = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        invalidateTree()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        invalidateTree()
    }

    override fun onInterrupt() {
        endControl()
    }

    override fun onUnbind(intent: Intent?): Boolean {
        disconnect()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        disconnect()
        super.onDestroy()
    }

    fun startControl(client: Observer): Boolean {
        if (observer != null || connected !== this) return false
        val button = Button(this).apply {
            setText(R.string.phone_control_stop)
            setOnClickListener { endControl() }
        }
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.END
        }
        try {
            windowManager.addView(button, params)
        } catch (_: WindowManager.BadTokenException) {
            return false
        } catch (_: SecurityException) {
            return false
        }

        stopButton = button
        observer = client
        invalidateTree()
        return true
    }

    fun stopControl(client: Observer) {
        if (observer === client) endControl()
    }

    fun performNodeAction(client: Observer, treeId: Long, nodeId: Int, action: String, text: String?): Boolean {
        val snapshot = currentTree(client, treeId) ?: return false
        val performed = snapshot.perform(nodeId, action, text)
        if (performed) invalidateTree()
        return performed
    }

    fun performGesture(
        client: Observer, treeId: Long, x: Double, y: Double, endX: Double, endY: Double,
        result: GestureResult
    ) {
        val snapshot = currentTree(client, treeId)
        val hud = hudBounds()
        if (snapshot == null || hud == null ||
            !within(snapshot.screen, x, y) || !within(snapshot.screen, endX, endY) ||
            (min(x, endX) < hud.right && max(x, endX) >= hud.left &&
                min(y, endY) < hud.bottom && max(y, endY) >= hud.top)) {
            result.onResult(false)
            return
        }
        val tap = x == endX && y == endY
        val path = Path().apply {
            moveTo(x.toFloat(), y.toFloat())
            if (!tap) lineTo(endX.toFloat(), endY.toFloat())
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, if (tap) 60 else 300))
            .build()
        val callback = object : GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription) = finishGesture(result, true)
            override fun onCancelled(gestureDescription: GestureDescription) = finishGesture(result, false)
        }
        pendingGesture = result
        if (dispatchGesture(gesture, callback, handler)) invalidateTree() else finishGesture(result, false)
    }

    private fun currentTree(client: Observer, treeId: Long): ControlTree? {
        if (observer !== client || pendingGesture != null || hudBounds() == null) return null
        val snapshot = tree ?: return null
        if (snapshot.id != treeId || snapshot.windowId == null || snapshot.screen != screenBounds()) return null
        val root = applicationRoot() ?: return null
        return try {
            snapshot.takeIf { root.windowId == it.windowId }
        } finally {
            root.recycle()
        }
    }

    private fun finishGesture(result: GestureResult, completed: Boolean) {
        if (pendingGesture !== result) return
        pendingGesture = null
        invalidateTree()
        result.onResult(completed)
    }

    private fun invalidateTree() {
        if (observer == null) return
        discardTree()
        val now = SystemClock.uptimeMillis()
        val firstChange = firstChangeAt ?: now.also { firstChangeAt = it }
        handler.removeCallbacks(publish)
        handler.postAtTime(publish, min(now + DEBOUNCE_MS, firstChange + MAX_DELAY_MS))
    }

    private fun publishTree() {
        firstChangeAt = null
        val client = observer ?: return
        val root = if (hudBounds() != null) applicationRoot() else null
        val snapshot = try {
            ControlTree(++nextTreeId, root, screenBounds())
        } finally {
            root?.recycle()
        }
        discardTree()
        tree = snapshot
        client.onTree(snapshot.toJson())
    }

    private fun applicationRoot(): AccessibilityNodeInfo? {
        if (keyguard.isKeyguardLocked) return null
        val root = rootInActiveWindow ?: return null
        val window = root.window
        val allowed = try {
            window != null && window.type == AccessibilityWindowInfo.TYPE_APPLICATION &&
                (Build.VERSION.SDK_INT < 30 || window.displayId == Display.DEFAULT_DISPLAY)
        } finally {
            window?.recycle()
        }
        if (allowed) return root
        root.recycle()
        return null
    }

    private fun discardTree() {
        tree?.close()
        tree = null
    }

    private fun endControl() {
        val client = observer ?: return
        observer = null
        handler.removeCallbacks(publish)
        firstChangeAt = null
        discardTree()
        val button = stopButton
        stopButton = null
        if (button?.isAttachedToWindow == true) windowManager.removeViewImmediate(button)
        val gesture = pendingGesture
        pendingGesture = null
        gesture?.onResult(false)
        client.onTree(null)
    }

    private fun disconnect() {
        if (connected === this) connected = null
        endControl()
    }

    private fun hudBounds(): Rect? {
        val button = stopButton ?: return null
        if (!button.isShown || button.width == 0 || button.height == 0) return null
        val location = IntArray(2)
        button.getLocationOnScreen(location)
        return Rect(location[0], location[1], location[0] + button.width, location[1] + button.height)
    }

    private fun screenBounds(): Rect {
        val size = Point()
        windowManager.defaultDisplay.getRealSize(size)
        return Rect(0, 0, size.x, size.y)
    }

    private fun within(bounds: Rect, x: Double, y: Double): Boolean =
        x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom

    companion object {
        private const val DEBOUNCE_MS = 120L
        private const val MAX_DELAY_MS = 500L
        private var nextTreeId = 0L

        @get:JvmStatic
        var connected: PhoneControlService? = null
            private set
    }
}
