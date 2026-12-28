# KesherAI for TV (Android TV / Google TV)

A light TV companion app, standalone from the phone app: Kotlin + Compose for TV, no Leanback artifacts.

Play 2026 TV rules it meets:

- `minSdk 28`, `targetSdk 34` (`build.gradle`).
- The launcher entry is `LEANBACK_LAUNCHER` (not `LAUNCHER`) in `AndroidManifest.xml`.
- Hardware features are `required="false"` (touchscreen, wifi, leanback), so the app installs on TVs without a touch
  screen.
- The TV banner is 320x180 (`@drawable/kesher_tv_banner`, `android:banner`).
- The activity is locked to landscape (`android:screenOrientation="landscape"`).
- The home screen pads 5% overscan on every side (`MainActivity.kt`).

Wired into the generated Capacitor project by the Android workflow (settings.gradle gets `include ':tv'`, like
`:wear`). Built by `.github/workflows/android.yml` in its own step, so a failure here never stops the phone APK; the
result is `KesherAI-tv.apk` on the `android-latest` release (install with adb or the TV's developer settings).
