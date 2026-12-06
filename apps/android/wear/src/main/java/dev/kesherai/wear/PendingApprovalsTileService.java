package dev.kesherai.wear;

import androidx.annotation.NonNull;
import androidx.concurrent.futures.CallbackToFutureAdapter;
import androidx.wear.protolayout.ActionBuilders;
import androidx.wear.protolayout.ColorBuilders;
import androidx.wear.protolayout.DimensionBuilders;
import androidx.wear.protolayout.LayoutElementBuilders;
import androidx.wear.protolayout.ModifiersBuilders;
import androidx.wear.protolayout.ResourceBuilders;
import androidx.wear.protolayout.TimelineBuilders;
import androidx.wear.tiles.RequestBuilders;
import androidx.wear.tiles.TileBuilders;
import androidx.wear.tiles.TileService;

import com.google.common.util.concurrent.ListenableFuture;

import java.util.List;

/**
 * The Java twin of the "Approvals waiting" Tile ({@code PendingTileService.kt}): the pending desktop agent approval
 * count, the newest ask's title, and a red line when one needs the phone (high risk).
 *
 * <p>{@link #onStartListening()} loads the cards the phone's Data Layer saved ({@link CardStore}) and asks the system
 * to redraw the Tile, so the count is fetched and the Tile updated the moment the Tile is added or the watch wakes;
 * afterwards every card change pushes a redraw ({@link CardStore#changed}), and the Tile's freshness interval redraws
 * when the next card expires. One tap on the Tile launches {@link MainActivity} (the list, which opens the active
 * prompt).
 */
public final class PendingApprovalsTileService extends TileService {

    private static final String RESOURCES = "1";
    private static final int GOLD = 0xFFF2C14E;
    private static final int WHITE = 0xFFFFFFFF;
    private static final int GREY = 0xFFB0B0B0;
    private static final int RED = 0xFFFF6B6B;

    /**
     * The Tile starts listening: fetch the pending approval count from the card store and update the Tile now.
     */
    @Override
    public void onStartListening() {
        super.onStartListening();
        CardStore.INSTANCE.attach(this);
        try {
            TileService.getUpdater(this).requestUpdate(PendingApprovalsTileService.class);
        } catch (Exception ignored) {
            // No Tile added yet: onTileRequest will build it when it is.
        }
    }

    /**
     * Builds the Tile: the pending count, the label, the newest waiting ask's title, the phone line for a high-risk
     * ask, and a tap that opens the app.
     *
     * @param requestParams - The request.
     * @return The Tile.
     */
    @NonNull
    @Override
    public ListenableFuture<TileBuilders.Tile> onTileRequest(@NonNull RequestBuilders.TileRequest requestParams) {
        return CallbackToFutureAdapter.getFuture(done -> {
            CardStore.INSTANCE.attach(this);
            List<Card> cards = CardStore.INSTANCE.getCards().getValue();
            long now = System.currentTimeMillis();
            done.set(
                    new TileBuilders.Tile.Builder()
                            .setResourcesVersion(RESOURCES)
                            .setFreshnessIntervalMillis(Pending.INSTANCE.freshForMs(cards, now))
                            .setTileTimeline(TimelineBuilders.Timeline.fromLayoutElement(layout(cards, now)))
                            .build());
            return "kesher-java-tile";
        });
    }

    /**
     * The Tile's resources (none: the layout is built in code).
     *
     * @param requestParams - The request.
     * @return The resources.
     */
    @NonNull
    @Override
    public ListenableFuture<ResourceBuilders.Resources> onTileResourcesRequest(@NonNull RequestBuilders.ResourcesRequest requestParams) {
        return CallbackToFutureAdapter.getFuture(done -> {
            done.set(new ResourceBuilders.Resources.Builder().setVersion(RESOURCES).build());
            return "kesher-java-tile-resources";
        });
    }

    /** The Tile's one screen: count, label, newest title, the phone line; the whole Tile opens the app. */
    private LayoutElementBuilders.LayoutElement layout(List<Card> cards, long now) {
        int n = Pending.INSTANCE.count(cards, now);
        Card newest = Pending.INSTANCE.newest(cards, now);
        LayoutElementBuilders.Column.Builder column = new LayoutElementBuilders.Column.Builder()
                .setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
                .addContent(text(Integer.toString(n), 40f, n > 0 ? GOLD : GREY))
                .addContent(text(getString(n > 0 ? R.string.tile_waiting : R.string.none), 14f, WHITE));
        if (newest != null) {
            column.addContent(new LayoutElementBuilders.Spacer.Builder().setHeight(DimensionBuilders.dp(4f)).build());
            column.addContent(text(newest.getTitle(), 12f, GREY));
        }
        boolean needsPhone = false;
        for (Card c : cards) {
            if (!c.expired(now) && c.getHigh()) {
                needsPhone = true;
                break;
            }
        }
        if (needsPhone) column.addContent(text(getString(R.string.tile_phone), 12f, RED));
        ModifiersBuilders.Clickable open = new ModifiersBuilders.Clickable.Builder()
                .setId("open")
                .setOnClick(new ActionBuilders.LaunchAction.Builder()
                        .setAndroidActivity(new ActionBuilders.AndroidActivity.Builder()
                                .setPackageName(getPackageName())
                                .setClassName(MainActivity.class.getName())
                                .build())
                        .build())
                .build();
        return new LayoutElementBuilders.Box.Builder()
                .setWidth(DimensionBuilders.expand())
                .setHeight(DimensionBuilders.expand())
                .setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
                .setVerticalAlignment(LayoutElementBuilders.VERTICAL_ALIGN_CENTER)
                .setModifiers(new ModifiersBuilders.Modifiers.Builder().setClickable(open).build())
                .addContent(column.build())
                .build();
    }

    /** One centred line of text, at most two lines, cut with an ellipsis. */
    private LayoutElementBuilders.Text text(String value, float size, int colour) {
        return new LayoutElementBuilders.Text.Builder()
                .setText(value)
                .setMaxLines(2)
                .setOverflow(LayoutElementBuilders.TEXT_OVERFLOW_ELLIPSIZE_END)
                .setFontStyle(new LayoutElementBuilders.FontStyle.Builder()
                        .setSize(DimensionBuilders.sp(size))
                        .setColor(ColorBuilders.argb(colour))
                        .build())
                .build();
    }
}
