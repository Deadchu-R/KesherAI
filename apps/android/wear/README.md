# KesherAI for Wear OS (approvals)

A small Compose for Wear app. The phone app (`plugins/notify`, `WearBridge`) sends it an approval card over the
Wearable Data Layer (`MessageClient`, path `/kesher/approval`); the watch shows the title, the question and the risk,
with Deny first (the default) and Approve as a press-and-hold button (1.5 s, 2.5 s for a high-risk ask). The answer goes
back (`/kesher/answer`, `{id, path}`) and the phone posts the card's one-time path to the computer's existing approve
API. Nothing is polled; the watch sleeps until a card arrives. A locked watch (off the wrist) refuses Approve; an
expired card refuses both.

Card format and rules: `packages/core/src/watch-card.ts` (tested there). Same `applicationId` and signing key as the
phone app, as the Data Layer needs. Built by `.github/workflows/android.yml` in its own step, so a failure here never
stops the phone APK; the result is `KesherAI-wear.apk` on the `android-latest` release (install with adb or the
watch's developer settings).
