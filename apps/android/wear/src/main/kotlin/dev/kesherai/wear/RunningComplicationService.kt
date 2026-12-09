package dev.kesherai.wear

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.wear.watchface.complications.data.ComplicationData
import androidx.wear.watchface.complications.data.ComplicationType
import androidx.wear.watchface.complications.data.PlainComplicationText
import androidx.wear.watchface.complications.data.ShortTextComplicationData
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceService
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceUpdateRequester
import androidx.wear.watchface.complications.datasource.ComplicationRequest

/**
 * The second watch-face complication: only the tasks running now, as short text ("0", "3", "9+"), titled "Tasks". The
 * words come from the computer ([Status.tasksShort]); once the status is past its time limit it shows "-" (never an old
 * count). A tap opens the app. Redrawn by [StatusStore] on every new status, so nothing polls (the manifest's period
 * only catches a status that went stale in between).
 */
class RunningComplicationService : ComplicationDataSourceService() {
    override fun onComplicationRequest(request: ComplicationRequest, listener: ComplicationRequestListener) {
        StatusStore.attach(this)
        val now = System.currentTimeMillis()
        val text = StatusStore.status.value?.tasksText(now) ?: "-"
        val data = if (request.complicationType == ComplicationType.SHORT_TEXT) data(text, open()) else null
        try { listener.onComplicationData(data) } catch (_: Exception) { /* the watch face went away */ }
    }

    override fun getPreviewData(type: ComplicationType): ComplicationData? =
        if (type == ComplicationType.SHORT_TEXT) data("2", null) else null

    /** The short-text data: the count, the "Tasks" title, a spoken description, and the tap that opens the app. */
    private fun data(count: String, tap: PendingIntent?): ShortTextComplicationData {
        val b = ShortTextComplicationData.Builder(
            PlainComplicationText.Builder(count).build(),
            PlainComplicationText.Builder(getString(R.string.running_desc, count)).build(),
        ).setTitle(PlainComplicationText.Builder(getString(R.string.running_title)).build())
        tap?.let { b.setTapAction(it) }
        return b.build()
    }

    private fun open(): PendingIntent =
        PendingIntent.getActivity(this, 1, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    companion object {
        /** Asks the watch face to redraw this complication (a new status arrived); a no-op when none is placed. */
        fun refresh(c: Context) {
            try {
                ComplicationDataSourceUpdateRequester.create(c.applicationContext, ComponentName(c.applicationContext, RunningComplicationService::class.java)).requestUpdateAll()
            } catch (_: Exception) {
                // No watch face uses it: nothing to redraw.
            }
        }
    }
}
