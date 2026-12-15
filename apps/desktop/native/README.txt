The native remote-control capture addon (kesher-remote-capture-win32-x64.node, native/remote-capture/node) is built here
by the release workflow on Windows. The app looks for it only when KESHER_NATIVE_CAPTURE=1 and keeps the JPEG capture
without it (docs/REMOTE_CAPTURE.md).

The macOS desktop build uses the installed Xcode command-line tools to build
window-glass.node for arm64 and x86_64. The app loads it from Resources/native
on macOS 26+ and attaches NSGlassEffectView behind the main app bar.

To check the materials, launch the desktop app on Windows 11 22H2+ and macOS 26+.
Check the app bar, then open a chat and a popover to confirm both read against
opaque surfaces. Repeat with increased contrast or reduced transparency and
with a custom appearance background.

To check frame pacing, record scrolling and window resizing in Chromium DevTools
on 60 Hz and 120 Hz displays. Compare with the pill's backdrop-filter disabled in
the Styles panel. Inspect dropped frames against the 16.7 ms and 8.3 ms budgets.
