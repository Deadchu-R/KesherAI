# Remote control of a PC with several…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-11-30.

# Remote Control of a Multi-Monitor PC from a Phone: Architecture, Competitor Analysis, and Implementation Plan for KesherAI

## Executive Summary

Controlling a multi-monitor desktop PC from a mobile phone requires solving four distinct engineering problems: **(1) display enumeration and monitor switching**, **(2) coordinate-space normalization for touch/trackpad input across heterogeneous DPI scales**, **(3) low-latency hardware video encoding without saturating mobile bandwidth or decoders**, and **(4) headless/virtual display handling** when physical monitors are asleep or mismatched to a phone's aspect ratio.

Across leading remote desktop and game-streaming systems—**Chrome Remote Desktop**, **Parsec**, **Moonlight / Sunshine**, **RustDesk**, and **Steam Link**—two clear architectural patterns emerge:
1. **Desktop-centric tools (Chrome Remote Desktop, RustDesk)** expose explicit monitor switcher buttons in the mobile HUD (`Monitor 1`, `Monitor 2`, `All Monitors`), defaulting to **one monitor at a time** on phones because stitching two 27-inch monitors into a single 5120×1440 stream destroys legibility on a 6-inch screen and doubles encoder/decoder load.
2. **Low-latency game/workstation streamers (Parsec, Sunshine/Moonlight, Steam Link)** stream a **single active display** via hardware-accelerated H.264/HEVC/AV1 over UDP/WebRTC, dynamically rebinding the capture pipeline to the target monitor (or following the active OS cursor/window) and injecting normalized pointer coordinates into the virtual desktop coordinate space.

---

## 1. Competitor Breakdown: Multi-Monitor Selection, Input Mapping, Codecs & Latency

