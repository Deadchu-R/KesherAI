# @kesher/android

The Android app. It is a thin shell (Capacitor) around the same interface the desktop shows: on first launch you paste the connection link from **Settings → Phone** on your computer, and from then on it opens KesherAI on your computer directly. Nothing runs on the phone itself.

## Get the APK

GitHub Actions builds it on every push to `main` (`.github/workflows/android.yml`). Download `KesherAI-android.apk` from the latest workflow run's artifacts, or from a release, and open it on your phone (allow "Install unknown apps" for your browser or file manager once).

## Build it yourself

Needs JDK 21 and the Android SDK (Android Studio installs both).

```bash
pnpm install
cd apps/android
pnpm add        # once: generates the android/ project
pnpm apk        # → android/app/build/outputs/apk/debug/app-debug.apk
```

## Phone control

Enable **KesherAI phone control** in Android Accessibility settings. In the app's WebView, use `window.Capacitor.Plugins.KesherPhoneControl`. Register a `controlTree` listener before calling `startControl()`, then confirm the Android dialog. `controlStatus()` reports whether the service is available and the session is active.

- `controlTree` emits `treeId`, `packageName`, `screen`, `nodes`, and `truncated`. The flat node list uses `parentId` to link each retained node to its nearest retained ancestor. Bounds are in screen pixels. Password nodes and nodes Android reports as `accessibilityDataSensitive` omit text, descriptions, descendants, and actions. Android may withhold sensitive nodes from the service.
- `controlNode({ treeId, nodeId, action, text? })` returns `{ performed }`. Use an action listed on the node. For `setText`, supply the replacement text.
- `controlGesture({ treeId, x, y, endX?, endY? })` returns `{ completed }` after Android reports the result. Supply both end coordinates for a swipe. Commands use the latest tree and can return false when the screen changes.
- Tap **Stop phone control** or call `stopControl()` to end the session. The overlay disappears and the client receives `controlStopped`.

To check on a device, start a session and open a scrollable app. Watch for trees after the screen changes, run a listed node action, and try a tap and a swipe. On Android 14 or later, try a screen with a password field or a sensitive view and check that protected text is absent. Tap **Stop phone control** while another app is open, then check that tree events cease and commands using the last tree return false.

## Connecting from outside your home

The phone talks to the computer over plain HTTP with the pairing token. Inside your home network that is fine. Outside it, install [Tailscale](https://tailscale.com) on both the computer and the phone and use the `100.x.x.x` link Settings → Phone shows; Tailscale encrypts the connection. Never forward KesherAI's port on your router.

## Notifications

The app shows KesherAI's notifications itself (the `notify` plugin, `plugins/notify`): over a live connection to the computer, or through UnifiedPush (ntfy) when it cannot reach the computer. Settings → Notifications in the app turns each way on. When you build the APK yourself, add the same `configurations.configureEach { exclude group: "com.google.protobuf", module: "protobuf-javalite" }` that `.github/workflows/android.yml` adds to `app/build.gradle`. UnifiedPush's encryption library and the phone's model engines would otherwise each bring a copy of protobuf. Also set `minSdkVersion = 26` in `android/variables.gradle` (the workflow does): the phone's built-in Gemini Nano (ML Kit GenAI Prompt API, the `OnDeviceModel` plugin in `plugins/llm`) needs Android 8 or newer.
