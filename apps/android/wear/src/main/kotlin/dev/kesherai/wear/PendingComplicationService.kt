package dev.kesherai.wear

import android.app.PendingIntent
import android.content.Intent
import androidx.wear.watchface.complications.data.ComplicationData
import androidx.wear.watchface.complications.data.ComplicationType
import androidx.wear.watchface.complications.data.PlainComplicationText
import androidx.wear.watchface.complications.data.ShortTextComplicationData
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceService
import androidx.wear.watchface.complications.datasource.ComplicationRequest

/**
 * The watch-face complication: the pending approvals count as short text ("0", "2", "1!" when one needs the phone),
 * titled "Kesher". A tap opens the app. Pushed by CardStore on every change; the manifest's 5-minute period only
 * catches a card that expired in between.
 */
class PendingComplicationService : ComplicationDataSourceService() {
    override fun onComplicationRequest(request: ComplicationRequest, listener: ComplicationRequestListener) {
        CardStore.attach(this)
        val data = if (request.complicationType == ComplicationType.SHORT_TEXT) data(Pending.shortText(CardStore.cards.value, System.currentTimeMillis()), open()) else null
        try { listener.onComplicationData(data) } catch (_: Exception) { /* the watch face went away */ }
    }

    override fun getPreviewData(type: ComplicationType): ComplicationData? =
        if (type == ComplicationType.SHORT_TEXT) data("1", null) else null

    /** The short-text data: the count, the "Kesher" title, a spoken description, and the tap that opens the app. */
    private fun data(count: String, tap: PendingIntent?): ShortTextComplicationData {
        val b = ShortTextComplicationData.Builder(
            PlainComplicationText.Builder(count).build(),
            PlainComplicationText.Builder(getString(R.string.complication_desc, count)).build(),
        ).setTitle(PlainComplicationText.Builder(getString(R.string.complication_title)).build())
        tap?.let { b.setTapAction(it) }
        return b.build()
    }

    private fun open(): PendingIntent =
        PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
}
