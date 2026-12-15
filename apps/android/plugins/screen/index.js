// Native-only plugin: window.Capacitor.Plugins.KesherScreen.start() (asks the system), .frame() → { data: base64 JPEG, width, height }, .stop().
// For the app's own pages on Android 11+, enable KesherAI screen capture in Android accessibility settings.
// takeScreenshot() returns { data: base64 JPEG, width: 720, height: 1280, nativeWidth, nativeHeight }.
// Capture attempts are spaced at least one second apart. Concurrent calls reject with CAPTURE_BUSY.
// unmapScreenshotPoint({ x, y, nativeWidth, nativeHeight }) takes model-image pixels and the dimensions
// from that capture. It returns native display pixels { x, y } and rejects points in the black padding.
