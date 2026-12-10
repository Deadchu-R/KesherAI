package dev.kesherai.wear

import android.content.Context
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.fillMaxSize
import androidx.glance.text.Text

/**
 * A Glance widget that renders alongside [PendingTileService] so the watch has both a Tile and a
 * Glance surface on Wear OS 4-7. Shows the pending approvals count (capped to [Pending.MAX_SHORT_CHARS])
 * or "-" when no status is available; refreshed by [CardStore] and [StatusStore] through
 * [GlanceAppWidgetManager].
 */
class GlanceWearWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        CardStore.attach(context)
        StatusStore.attach(context)
        val now = System.currentTimeMillis()
        val text = Pending.shortText(CardStore.cards.value, now).ifEmpty {
            StatusStore.status.value?.tasksText(now) ?: "-"
        }
        provideContent {
            GlanceTheme {
                Box(
                    modifier = GlanceModifier.fillMaxSize().background(GlanceTheme.colors.background),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(text = text.take(Pending.MAX_SHORT_CHARS))
                }
            }
        }
    }
}

/** Receiver required by Glance; the system binds it as the widget provider declared in the manifest. */
class GlanceWearWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = GlanceWearWidget()
}