### 1.1 Chrome Remote Desktop (Google)
- **Monitor Selection & Switching:**
  - Historically streamed the entire combined virtual desktop canvas as one giant image, requiring painful pinch-zooming across bezels. Google later added **Display Selection** in the mobile and web slide-out sidebar (`Displays` -> `Show all displays` or pick individual `Display 1`, `Display 2`), plus *"Resize desktop to fit"* which dynamically adjusts host resolution (Google Chrome Help: *Access another computer with Chrome Remote Desktop*, https://support.google.com/chrome/answer/1649523).
- **Touch Input Mapping:**
  - Supports **Trackpad mode** (relative delta cursor movement, two-finger scroll, tap-to-click) and **Touch mode** (direct absolute mapping of finger tap `(x, y)` on the zoomed viewport to the selected monitor's bounding box). Trackpad mode is strongly preferred on multi-monitor setups for hitting small UI targets.
- **Codecs & Latency:**
  - Built on **WebRTC** using **VP8 / VP9** (and H.264/AV1 where hardware-accelerated), with typical LAN/WAN latency of **35–90 ms** at 30–60 fps (WebRTC Architecture Documentation, https://webrtc.org/).
- **Source Links:**
  - Google Chrome Remote Desktop Help: https://support.google.com/chrome/answer/1649523
  - Chromium Remoting Source (`remoting/host` multi-monitor capture): https://chromium.googlesource.com/chromium/src/+/main/remoting/

### 1.2 Parsec
- **Monitor Selection & Switching:**
  - Streams **one primary/selected monitor** at a time; users switch monitors via the in-session overlay menu (`Display` dropdown) or keyboard hotkey (`Ctrl+Alt+Shift+M` / monitor cycle), which triggers an instant host-side DXGI Desktop Duplication output rebind without dropping the session (Parsec Official Website & Documentation, https://parsec.app/).
  - **Parsec Warp / Teams** adds simultaneous multi-monitor windows on desktop clients and **Virtual Display Driver (VDD)** creation so a headless or laptop host can spawn virtual monitors matching the client's aspect ratio (Parsec Technology Overview, https://parsec.app/technology).
- **Touch Input Mapping:**
  - Maps client viewport coordinates `(u, v) ∈ [0, 1]` directly to the active monitor's virtual desktop rectangle `(mon.x + u * mon.w, mon.y + v * mon.h)` via Windows `SendInput` / macOS `CGEvent`. On mobile/tablet clients, supports virtual mouse/trackpad overlay and Bluetooth mouse/keyboard pass-through.
- **Codecs & Latency:**
  - Proprietary UDP protocol (**BUD — Better User Data**) with hardware **H.264 / H.265 (HEVC)** (NVENC, AMD AMF, Intel QuickSync, Apple VideoToolbox), achieving **8–20 ms glass-to-glass LAN latency** at 60–120 fps (Parsec Technology Overview, https://parsec.app/technology).
- **Source Links:**
  - Parsec Official Platform: https://parsec.app/
  - Parsec Technology & Codecs: https://parsec.app/technology

### 1.3 Moonlight & Sunshine (Open-Source GameStream Ecosystem)
- **Monitor Selection & Switching:**
  - **Sunshine** (host) enumerates displays via DXGI (`output_name` / `\\.\DISPLAY1`, `\\.\DISPLAY2`), KMS/DRM or Wayland/PipeWire on Linux, and CoreGraphics/ScreenCaptureKit on macOS (Sunshine Documentation: *Configuration — Audio/Video*, https://docs.lizardbyte.dev/projects/sunshine/latest/md_docs_2configuration.html).
  - On mobile **Moonlight** (iOS/Android), users either pre-configure separate app entries in Sunshine (e.g., *"Desktop - Monitor 1"*, *"Desktop - Monitor 2"*) or toggle displays mid-session using host-side automation / virtual display tools (such as automatic headless virtual displays matching the phone's exact resolution and refresh rate, or **MonitorSwitcher** hotkeys) (Moonlight Stream Docs, https://github.com/moonlight-stream/moonlight-docs/wiki/Setup-Guide).
- **Touch Input Mapping:**
  - Moonlight mobile offers two distinct modes: **Trackpad mode** (relative deltas, two-finger right-click/scroll, three-finger keyboard toggle) and **Direct Touch mode** (native Windows multi-touch digitizer injection or absolute mouse move-and-click, mapped strictly to the streamed output's `[0..width, 0..height]` bounds).
- **Codecs & Latency:**
  - Hardware **H.264, HEVC (10-bit HDR), and AV1** over RTP/UDP (ENet control channel + FEC forward error correction), achieving **5–15 ms LAN latency** on mobile devices with hardware decoders (Sunshine GitHub Repository, https://github.com/LizardByte/Sunshine; Moonlight Android GitHub Repository, https://github.com/moonlight-stream/moonlight-android).
- **Source Links:**
  - Sunshine Official Documentation: https://docs.lizardbyte.dev/projects/sunshine/latest/md_docs_2configuration.html
  - Sunshine GitHub Repository: https://github.com/LizardByte/Sunshine
  - Moonlight Setup & Input Guide: https://github.com/moonlight-stream/moonlight-docs/wiki/Setup-Guide
  - Moonlight Android Client Repository: https://github.com/moonlight-stream/moonlight-android

### 1.4 RustDesk (Open-Source Remote Desktop)
- **Monitor Selection & Switching:**
  - RustDesk's mobile client (Flutter) renders a floating toolbar with **numbered monitor tabs (`1`, `2`, `3`, and an `All` icon)** at the top/edge of the screen (RustDesk Documentation, https://rustdesk.com/docs/en/).
  - Tapping a numbered tab sends a `SwitchDisplay` control message to the RustDesk host, switching the active capture stream to that single display (`scrap` / DXGI / PipeWire). Tapping `All` composites all monitors into one bounding-box stream (useful only on tablets or quick overview, rarely on phones).
- **Touch Input Mapping:**
  - RustDesk maintains per-display origin offsets `(origin_x, origin_y)` and DPI scale factors. When viewing Monitor `i`, normalized coordinates `(u, v)` from either **Touch mode** or **Mouse/Trackpad mode** are translated on the host via `enigo` / OS native APIs into global desktop coordinates `(origin_x + u * width_i, origin_y + v * height_i)`.
- **Codecs & Latency:**
  - Custom TCP/UDP hole-punched transport supporting **VP8, VP9, AV1, H.264, and H.265** (via hardware encoders and `libvpx`/`rav1e`/`openh264`), typically delivering **20–45 ms LAN latency** at 30–60 fps (RustDesk GitHub Repository, https://github.com/rustdesk/rustdesk).
- **Source Links:**
  - RustDesk GitHub Repository: https://github.com/rustdesk/rustdesk
  - RustDesk Official Documentation: https://rustdesk.com/docs/en/

### 1.5 Steam Link (Valve)
- **Monitor Selection & Switching:**
  - Steam Link streams **one active display** at a time (defaulting to the primary monitor or whichever monitor currently holds the focused Big Picture / foreground window).
  - Multi-monitor switching happens either automatically when the user alt-tabs/moves the cursor across screen edges onto a second monitor (Steam Remote Play dynamically switches capture to the monitor containing the active cursor/window) or via the Steam Overlay display selector (Steam Remote Play Support, https://help.steampowered.com/en/faqs/view/0689-74B8-92AC-10F2).
- **Touch Input Mapping:**
  - Features a rich mobile **Touch Controller & Direct Cursor** layer: supports relative trackpad drag, direct absolute tap, custom on-screen shortcut buttons (e.g., `Alt+Tab`, `Win+Shift+Left/Right` to move windows between monitors), and pinch-to-zoom pan.
- **Codecs & Latency:**
  - Hardware **H.264 and HEVC** over custom low-latency UDP with adaptive bitrate and frame pacing, achieving **10–25 ms LAN latency** (Valve Steamworks Remote Play Docs, https://partner.steamgames.com/doc/features/remoteplay).
- **Source Links:**
  - Steam Remote Play FAQ: https://help.steampowered.com/en/faqs/view/0689-74B8-92AC-10F2
  - Steamworks Remote Play Documentation: https://partner.steamgames.com/doc/features/remoteplay

---

## 2. Comparative Summary Matrix

| System | Multi-Monitor Mode on Phone | Monitor Switch Mechanism | Primary Codecs | Typical LAN Latency | Mobile Input Modes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Chrome Remote Desktop** | Single monitor OR stitched `All` | Sidebar `Displays` picker | VP8, VP9, H.264, AV1 (WebRTC) | 35–90 ms | Trackpad + Direct Touch |
| **Parsec** | Single active monitor | Overlay dropdown / hotkey | H.264, HEVC (NVENC/AMF/QSV/VT) | 8–20 ms | Trackpad + Touch + BT Mouse |
| **Moonlight / Sunshine** | Single monitor (or virtual display) | App profile / hotkey / virtual display | H.264, HEVC, AV1 (RTP/UDP) | 5–15 ms | Trackpad + Multi-Touch Digitizer |
| **RustDesk** | Single monitor (`1`, `2`...) OR `All` | Top HUD numbered monitor pills | VP8, VP9, AV1, H.264, HEVC | 20–45 ms | Trackpad + Direct Touch |
| **Steam Link** | Single active monitor | Cursor-follow / Overlay menu | H.264, HEVC (Custom UDP) | 10–25 ms | Trackpad + Direct Touch + Virtual Hotkeys |

---

## 3. What to Take and What to Leave for KesherAI

KesherAI is an **open-source, local-first AI app** running on desktop (**Electron**) and phone, already combining chat, coding agents, and a built-in browser. Adding low-latency multi-monitor remote control lets users supervise coding agents, approve prompts, and interact with desktop apps directly from their phone over LAN or peer-to-peer tunnel.

### What to Take
1. **Single-Active-Monitor Streaming with Instant HUD Pill Switcher (`1 | 2 | 3`) (from RustDesk & Parsec):**
   - Stream **only one monitor at a time** to the phone by default. Render compact numbered monitor pills (`[1] [2]`) + a mini-map thumbnail in the phone's top bar. Switching monitors swaps the host capture output and forces an immediate **IDR keyframe** (`<120 ms` switch time) without reconnecting WebRTC.
2. **Dual Input Modes: Precision Trackpad (Default) + Pinch-Zoom Direct Touch (from Moonlight & Chrome Remote Desktop):**
   - On a 6-inch phone screen, tapping a 12 px close button on a 4K monitor via direct touch is frustrating. Make **Relative Trackpad Mode** (with inertia, two-finger scroll, and a floating left/right click bar) the default, with one-tap toggle to **Direct Touch Mode** for big buttons/canvases.
3. **Normalized Per-Monitor Coordinate Space with DPI Awareness (from RustDesk & Parsec):**
   - Never send raw pixel coordinates from the phone. Send normalized `(u, v) ∈ [0.0, 1.0]` plus `displayId` over a WebRTC `DataChannel`. The Electron host resolves `displayId` against `screen.getAllDisplays()` and maps `(u, v)` into exact OS virtual-desktop coordinates accounting for negative offsets (monitors placed left/above primary) and mixed DPI scaling (e.g., 150% laptop + 100% external).
4. **Hardware-Accelerated H.264 Main/Baseline + HEVC over WebRTC (from Sunshine & WebRTC):**
   - Use **H.264** as the universal baseline codec (supported in hardware on virtually every iPhone, Android, Windows, macOS, and Linux GPU) with **HEVC / AV1** negotiation when both endpoints support hardware encode/decode.
5. **Quick-Action Floating Bar for Multi-Monitor Workflows (from Steam Link):**
   - Include programmable mobile macro pills such as **`Move Window to This Monitor` (`Win+Shift+Left/Right`)**, **`Follow Cursor`** (auto-switches the streamed monitor if the desktop cursor moves onto another display), and **`Virtual Display Mode`** (spawns a 1080×2400 or 16:9 virtual monitor when physical monitors are turned off).

### What to Leave
1. **"Stream All Monitors Side-by-Side" as Default:** Streaming a 5120×1440 or 7680×2160 combined canvas wastes 70%+ of encoder/decoder bitrate and makes text unreadable on phones. Only offer `All` as an optional low-FPS overview thumbnail picker.
2. **Simultaneous Dual-Stream Video Tracks on Mobile:** Encoding and decoding two 60 fps streams simultaneously drains phone battery, overheats mobile SoCs, and doubles bandwidth. Switch the single `VideoTrack` source on the host instead.
3. **Pure `desktopCapturer` + Software VP8 Encoding in Electron:** Electron's built-in `desktopCapturer` coupled with software VP8 encoding consumes 25–45% CPU on multi-monitor 4K setups and adds 50–100 ms of compositor latency. Use hardware encoders (NVENC/AMF/QSV/VideoToolbox) via a native Rust/C++ addon or WebRTC hardware-accelerated `H264` pipeline.
4. **Cloud Relay Dependency by Default:** Keep KesherAI **local-first**: connect directly over LAN (mDNS / local WebSocket signaling) or P2P WebRTC ICE/STUN, falling back to user-configured TURN/Tailscale only when off-LAN.

---

## 4. Concrete Implementation Plan for KesherAI (Electron Desktop + Mobile Client)

1. **Step 1: Display Topology & Metadata Service (Electron Main Process)**
   - Use Electron's `screen` module (`screen.getAllDisplays()`, `screen.getPrimaryDisplay()`, plus `display-added` / `display-removed` / `display-metrics-changed` events) to maintain a live `DisplayMap`:
     ```json
     {
       "displays": [
         { "id": "display_0", "index": 1, "name": "LG 27UK850", "bounds": {"x": 0, "y": 0, "width": 2560, "height": 1440}, "scaleFactor": 1.5, "primary": true },
         { "id": "display_1", "index": 2, "name": "Dell U2415", "bounds": {"x": -1920, "y": 240, "width": 1920, "height": 1200}, "scaleFactor": 1.0, "primary": false }
       ],
       "activeDisplayId": "display_0"
     }
     ```
   - Broadcast `DisplayMap` updates immediately over the WebRTC control `DataChannel`.

2. **Step 2: Native Multi-Monitor Capture & Hardware Encode Pipeline**
   - Build a lightweight native addon (`napi-rs` in Rust) inside KesherAI's Electron host:
     - **Windows:** DXGI Desktop Duplication API (`IDXGIOutputDuplication`), selecting the `IDXGIOutput` matching `activeDisplayId` and encoding via **NVENC / AMF / Intel Media SDK (H.264)**.
     - **macOS:** `ScreenCaptureKit` (`SCStream` filtered to `SCDisplay` ID) + **VideoToolbox** hardware H.264/HEVC encoder.
     - **Linux (Wayland/X11):** `xdg-desktop-portal` + `PipeWire` node per monitor + **VA-API / NVENC** encoder.
   - Expose a `switchMonitor(displayId)` method that rebinds the capture handle to the new output and forces an **IDR keyframe** on the very next frame (`<100 ms` glass-to-glass switch).
   - Provide an automatic fallback to Electron's `desktopCapturer.getSources({ types: ['screen'] })` if native hardware capture is unavailable on an exotic Linux setup.

3. **Step 3: WebRTC Transport & Low-Latency Input Channel**
   - **Media Track:** One `RTCPeerConnection` video track (`H.264 Constrained Baseline / Main`, `maxBitrate` adaptive 2–12 Mbps, `degradationPreference: 'maintain-framerate'`, `contentHint: 'text'` or `'detail'` for crisp code/UI text).
   - **Input DataChannel:** Unordered, unreliable (`ordered: false, maxRetransmits: 0`) SCTP `DataChannel` named `input` for high-frequency pointer/touch events (120 Hz), plus a reliable `control` `DataChannel` for `switch_monitor`, `set_resolution`, clipboard sync, and key combos.

4. **Step 4: Coordinate Normalization & OS Input Injection**
   - **Phone -> Host packet format (compact binary or JSON):**
     `{ "t": "move" | "tap" | "down" | "up" | "scroll" | "key", "displayId": "display_1", "u": 0.4215, "v": 0.7830, "du": 0.004, "dv": -0.002 }`
   - **Host mapping math:**
     - Lookup `mon = DisplayMap[displayId]`.
     - For **Direct Touch**: `absX = Math.round(mon.bounds.x + u * mon.bounds.width)`, `absY = Math.round(mon.bounds.y + v * mon.bounds.height)`.
     - For **Trackpad Mode**: clamp the virtual cursor inside `mon.bounds` (unless the user enables `Allow edge-crossing to adjacent monitor`, which automatically triggers `switchMonitor(nextDisplayId)` when the cursor crosses `mon.bounds`!).
     - Inject via native OS APIs (`SendInput` on Windows, `CGEventPost` on macOS, `libei` / `ydotool` / `XTest` on Linux) — note that on Windows, `SendInput` with `MOUSEEVENTF_VIRTUALDESK | MOUSEEVENTF_ABSOLUTE` normalizes across the entire combined desktop bounding box `[minX..maxX, minY..maxY]`, so the host must convert `(absX, absY)` into `0..65535` virtual-desktop units.

5. **Step 5: Mobile Viewer UI & Multi-Monitor Ergonomics**
   - **Top Floating Pill Bar:** `[1] [2] [3]` monitor buttons (with live mini-preview thumbnails fetched every 3 seconds at 160×90 px), `[Trackpad / Touch]` toggle, `[Keyboard]`, and `[Actions]`.
   - **Pinch-to-Zoom Viewport:** Allow 1x–4x smooth GPU pinch-zoom on the `<video>` canvas; in Direct Touch mode, map finger coordinates through the inverse CSS/canvas zoom/pan matrix before computing `(u, v)` so zoomed-in taps remain pixel-accurate.
   - **Quick-Move Window Action:** Add a one-tap button in `[Actions]` that sends `Win+Shift+Right` (Windows) or moves the focused window's bounds into `mon.bounds` via Electron's native helper so a window stranded on Monitor 2 is pulled straight onto the monitor currently viewed on the phone.

6. **Step 6: Headless / Asleep Monitor Handling (Virtual Display Fallback)**
   - When the user locks their PC or turns off physical monitors, DXGI/ScreenCaptureKit may pause frame delivery. Bundle an optional open-source **Virtual Display Driver** helper (e.g., Windows IddSampleDriver / Virtual Display Driver or macOS `CGVirtualDisplay`) that creates a 1920×1080 (or phone-aspect 1080×2340) virtual monitor on demand when `displays.length === 0` or when the user taps **"Phone Aspect Mode"**.

---

## 5. Recommended Languages & Runtimes by Component

- **Native Screen Capture, Hardware Encoding & OS Input Injection (`kesher-remote-native`):** **Rust** compiled as an Electron Node-API addon via **`napi-rs`** (using `windows` crate for DXGI Desktop Duplication + `SendInput`, `screencapturekit` + `core-graphics` on macOS, `ashpd` + `pipewire` + `libei` on Linux, and FFmpeg/native hardware encoder bindings). Rust provides memory-safe FFI, zero-copy GPU texture handles, and ~40 MB total RSS.
- **Electron Host Orchestration & Display Topology:** **TypeScript (Node.js in Electron Main)** managing `electron.screen`, local mDNS/WebSocket signaling, session authentication, and lifecycle management of the Rust N-API module.
- **Transport Protocol:** **WebRTC (`webrtc-rs` in the Rust addon or Chromium's native `RTCPeerConnection` in Electron)** using **H.264** hardware video track + unreliable SCTP `DataChannel` for <20 ms LAN input latency.
- **Mobile Phone Client:** **TypeScript (React Native / Capacitor / Mobile Web)** using native hardware `<video>` / `RTCView` decoding, 60/120 Hz gesture handlers (`react-native-gesture-handler` or Pointer Events API), and normalized `(u, v)` coordinate math.

---

## 6. Sources

1. **Google Chrome Help — Access another computer with Chrome Remote Desktop (Multi-monitor display selection & resize):** https://support.google.com/chrome/answer/1649523
2. **Chromium Source Repository — `remoting/host` Multi-Monitor Desktop Capturer:** https://chromium.googlesource.com/chromium/src/+/main/remoting/
3. **Parsec Official Website & Multi-Monitor Features:** https://parsec.app/
4. **Parsec Technology Overview — BUD Protocol & Hardware Encoding:** https://parsec.app/technology
5. **WebRTC Official Documentation — MediaStream & DataChannel Architecture:** https://webrtc.org/
6. **Sunshine Documentation — Audio/Video & Multi-Monitor Output Configuration:** https://docs.lizardbyte.dev/projects/sunshine/latest/md_docs_2configuration.html
7. **Sunshine GitHub Repository (`LizardByte/Sunshine`):** https://github.com/LizardByte/Sunshine
8. **Moonlight Stream Documentation — Setup Guide & Multi-Monitor Switching:** https://github.com/moonlight-stream/moonlight-docs/wiki/Setup-Guide
9. **Moonlight Android Client Repository (`moonlight-stream/moonlight-android`):** https://github.com/moonlight-stream/moonlight-android
10. **RustDesk Official Documentation — Multi-Monitor & Mobile Controls:** https://rustdesk.com/docs/en/
11. **RustDesk GitHub Repository (`rustdesk/rustdesk`):** https://github.com/rustdesk/rustdesk
12. **Steam Support — Steam Remote Play FAQ:** https://help.steampowered.com/en/faqs/view/0689-74B8-92AC-10F2
13. **Steamworks Documentation — Remote Play Architecture:** https://partner.steamgames.com/doc/features/remoteplay
14. **Electron Documentation — `screen` API (`getAllDisplays`, `dipToScreenPoint`):** https://www.electronjs.org/docs/latest/api/screen
15. **Electron Documentation — `desktopCapturer` API:** https://www.electronjs.org/docs/latest/api/desktop-capturer
16. **Microsoft Learn — DXGI Desktop Duplication API (`IDXGIOutputDuplication`):** https://learn.microsoft.com/en-us/windows/win32/direct3ddxgi/desktop-dup-api
17. **Apple Developer Documentation — `ScreenCaptureKit` (`SCStream` / `SCDisplay`):** https://developer.apple.com/documentation/screencapturekit

Tasks:
- [S] Implement Electron Main `DisplayTopologyService` using `electron.screen` to emit live per-monitor bounds, DPI `scaleFactor`, and primary-display metadata over WebRTC `DataChannel`.
- [L] Build the `kesher-remote-native` Rust `napi-rs` addon supporting per-monitor DXGI Desktop Duplication (Windows), `ScreenCaptureKit` (macOS), and `PipeWire` (Linux) with hardware H.264 encoding and instant `switchMonitor(displayId)` IDR keyframe generation.
- [M] Implement normalized `(u, v)` coordinate translation and native OS input injection (`SendInput` with `MOUSEEVENTF_VIRTUALDESK`, `CGEventPost`, `libei`/`XTest`) supporting both Relative Trackpad and Direct Touch modes across negative/mixed-DPI monitor layouts.
- [M] Build the mobile remote viewer HUD with numbered monitor switcher pills (`1`, `2`, `3`), low-FPS monitor thumbnail previews, pinch-to-zoom inverse coordinate mapping, and a `Pull Focused Window Here` macro action.
- [M] Add automatic edge-crossing monitor follow and an optional virtual display fallback when physical monitors are turned off or headless.

## Sources

- [Google Chrome Help — Chrome Remote Desktop Multi-Monitor](https://support.google.com/chrome/answer/1649523)
- [Chromium Source — remoting/host Multi-Monitor Capturer](https://chromium.googlesource.com/chromium/src/+/main/remoting/)
- [Parsec Official Platform](https://parsec.app/)
- [Parsec Technology Overview](https://parsec.app/technology)
- [WebRTC Official Documentation](https://webrtc.org/)
- [Sunshine Documentation — Audio/Video Configuration](https://docs.lizardbyte.dev/projects/sunshine/latest/md_docs_2configuration.html)
- [Sunshine GitHub Repository](https://github.com/LizardByte/Sunshine)
- [Moonlight Stream Documentation — Setup Guide](https://github.com/moonlight-stream/moonlight-docs/wiki/Setup-Guide)
- [Moonlight Android GitHub Repository](https://github.com/moonlight-stream/moonlight-android)
- [RustDesk Official Documentation](https://rustdesk.com/docs/en/)
- [RustDesk GitHub Repository](https://github.com/rustdesk/rustdesk)
- [Steam Support — Remote Play FAQ](https://help.steampowered.com/en/faqs/view/0689-74B8-92AC-10F2)
- [Steamworks Documentation — Remote Play](https://partner.steamgames.com/doc/features/remoteplay)
- [Electron Documentation — screen API](https://www.electronjs.org/docs/latest/api/screen)
- [Electron Documentation — desktopCapturer API](https://www.electronjs.org/docs/latest/api/desktop-capturer)
- [Microsoft Learn — DXGI Desktop Duplication API](https://learn.microsoft.com/en-us/windows/win32/direct3ddxgi/desktop-dup-api)
- [Apple Developer Documentation — ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit)

## Tasks

- S: Implement Electron Main `DisplayTopologyService` using `electron.screen` to emit live per-monitor bounds, DPI `scaleFactor`, and primary-display metadata over WebRTC `DataChannel`. (done when: Electron Main broadcasts accurate `DisplayMap` JSON with bounds and DPI scale factors on startup and whenever monitors are connected, disconnected, or rearranged.)
- L: Build the `kesher-remote-native` Rust `napi-rs` addon supporting per-monitor DXGI Desktop Duplication (Windows), `ScreenCaptureKit` (macOS), and `PipeWire` (Linux) with hardware H.264 encoding and instant `switchMonitor(displayId)` IDR keyframe generation. (done when: Native addon streams a single selected monitor at 60 fps via hardware H.264 and switches between Monitor 1 and Monitor 2 in under 150 ms without dropping the WebRTC session.)
- M: Implement normalized `(u, v)` coordinate translation and native OS input injection (`SendInput` with `MOUSEEVENTF_VIRTUALDESK`, `CGEventPost`, `libei`/`XTest`) supporting both Relative Trackpad and Direct Touch modes across negative/mixed-DPI monitor layouts. (done when: Tapping and dragging on a phone in both Trackpad and Direct Touch modes accurately clicks UI elements on negative-offset and mixed-DPI secondary monitors.)
- M: Build the mobile remote viewer HUD with numbered monitor switcher pills (`1`, `2`, `3`), low-FPS monitor thumbnail previews, pinch-to-zoom inverse coordinate mapping, and a `Pull Focused Window Here` macro action. (done when: Mobile HUD displays live monitor pills, switches active stream on tap, maps zoomed-in touches accurately, and moves off-screen focused windows onto the active monitor.)
- M: Add automatic edge-crossing monitor follow and an optional virtual display fallback when physical monitors are turned off or headless. (done when: Moving the desktop cursor across a monitor edge auto-switches the streamed display on the phone, and headless hosts spawn a virtual display when physical monitors are powered off.)

## Language and weight

- **Desktop Screen Capture & Hardware Encoding Daemon (Rust or C++ native module):** Rust (`windows-capture` / DXGI Desktop Duplication on Windows, `ScreenCaptureKit` on macOS, `PipeWire` + `xdg-desktop-portal` on Linux) paired with hardware video encoders (NVENC, AMF, QuickSync, VideoToolbox) via FFmpeg/GStreamer or `scrap`/`webrtc-rs`. Memory footprint: ~35–60 MB RSS; capture-to-encode latency: ~4–8 ms per frame at 1080p60/1440p60. Measure GPU encode queue depth and glass-to-glass frame latency first.
- **Transport & Signaling Layer (WebRTC DataChannel + MediaTrack via `webrtc-rs` or Electron/Chromium WebRTC):** WebRTC SRTP for low-latency H.264/H.265/AV1 video (single active `VideoTrack` switched server-side on monitor toggle to avoid dual-stream bandwidth bloat) plus an unordered/unreliable SCTP `DataChannel` for sub-10 ms mouse/touch input packets and control RPCs. Measure packet jitter and IDR keyframe recovery time on monitor switch (<150 ms target).
- **Electron Host Integration (TypeScript in Electron Main + Node-API `.node` addon):** Electron's `desktopCapturer` (`screen:0:0`, `screen:1:0`) works for quick prototyping via Chromium's built-in WebRTC, but incurs extra compositor copies and lacks direct GPU hardware-encoder control and raw OS cursor/virtual-display injection. Use Electron's `screen.getAllDisplays()` in TypeScript for topology metadata, and offload capture/encode/input injection to a native Rust N-API (`napi-rs`) addon. Measure CPU usage during 60 fps streaming first.
- **Phone Client Viewer & Touch Mapper (TypeScript / React Native or Mobile Web / Capacitor):** Hardware-decoded `<video>` / native MediaCodec / VideoToolbox decoder with pinch-to-zoom viewport transform and normalized `(u, v) in [0.0, 1.0]` coordinate mapping transformed against the active monitor's `bounds {x, y, width, height}` and `scaleFactor`. Measure touch-to-cursor round-trip latency (<40 ms LAN target).
