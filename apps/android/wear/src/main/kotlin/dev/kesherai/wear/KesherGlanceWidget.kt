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
import androidx.glance.layout.Column
import androidx.glance.layout.fillMaxSize
import androidx.glance.text.Text

/**
 * Wear OS 7 Glance widget for approvals: mirrors [PendingTileService] content using cached state from [CardStore] and
 * [StatusStore]. Shares the group ID "kesher_tiles" so Wear OS treats it as part of the same family as the Tiles.
 * No network calls — all data comes from local SharedPreferences.
 */
class KesherApprovalsGlanceWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        CardStore.attach(context)
        StatusStore.attach(context)
        val cards = CardStore.cards.value
        val now = System.currentTimeMillis()
        val n = Pending.count(cards, now)
        val newest = Pending.newest(cards, now)
        val status = StatusStore.status.value?.takeIf { it.fresh(now) }
        provideContent {
            GlanceTheme {
                Column(
                    modifier = GlanceModifier.fillMaxSize().background(GlanceTheme.colors.background),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(text = n.toString(), style = GlanceTheme.typography.displayLarge)
                    Text(
                        text = if (n > 0) context.getString(R.string.tile_waiting) else context.getString(R.string.none),
                        style = GlanceTheme.typography.bodyMedium,
                    )
                    newest?.let {
                        Text(text = it.title, style = GlanceTheme.typography.bodySmall)
                    }
                    status?.let {
                        Text(
                            text = it.line(Status.isHebrew(java.util.Locale.getDefault().language)),
                            style = GlanceTheme.typography.bodySmall,
                        )
                    }
                }
            }
        }
    }
}

/** Receiver for the approvals Glance widget. */
class KesherApprovalsGlanceReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = KesherApprovalsGlanceWidget()
}

/**
 * Wear OS 7 Glance widget for quick launch: mirrors [QuickLaunchTileService] content using cached state. Shares the
 * group ID "kesher_tiles". No network calls.
 */
class KesherQuickGlanceWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        CardStore.attach(context)
        StatusStore.attach(context)
        val cards = CardStore.cards.value
        val now = System.currentTimeMillis()
        val n = Pending.count(cards, now)
        val status = StatusStore.status.value?.takeIf { it.fresh(now) }
        provideContent {
            GlanceTheme {
                Column(
                    modifier = GlanceModifier.fillMaxSize().background(GlanceTheme.colors.background),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(text = context.getString(R.string.quick_title), style = GlanceTheme.typography.titleMedium)
                    Text(
                        text = if (n > 0) "$n ${context.getString(R.string.tile_waiting)}" else context.getString(R.string.none),
                        style = GlanceTheme.typography.bodyMedium,
                    )
                    status?.let {
                        Text(
                            text = it.line(Status.isHebrew(java.util.Locale.getDefault().language)),
                            style = GlanceTheme.typography.bodySmall,
                        )
                    }
                }
            }
        }
    }
}

/** Receiver for the quick-launch Glance widget. */
class KesherQuickGlanceReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = KesherQuickGlanceWidget()
}