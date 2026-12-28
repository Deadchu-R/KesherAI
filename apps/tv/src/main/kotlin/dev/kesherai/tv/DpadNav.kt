package dev.kesherai.tv

/** D-pad focus for TV rows: a grid of cards, one row at a time. Pure logic, JVM-tested. */
object DpadNav {
    const val KEYCODE_DPAD_UP = 19
    const val KEYCODE_DPAD_DOWN = 20
    const val KEYCODE_DPAD_LEFT = 21
    const val KEYCODE_DPAD_RIGHT = 24
    const val KEYCODE_DPAD_CENTER = 23
    const val KEYCODE_ENTER = 66
    const val KEYCODE_BACK = 4
    const val KEYCODE_MEDIA_PLAY_PAUSE = 85
    const val KEYCODE_MEDIA_PLAY = 126
    const val KEYCODE_MEDIA_PAUSE = 127
    const val KEYCODE_MEDIA_STOP = 86
    const val KEYCODE_MEDIA_NEXT = 87
    const val KEYCODE_MEDIA_PREVIOUS = 88
    const val KEYCODE_VOLUME_UP = 24
    const val KEYCODE_VOLUME_DOWN = 25

    /** Focus after a D-pad key, or null when the key is not a navigation key. */
    fun move(focus: Int, columns: Int, count: Int, keyCode: Int): Int? {
        if (count <= 0 || columns <= 0) return null
        val f = focus.coerceIn(0, count - 1)
        return when (keyCode) {
            KEYCODE_DPAD_LEFT -> if (f % columns == 0) f else f - 1
            KEYCODE_DPAD_RIGHT -> if (f % columns == columns - 1 || f + 1 >= count) f else f + 1
            KEYCODE_DPAD_UP -> if (f - columns < 0) f else f - columns
            KEYCODE_DPAD_DOWN -> if (f + columns >= count) f else f + columns
            else -> null
        }
    }

    /** What a key means on the player screen: play/pause, next, previous, stop, or null. */
    fun playerAction(keyCode: Int): String? = when (keyCode) {
        KEYCODE_DPAD_CENTER, KEYCODE_ENTER, KEYCODE_MEDIA_PLAY_PAUSE -> "toggle"
        KEYCODE_MEDIA_PLAY -> "play"
        KEYCODE_MEDIA_PAUSE -> "pause"
        KEYCODE_MEDIA_STOP -> "stop"
        KEYCODE_MEDIA_NEXT -> "next"
        KEYCODE_MEDIA_PREVIOUS -> "previous"
        else -> null
    }

    /** Phone-remote commands (from the phone app) mapped to the same player actions. */
    fun fromPhoneCommand(command: String): String? = when (command.lowercase()) {
        "play", "pause", "toggle", "stop", "next", "previous", "prev" -> if (command.equals("prev", true)) "previous" else command.lowercase()
        else -> null
    }
}
