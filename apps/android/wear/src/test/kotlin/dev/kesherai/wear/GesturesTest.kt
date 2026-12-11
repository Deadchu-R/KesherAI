package dev.kesherai.wear

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The security gate, the confirmation of risky answers and the one-handed gestures (Gestures.kt). */
class GesturesTest {
    private val deny = Button("deny", "Deny", "api/quick-approve/x?d=deny", false)
    private val approve = Button("approve", "Approve", "api/quick-approve/x?d=allow", true)
    private val card = Card("c1", "Run a command?", null, false, 10_000L, listOf(deny, approve))

    @Test fun keyCodesMapToGestures() {
        assertEquals(Gesture.PRIMARY, Gesture.fromKeyCode(Gesture.KEYCODE_ENTER))
        assertEquals(Gesture.PRIMARY, Gesture.fromKeyCode(Gesture.KEYCODE_DPAD_CENTER))
        assertEquals(Gesture.PRIMARY, Gesture.fromKeyCode(Gesture.KEYCODE_NAVIGATE_IN))
        assertEquals(Gesture.DISMISS, Gesture.fromKeyCode(Gesture.KEYCODE_NAVIGATE_NEXT))
        assertEquals(Gesture.DISMISS, Gesture.fromKeyCode(Gesture.KEYCODE_NAVIGATE_PREVIOUS))
        assertEquals(Gesture.DISMISS, Gesture.fromKeyCode(Gesture.KEYCODE_NAVIGATE_OUT))
        // The stem button (KEYCODE_STEM_1 = 265) keeps its system use.
        assertNull(Gesture.fromKeyCode(265))
    }

    @Test fun gateNeedsWristUnlockAndScreenLock() {
        assertNull(Gate.check(offBody = false, locked = false, secure = true))
        assertEquals(Gate.OFF_WRIST, Gate.check(offBody = true, locked = false, secure = true))
        assertEquals(Gate.LOCKED, Gate.check(offBody = false, locked = true, secure = true))
        assertEquals(Gate.NO_LOCK, Gate.check(offBody = false, locked = false, secure = false))
    }

    @Test fun riskyTapAsksFirst_denySendsAtOnce() {
        assertEquals(Step.Ask(card, approve), Confirm.tap(card, approve, 0, null))
        assertEquals(Step.Send(card, deny), Confirm.tap(card, deny, 0, null))
        // Off the wrist: no confirmation even opens; Deny still works.
        assertEquals(Step.None, Confirm.tap(card, approve, 0, Gate.OFF_WRIST))
        assertEquals(Step.Send(card, deny), Confirm.tap(card, deny, 0, Gate.OFF_WRIST))
    }

    @Test fun confirmRechecksGateAndExpiry() {
        val ask = Step.Ask(card, approve)
        assertEquals(Step.Send(card, approve), Confirm.confirm(ask, 0, null))
        assertEquals(Step.Cancel, Confirm.confirm(ask, 0, Gate.LOCKED))
        assertEquals(Step.Cancel, Confirm.confirm(ask, 20_000L, null))
    }

    @Test fun doublePinchAsksThenConfirms_wristTurnCancelsOrDenies() {
        val cards = listOf(card)
        val asked = Confirm.gesture(Gesture.PRIMARY, null, cards, 0, null)
        assertEquals(Step.Ask(card, approve), asked)
        assertEquals(Step.Send(card, approve), Confirm.gesture(Gesture.PRIMARY, asked as Step.Ask, cards, 0, null))
        assertEquals(Step.Cancel, Confirm.gesture(Gesture.DISMISS, asked, cards, 0, null))
        assertEquals(Step.Send(card, deny), Confirm.gesture(Gesture.DISMISS, null, cards, 0, null))
        // The watch came off the wrist between the two pinches: nothing is sent.
        assertEquals(Step.Cancel, Confirm.gesture(Gesture.PRIMARY, asked, cards, 0, Gate.OFF_WRIST))
    }

    @Test fun gesturesSkipExpiredAndPhoneOnlyCards() {
        val expired = card.copy(id = "old", expiresAt = 1L)
        val phoneOnly = Card("c2", "Delete?", null, true, null, listOf(deny), phoneOnly = true)
        assertEquals(Step.Ask(card, approve), Confirm.gesture(Gesture.PRIMARY, null, listOf(expired, card), 5, null))
        // A high-risk card has no Approve on the watch: a Double-Pinch does nothing there.
        assertEquals(Step.None, Confirm.gesture(Gesture.PRIMARY, null, listOf(phoneOnly), 0, null))
        assertTrue(Confirm.gesture(Gesture.PRIMARY, null, emptyList(), 0, null) is Step.None)
    }
}
