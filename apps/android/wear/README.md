# KesherAI for Wear OS (approvals)

A small Compose for Wear app. The phone app (`plugins/notify`, `WearBridge`) sends it an approval card over the
Wearable Data Layer (`MessageClient`, path `/kesher/approval`); the watch shows the title, the question and the risk,
with Deny first (the default) and Approve as a press-and-hold button (1.5 s). A high-risk ask keeps its Approve on the
phone (number match, phone unlock): the watch shows Deny and "Open on phone", which opens the ask in the phone app.
The answer goes
back (`/kesher/answer`, `{id, path}`) and the phone posts the card's one-time path to the computer's existing approve
API. Nothing is polled; the watch sleeps until a card arrives. A locked watch (off the wrist), or one with no screen
lock, refuses Approve; an expired card refuses both.

An "Approvals waiting" Tile (`PendingTileService`) and a watch-face complication (`PendingComplicationService`, short
text: the count, "!" when one needs the phone) show how many cards wait; both are redrawn when a card comes or goes. A second complication (`RunningComplicationService`, short text: the tasks
running, "-" once the status is stale) is redrawn on every new status line.

The messages and the card format: [CONTRACT.md](CONTRACT.md), with a fixture both the computer's and the watch's tests
read.

Card format and rules: `packages/core/src/watch-card.ts` (tested there). Same `applicationId` and signing key as the
phone app, as the Data Layer needs. Built by `.github/workflows/android.yml` in its own step, so a failure here never
stops the phone APK; the result is `KesherAI-wear.apk` on the `android-latest` release (install with adb or the
watch's developer settings).
