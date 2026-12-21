package dev.kesherai.wear

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ThreadStoreTest {
    @Test fun takesAProjectionAndCapsIt() {
        val items = (1..25).joinToString(",") { """{"id":"c$it","title":"T$it","at":"x","busy":false}""" }
        assertTrue(ThreadStore.apply("""{"v":1,"rev":"r1","threads":[$items]}"""))
        assertEquals(ThreadStore.MAX, ThreadStore.threads.size)
        assertEquals("r1", ThreadStore.rev)
    }

    @Test fun ignoresBadInput() {
        assertFalse(ThreadStore.apply("not json"))
        assertFalse(ThreadStore.apply("""{"v":2,"threads":[]}"""))
    }
}
