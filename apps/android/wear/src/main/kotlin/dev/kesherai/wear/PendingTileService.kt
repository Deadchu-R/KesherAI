package dev.kesherai.wear

import androidx.concurrent.futures.CallbackToFutureAdapter
import androidx.wear.protolayout.ActionBuilders
import androidx.wear.protolayout.ColorBuilders.argb
import androidx.wear.protolayout.DimensionBuilders.dp
import androidx.wear.protolayout.DimensionBuilders.expand
import androidx.wear.protolayout.DimensionBuilders.sp
import androidx.wear.protolayout.LayoutElementBuilders
import androidx.wear.protolayout.ModifiersBuilders
import androidx.wear.protolayout.ResourceBuilders
import androidx.wear.protolayout.TimelineBuilders
import androidx.wear.tiles.RequestBuilders
import androidx.wear.tiles.TileBuilders
import androidx.wear.tiles.TileService
import com.google.common.util.concurrent.ListenableFuture

/**
 * The "Approvals waiting" Tile: the count, the newest ask's title, and a red line when one needs the phone (high
 * risk). A tap opens the app on the list. Redrawn when a card comes or goes (CardStore) and when the next one expires
 * (the Tile's freshness), never on a timer of its own while nothing changes.
 */
class PendingTileService : TileService() {
    override fun onTileRequest(requestParams: RequestBuilders.TileRequest): ListenableFuture<TileBuilders.Tile> =
        CallbackToFutureAdapter.getFuture { done ->
            CardStore.attach(this)
            StatusStore.attach(this)
            val cards = CardStore.cards.value
            val now = System.currentTimeMillis()
            // The status line from the phone, only while it is fresh (it is dropped after its own time limit).
            val status = StatusStore.status.value?.takeIf { it.fresh(now) }
            done.set(
                TileBuilders.Tile.Builder()
                    .setResourcesVersion(RESOURCES)
                    .setFreshnessIntervalMillis(minOf(Pending.freshForMs(cards, now), status?.freshForMs(now) ?: Long.MAX_VALUE))
                    .setTileTimeline(TimelineBuilders.Timeline.fromLayoutElement(layout(cards, status, now)))
                    .setGroup(GROUP)
                    .build(),
            )
            "kesher-tile"
        }

    override fun onTileResourcesRequest(requestParams: RequestBuilders.ResourcesRequest): ListenableFuture<ResourceBuilders.Resources> =
        CallbackToFutureAdapter.getFuture { done ->
            done.set(ResourceBuilders.Resources.Builder().setVersion(RESOURCES).build())
            "kesher-tile-resources"
        }

    /**
     * The Tile's one screen: count, label, newest title, the phone line and the phone's status line (tasks running,
     * next schedule change); the whole Tile opens the app.
     */
    private fun layout(cards: List<Card>, status: Status?, now: Long): LayoutElementBuilders.LayoutElement {
        val n = Pending.count(cards, now)
        val newest = Pending.newest(cards, now)
        val column = LayoutElementBuilders.Column.Builder()
            .setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
            .addContent(text(n.toString(), 40f, if (n > 0) GOLD else GREY))
            .addContent(text(getString(if (n > 0) R.string.tile_waiting else R.string.none), 14f, WHITE))
        if (newest != null) {
            column.addContent(LayoutElementBuilders.Spacer.Builder().setHeight(dp(4f)).build())
            column.addContent(text(newest.title, 12f, GREY))
        }
        if (cards.any { !it.expired(now) && it.high }) column.addContent(text(getString(R.string.tile_phone), 12f, RED))
        if (status != null) {
            column.addContent(LayoutElementBuilders.Spacer.Builder().setHeight(dp(4f)).build())
            column.addContent(text(status.line(Status.isHebrew(java.util.Locale.getDefault().language)), 11f, GREY))
        }
        val open = ModifiersBuilders.Clickable.Builder()
            .setId("open")
            .setOnClick(
                ActionBuilders.LaunchAction.Builder()
                    .setAndroidActivity(ActionBuilders.AndroidActivity.Builder().setPackageName(packageName).setClassName(MainActivity::class.java.name).build())
                    .build(),
            )
            .build()
        return LayoutElementBuilders.Box.Builder()
            .setWidth(expand())
            .setHeight(expand())
            .setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
            .setVerticalAlignment(LayoutElementBuilders.VERTICAL_ALIGN_CENTER)
            .setModifiers(ModifiersBuilders.Modifiers.Builder().setClickable(open).build())
            .addContent(column.build())
            .build()
    }

    /** One centred line of text, at most two lines, cut with an ellipsis. */
    private fun text(value: String, size: Float, colour: Int): LayoutElementBuilders.Text =
        LayoutElementBuilders.Text.Builder()
            .setText(value)
            .setMaxLines(2)
            .setOverflow(LayoutElementBuilders.TEXT_OVERFLOW_ELLIPSIZE_END)
            .setFontStyle(LayoutElementBuilders.FontStyle.Builder().setSize(sp(size)).setColor(argb(colour)).build())
            .build()

    companion object {
        /** Shared group ID for Tiles and Glance widgets (Wear OS 7+). */
        const val GROUP = "kesher_tiles"
        private const val RESOURCES = "1"
        val GOLD = 0xFFF2C14E.toInt()
        val WHITE = 0xFFFFFFFF.toInt()
        val GREY = 0xFFB0B0B0.toInt()
        val RED = 0xFFFF6B6B.toInt()
    }
}
