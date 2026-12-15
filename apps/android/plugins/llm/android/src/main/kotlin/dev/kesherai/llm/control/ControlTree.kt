package dev.kesherai.llm.control

import android.graphics.Rect
import android.os.Build
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

/** One bounded snapshot. Node references are valid only until the snapshot is replaced. */
internal class ControlTree(
    val id: Long,
    root: AccessibilityNodeInfo?,
    val screen: Rect
) {
    val windowId = root?.windowId
    private val nodes = JSONArray()
    private val targets = mutableMapOf<Int, Target>()
    private var visited = 0
    private var truncated = false

    init {
        if (root != null) visit(root, null, 0)
    }

    fun toJson(): String = JSONObject()
        .put("treeId", id)
        .put("packageName", packageName ?: JSONObject.NULL)
        .put("screen", boundsJson(screen))
        .put("nodes", nodes)
        .put("truncated", truncated)
        .toString()

    private val packageName = root?.packageName?.toString()

    fun perform(nodeId: Int, actionName: String, text: String?): Boolean {
        val target = targets[nodeId] ?: return false
        val action = actions[actionName] ?: return false
        if (!target.actions.contains(action)) return false
        val node = target.node
        if (!node.refresh() || !node.isVisibleToUser || !node.isEnabled || hasProtectedAncestor(node) ||
            node.windowId != windowId || nodeBounds(node) != target.bounds ||
            node.actionList.none { it.id == action }) return false

        if (action != AccessibilityNodeInfo.ACTION_SET_TEXT) return node.performAction(action)
        if (!node.isEditable || text == null || text.length > MAX_INPUT_LENGTH) return false
        val arguments = android.os.Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        return node.performAction(action, arguments)
    }

    fun close() {
        targets.values.forEach { it.node.recycle() }
        targets.clear()
    }

    private fun visit(node: AccessibilityNodeInfo, parentId: Int?, depth: Int) {
        val bounds = nodeBounds(node)
        if (!node.isVisibleToUser) return

        val sensitive = isSensitive(node)
        val password = node.isPassword
        val protected = sensitive || password
        val onScreen = Rect.intersects(screen, bounds)
        val allowed = if (onScreen && node.isEnabled && !protected) {
            val supported = node.actionList.map { it.id }
            actions.filterValues { it in supported }.filterKeys { it != "setText" || node.isEditable }
        } else {
            emptyMap()
        }
        val text = if (onScreen && !protected) clipped(node.text) else null
        val description = if (onScreen && !protected) clipped(node.contentDescription) else null
        val keep = onScreen && (depth == 0 || protected || allowed.isNotEmpty() ||
            text != null || description != null || node.isCheckable || node.isEditable || node.isScrollable)
        val id = if (keep) nodes.length() else parentId
        if (keep && id != null) {
            nodes.put(JSONObject()
                .put("id", id)
                .put("parentId", parentId ?: JSONObject.NULL)
                .put("className", clipped(node.className) ?: JSONObject.NULL)
                .put("bounds", boundsJson(bounds))
                .put("text", text ?: JSONObject.NULL)
                .put("description", description ?: JSONObject.NULL)
                .put("accessibilityDataSensitive", sensitive)
                .put("password", password)
                .put("enabled", node.isEnabled)
                .put("checked", !protected && node.isChecked)
                .put("focused", !protected && node.isFocused)
                .put("selected", !protected && node.isSelected)
                .put("actions", JSONArray(allowed.keys.toList())))
            if (allowed.isNotEmpty()) {
                targets[id] = Target(AccessibilityNodeInfo.obtain(node), bounds, allowed.values.toSet())
            }
        }
        if (protected) return

        for (index in 0 until node.childCount) {
            if (depth >= MAX_DEPTH || visited >= MAX_CHILD_SLOTS) {
                truncated = true
                break
            }
            visited++
            val child = node.getChild(index) ?: continue
            try {
                visit(child, id, depth + 1)
            } finally {
                child.recycle()
            }
        }
    }

    private data class Target(val node: AccessibilityNodeInfo, val bounds: Rect, val actions: Set<Int>)

    private companion object {
        const val MAX_DEPTH = 24
        const val MAX_CHILD_SLOTS = 256
        const val MAX_INPUT_LENGTH = 4000

        val actions = mapOf(
            "click" to AccessibilityNodeInfo.ACTION_CLICK,
            "longClick" to AccessibilityNodeInfo.ACTION_LONG_CLICK,
            "focus" to AccessibilityNodeInfo.ACTION_FOCUS,
            "scrollForward" to AccessibilityNodeInfo.ACTION_SCROLL_FORWARD,
            "scrollBackward" to AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD,
            "setText" to AccessibilityNodeInfo.ACTION_SET_TEXT
        )

        fun isSensitive(node: AccessibilityNodeInfo): Boolean =
            Build.VERSION.SDK_INT >= 34 && node.isAccessibilityDataSensitive

        fun isProtected(node: AccessibilityNodeInfo): Boolean = node.isPassword || isSensitive(node)

        fun hasProtectedAncestor(node: AccessibilityNodeInfo): Boolean {
            if (isProtected(node)) return true
            var parent = node.parent
            var depth = 0
            while (parent != null) {
                val current = parent
                try {
                    if (++depth > MAX_DEPTH || isProtected(current)) return true
                    parent = current.parent
                } finally {
                    current.recycle()
                }
            }
            return false
        }

        fun clipped(value: CharSequence?): String? = value?.take(256)?.toString()?.takeIf { it.isNotBlank() }

        fun nodeBounds(node: AccessibilityNodeInfo): Rect = Rect().also { node.getBoundsInScreen(it) }

        fun boundsJson(bounds: Rect): JSONObject = JSONObject()
            .put("left", bounds.left)
            .put("top", bounds.top)
            .put("right", bounds.right)
            .put("bottom", bounds.bottom)
    }
}
