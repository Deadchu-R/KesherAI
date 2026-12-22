package dev.kesherai.llm

import android.accessibilityservice.AccessibilityService
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject

/**
 * KesherAI's accessibility service: Mode A's eyes and hands (shared/phone-control.ts). It reads the screen's elements
 * as a short list and does one action on them. It does nothing by itself: only ControlService calls it, for a goal
 * the owner gave. The owner turns it on in the phone's accessibility settings.
 */
class ControlA11y : AccessibilityService() {
    companion object {
        @Volatile private var self: ControlA11y? = null

        /** Whether the owner turned the service on (and Android connected it). */
        @JvmStatic
        fun isOn(): Boolean = self != null

        /** The service, or null when it is off. */
        fun get(): ControlA11y? = self
    }

    /** The elements of the last read, by the id the model sees. */
    private var shown: List<AccessibilityNodeInfo> = emptyList()

    override fun onServiceConnected() {
        self = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}

    override fun onInterrupt() {}

    override fun onDestroy() {
        if (self === this) self = null
        super.onDestroy()
    }

    /**
     * The screen now: the visible elements with text, or that can be tapped or typed into, at most [max]. Each is a
     * JSON object { id, text, kind, clickable, editable } (shared/phone-control.ts `ScreenNode`).
     */
    fun read(max: Int): List<JSONObject> {
        val out = ArrayList<AccessibilityNodeInfo>()
        fun walk(n: AccessibilityNodeInfo?) {
            if (n == null || out.size >= max) return
            if (!n.isVisibleToUser) return
            val text = (n.text ?: n.contentDescription ?: "").toString().trim()
            if (text.isNotEmpty() || n.isClickable || n.isEditable) out.add(n)
            for (i in 0 until n.childCount) walk(n.getChild(i))
        }
        walk(rootInActiveWindow)
        shown = out
        return out.mapIndexed { i, n ->
            JSONObject()
                .put("id", i)
                .put("text", (n.text ?: n.contentDescription ?: n.viewIdResourceName ?: "").toString())
                .put("kind", (n.className ?: "view").toString().substringAfterLast('.').lowercase())
                .put("clickable", n.isClickable)
                .put("editable", n.isEditable)
        }
    }

    /** Taps an element (or its nearest tappable parent). */
    fun tap(id: Int): Boolean {
        var n: AccessibilityNodeInfo? = shown.getOrNull(id) ?: return false
        while (n != null && !n.isClickable) n = n.parent
        return n?.performAction(AccessibilityNodeInfo.ACTION_CLICK) ?: false
    }

    /** Types [text] into an editable element. */
    fun type(id: Int, text: String): Boolean {
        val n = shown.getOrNull(id) ?: return false
        if (!n.isEditable) return false
        val args = Bundle()
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        return n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    /** Scrolls the first scrollable element on the screen. */
    fun scroll(down: Boolean): Boolean {
        fun find(n: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (n == null) return null
            if (n.isScrollable) return n
            for (i in 0 until n.childCount) find(n.getChild(i))?.let { return it }
            return null
        }
        val s = find(rootInActiveWindow) ?: return false
        return s.performAction(if (down) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)
    }

    fun back(): Boolean = performGlobalAction(GLOBAL_ACTION_BACK)

    fun home(): Boolean = performGlobalAction(GLOBAL_ACTION_HOME)
}
