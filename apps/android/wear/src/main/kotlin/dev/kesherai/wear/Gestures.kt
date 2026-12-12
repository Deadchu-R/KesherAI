package dev.kesherai.wear

/**
 * One-handed gestures on the watch. Wear OS sends them to the app in front as key events:
 * - Primary: a Double-Pinch (Galaxy Watch / Pixel Watch gesture, sent as a select key) or "push the arm in".
 * - Dismiss: a Wrist-Turn (flick the wrist out or in) or "lift the arm".
 */
enum class Gesture { PRIMARY, DISMISS;

    companion object {
        // android.view.KeyEvent codes, as numbers so the logic runs in JVM tests.
        const val KEYCODE_DPAD_CENTER = 23
        const val KEYCODE_ENTER = 66
        const val KEYCODE_NAVIGATE_PREVIOUS = 260
        const val KEYCODE_NAVIGATE_NEXT = 261
        const val KEYCODE_NAVIGATE_IN = 262
        const val KEYCODE_NAVIGATE_OUT = 263

        /**
         * The gesture a key event stands for, or null for any other key (the stem buttons keep their system use).
         *
         * @param keyCode - The key event's code.
         */
        fun fromKeyCode(keyCode: Int): Gesture? = when (keyCode) {
            KEYCODE_DPAD_CENTER, KEYCODE_ENTER, KEYCODE_NAVIGATE_IN -> PRIMARY
            KEYCODE_NAVIGATE_NEXT, KEYCODE_NAVIGATE_PREVIOUS, KEYCODE_NAVIGATE_OUT -> DISMISS
            else -> null
        }
    }
}

/** Why a risky answer (Approve, Stop task) is refused right now, or null when it may be sent. */
enum class Gate { OFF_WRIST, LOCKED, NO_LOCK;

    companion object {
        /**
         * The security gate for a risky answer: the watch must be on the wrist (the off-body sensor, when the watch
         * has one), unlocked, and have a screen lock (KeyguardManager.isDeviceSecure), so taking it off locks it.
         *
         * @param offBody - The off-body sensor says the watch is off the wrist (false when there is no such sensor).
         * @param locked - KeyguardManager.isDeviceLocked.
         * @param secure - KeyguardManager.isDeviceSecure.
         */
        fun check(offBody: Boolean, locked: Boolean, secure: Boolean): Gate? = when {
            !secure -> NO_LOCK
            offBody -> OFF_WRIST
            locked -> LOCKED
            else -> null
        }
    }
}

/** What the screen does after a gesture or a tap. */
sealed class Step {
    /** Nothing to do. */
    object None : Step()
    /** Open the confirmation for a risky button of a card. */
    data class Ask(val card: Card, val button: Button) : Step()
    /** Close the open confirmation without sending. */
    object Cancel : Step()
    /** Send this answer to the phone. */
    data class Send(val card: Card, val button: Button) : Step()
}

/**
 * The confirmation rule for risky answers: anything that says yes (Approve, Run, Stop task) is never sent by one
 * touch or one gesture. It first opens a confirmation (from a swipe-to-reveal, a tap or a Double-Pinch), which is
 * then confirmed by holding, or by a second Double-Pinch; a Wrist-Turn cancels it. A Deny is the safe answer and
 * needs no confirmation. The security gate is read again when the answer is sent.
 */
object Confirm {
    /**
     * The step after a tap on a button.
     *
     * @param card - The card of the button.
     * @param button - The button tapped.
     * @param now - The time now (ms).
     * @param gate - The security gate now (null: open).
     */
    fun tap(card: Card, button: Button, now: Long, gate: Gate?): Step = when {
        !card.usable(button, now, gate != null) -> Step.None
        button.isApprove -> Step.Ask(card, button)
        else -> Step.Send(card, button)
    }

    /**
     * The step after a confirmation was held through (or a second Double-Pinch); refused again if the card expired
     * or the gate closed meanwhile (the watch came off the wrist).
     *
     * @param ask - The open confirmation.
     * @param now - The time now (ms).
     * @param gate - The security gate now.
     */
    fun confirm(ask: Step.Ask, now: Long, gate: Gate?): Step =
        if (ask.card.usable(ask.button, now, gate != null)) Step.Send(ask.card, ask.button) else Step.Cancel

    /**
     * The step after a one-handed gesture. With a confirmation open: Double-Pinch confirms it, Wrist-Turn cancels it.
     * Otherwise on the first open card: Double-Pinch asks for its primary (yes) answer, Wrist-Turn denies it.
     *
     * @param gesture - The gesture.
     * @param open - The confirmation on screen, if any.
     * @param cards - The cards on screen, first on top.
     * @param now - The time now (ms).
     * @param gate - The security gate now.
     */
    fun gesture(gesture: Gesture, open: Step.Ask?, cards: List<Card>, now: Long, gate: Gate?): Step {
        if (open != null) return if (gesture == Gesture.PRIMARY) confirm(open, now, gate) else Step.Cancel
        val card = cards.firstOrNull { !it.expired(now) } ?: return Step.None
        return when (gesture) {
            Gesture.PRIMARY -> card.buttons.firstOrNull { it.isApprove }?.let { tap(card, it, now, gate) } ?: Step.None
            Gesture.DISMISS -> card.deny()?.let { tap(card, it, now, gate) } ?: Step.None
        }
    }
}
