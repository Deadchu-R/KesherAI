package dev.kesherai.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TvLogicTest {
    @Test fun dpadMovesWithinGrid() {
        assertEquals(1, DpadNav.move(0, 3, 10, DpadNav.KEYCODE_DPAD_RIGHT))
        assertEquals(0, DpadNav.move(0, 3, 10, DpadNav.KEYCODE_DPAD_LEFT))
        assertEquals(3, DpadNav.move(0, 3, 10, DpadNav.KEYCODE_DPAD_DOWN))
        assertEquals(0, DpadNav.move(3, 3, 10, DpadNav.KEYCODE_DPAD_UP))
        assertEquals(9, DpadNav.move(6, 3, 10, DpadNav.KEYCODE_DPAD_DOWN))
        assertNull(DpadNav.move(0, 3, 10, DpadNav.KEYCODE_ENTER))
    }

    @Test fun playerActions() {
        assertEquals("toggle", DpadNav.playerAction(DpadNav.KEYCODE_DPAD_CENTER))
        assertEquals("next", DpadNav.playerAction(DpadNav.KEYCODE_MEDIA_NEXT))
        assertEquals("previous", DpadNav.fromPhoneCommand("prev"))
        assertNull(DpadNav.fromPhoneCommand("bogus"))
    }

    @Test fun canvasCardsCleanAndAction() {
        val cards = CanvasCards.clean(listOf(
            CanvasCard("1", "Title", "Body", "open"),
            CanvasCard("", "No id", "Body"),
            CanvasCard("2", "", "Body"),
        ))
        assertEquals(1, cards.size)
        assertEquals("open", CanvasCards.actionFor(cards.first()))
        assertNull(CanvasCards.at(cards, 5))
    }

    @Test fun playerConfigCodecsAndAmbient() {
        assertTrue(PlayerConfig.supportsCodec("video/av01.0.08M.08"))
        assertTrue(PlayerConfig.supportsCodec("video/mp4v.20.3"))
        assertFalse(PlayerConfig.supportsCodec("video/x-mpeg1"))
        assertEquals("video/av01.0.08M.08", PlayerConfig.bestCodec(listOf("video/avc1.640028", "video/av01.0.08M.08")))
        assertEquals(0.35f, PlayerConfig.ambientDim(121), 0.001f)
        assertEquals(1.0f, PlayerConfig.ambientDim(10), 0.001f)
        assertTrue(PlayerConfig.ambientOn(120))
        assertEquals(0.25f, PlayerConfig.duckLevel(true), 0.001f)
        assertEquals(1.0f, PlayerConfig.duckLevel(false), 0.001f)
    }

    @Test fun webViewPaneDensityAndUrls() {
        assertEquals(3.0f, WebViewPane.normalizedDensity(4.5f), 0.001f)
        assertEquals(1.0f, WebViewPane.normalizedDensity(0.5f), 0.001f)
        assertEquals(100, WebViewPane.initialScale())
        assertTrue(WebViewPane.allowedUrl("https://example.com"))
        assertTrue(WebViewPane.allowedUrl("kesherai://open"))
        assertFalse(WebViewPane.allowedUrl("file:///etc/passwd"))
    }
}
