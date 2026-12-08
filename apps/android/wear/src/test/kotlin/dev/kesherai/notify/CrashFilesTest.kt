package dev.kesherai.notify

import dev.kesherai.notify.core.CrashFiles
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

/** The phone app's crash files (kept three, newest first) and the loop guard for restarting after a plugin error. */
class CrashFilesTest {
    @Test
    fun keepsOnlyTheNewestThree() {
        val dir = Files.createTempDirectory("kesher-crash").toFile()
        try {
            for (at in listOf(5L, 1L, 4L, 2L, 3L)) CrashFiles.write(dir, at, "error $at")
            val left = CrashFiles.list(dir)
            assertEquals(listOf(5L, 4L, 3L), left.map { CrashFiles.time(it) })
            assertEquals("error 5", CrashFiles.read(left[0]))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun cutsALongCrashAndIgnoresOtherFiles() {
        val dir = Files.createTempDirectory("kesher-crash").toFile()
        try {
            dir.resolve("notes.txt").writeText("not a crash")
            CrashFiles.write(dir, 7L, "x".repeat(CrashFiles.MAX_CHARS + 500))
            val left = CrashFiles.list(dir)
            assertEquals(1, left.size)
            assertEquals(CrashFiles.MAX_CHARS, CrashFiles.read(left[0]).length)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun anEmptyOrMissingFolderHasNoCrashes() {
        val dir = Files.createTempDirectory("kesher-crash").toFile()
        dir.delete()
        assertTrue(CrashFiles.list(dir).isEmpty())
    }

    @Test
    fun restartsTwiceInFiveMinutesThenLetsTheAppClose() {
        val t0 = 1_000_000L
        assertEquals(1, CrashFiles.allowRecovery(0, 0, t0))
        assertEquals(2, CrashFiles.allowRecovery(t0, 1, t0 + 60_000))
        assertEquals(-1, CrashFiles.allowRecovery(t0, 2, t0 + 120_000))
        // a new window after five minutes
        assertEquals(1, CrashFiles.allowRecovery(t0, 2, t0 + CrashFiles.WINDOW_MS + 1))
    }
}
