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
import androidx.wear.protolayout.material3.Button
import androidx.wear.protolayout.material3.ButtonDefaults
import androidx.wear.protolayout.material3.Text
import androidx.wear.tiles.RequestBuilders
import androidx.wear.tiles.TileBuilders
import androidx.wear.tiles.TileService
import com.google.common.util.concurrent.ListenableFuture

/**
 * The "Quick Launch" Tile: shortcuts to common actions (open approvals list, check status). Uses ProtoLayout Material 3
 * components for consistent styling. Shares the group ID with [PendingTileService] and Glance widgets so Wear OS treats
 * them as one family. Renders entirely from cached state — no network calls in [onTileRequest].
 */
class QuickLaunchTileService : TileService() {
    override fun onTileRequest(requestParams: RequestBuilders.TileRequest): ListenableFuture<TileBuilders.Tile> =
        CallbackToFutureAdapter.getFuture { done ->
            CardStore.attach(this)
            StatusStore.attach(this)
            val cards = CardStore.cards.value
            val now = System.currentTimeMillis()
            val status = StatusStore.status.value?.takeIf { it.fresh(now) }
            done.set(
                TileBuilders.Tile.Builder()
                    .setResourcesVersion(RESOURCES)
                    .setFreshnessIntervalMillis(minOf(Pending.freshForMs(cards, now), status?.freshForMs(now) ?: Long.MAX_VALUE))
                    .setTileTimeline(TimelineBuilders.Timeline.fromLayoutElement(layout(cards, status, now)))
                    .build(),
            )
            "kesher-quick-tile"
        }

    override fun onTileResourcesRequest(requestParams: RequestBuilders.ResourcesRequest): ListenableFuture<ResourceBuilders.Resources> =
        CallbackToFutureAdapter.getFuture { done ->
            done.set(ResourceBuilders.Resources.Builder().setVersion(RESOURCES).build())
            "kesher-quick-resources"
        }

    private fun layout(cards: List<Card>, status: Status?, now: Long): LayoutElementBuilders.LayoutElement {
        val n = Pending.count(cards, now)
        val column = LayoutElementBuilders.Column.Builder()
            .setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
            .addContent(Text.Builder(getString(R.string.quick_title)).setColor(argb(WHITE)).setSize(sp(16f)).setMaxLines(1).build())
            .addContent(LayoutElementBuilders.Spacer.Builder().setHeight(dp(8f)).build())
        // Approvals button: shows count, opens the app.
        val approvalBtn = Button.Builder(packageName, "open_approvals")
            .setTextContent(if (n > 0) "$n ${getString(R.string.tile_waiting)}" else getString(R.string.none))
            .setOnClick(ActionBuilders.LaunchAction.Builder()
                .setAndroidActivity(ActionBuilders.AndroidActivity.Builder().setPackageName(packageName).setClassName(MainActivity::class.java.name).build())
                .build())
            .setWidth(expand())
            .build()
        column.addContent(approvalBtn)
        if (status != null) {
            column.addContent(LayoutElementBuilders.Spacer.Builder().setHeight(dp(4f)).build())
            column.addContent(Text.Builder(status.line(Status.isHebrew(java.util.Locale.getDefault().language))).setColor(argb(GREY)).setSize(sp(11f)).setMaxLines(2).build())
        }
        return LayoutElementBuilders.Box.Builder()
            .setWidth(expand())
            .setHeight(expand())
            .setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
            .setVerticalAlignment(LayoutElementBuilders.VERTICAL_ALIGN_CENTER)
            .addContent(column.build())
            .build()
    }

    companion object {
        /** Shared group ID for Tiles and Glance widgets (Wear OS 7+). */
        const val GROUP = "kesher_tiles"
        private const val RESOURCES = "1"
        private val WHITE = 0xFFFFFFFF.toInt()
        private val GREY = 0xFFB0B0B0.toInt()
    }
}