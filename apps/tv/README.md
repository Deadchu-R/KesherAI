# Kesher TV

Native Android TV renderers for KesherAI, in Kotlin (the TV exception to "every new tool on a Rust base").

- **AI Canvas cards** — `CanvasActivity` + `TvCard` (`ai-canvas-cards.kt`): title, body and action, D-pad focus ring.
- **Media3 ExoPlayer** — `PlayerActivity`: 4K / AV1 / HEVC (`PlayerConfig`), Ambient Mode dimming, AudioFocus transient speech ducking.
- **WebView pane** — `WebPaneActivity`: DPR-normalized density, initial scale 100, only http(s) and `kesherai://` links.

Pure logic (D-pad nav, cards, player config, WebView density) is in `src/main/kotlin/dev/kesherai/tv/` and covered by JVM tests in `src/test/kotlin/dev/kesherai/tv/TvLogicTest.kt`.

Build: add `include ':tv'` to `settings.gradle` (same pattern as `wear`), then `./gradlew :tv:assembleDebug`.
