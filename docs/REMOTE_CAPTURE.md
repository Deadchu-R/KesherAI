# Remote control: capture when monitors are off, and the native capture plan

Category 0b in [WORK_LIST.md](WORK_LIST.md) (remote control of the PC with several monitors). Research:
[gemini-2026-11-30-remote-control-of-a-pc-with-se.md](research/gemini/gemini-2026-11-30-remote-control-of-a-pc-with-se.md)
(steps 2, 3 and 6).

## Part 1: monitors off, asleep or none attached

### What happens to the capture

| Case | Windows | macOS | Linux |
|---|---|---|---|
| Monitor asleep (power-save timer) | Stays in the display list; Electron's capture (Windows Graphics Capture / DXGI) gives black or stale frames | Stays listed; ScreenCaptureKit gives black frames | X11/Wayland: black or no frames |
| PC locked (Win+L, lock screen) | The secure desktop cannot be captured from the user's session: black | Black lock screen | Depends on the compositor; usually black |
| Monitor switched off at its button / unplugged | Often leaves the topology (DisplayPort hot-unplug); with none left, `getAllDisplays()` may return nothing or a phantom and the capture fails | Leaves the list | Leaves the list |
| Headless PC (no monitor ever) | No desktop to capture without a dummy plug or a virtual display | Same | Same (unless a virtual X server) |

### What KesherAI does (no driver, nothing installed)

1. **Keep awake while watched.** Each picture the phone gets calls `DisplaySource.viewing()`; the desktop app holds
   `powerSaveBlocker.start("prevent-display-sleep")` while a picture was sent in the last 30 s and releases it after
   (apps/desktop/src/main.ts). This is the system's own display timer request (Windows `PowerRequestDisplayRequired`,
   macOS IOPM assertion, Linux inhibit), on every platform, with no setting.
2. **Detect black.** Each monitor picture is shrunk to 32 px wide and checked for one flat near-black colour
   (`looksDark` in displays.ts, `isDarkBitmap` in frame-blank.ts; well under a millisecond). The frame carries
   `dark: true` (WebSocket `frame` message, or `x-dark: 1` on `GET /api/remote-desktop/frame`).
3. **Wake.** The phone shows "The screen is black: the monitor is off or asleep, or the PC is locked" with a
   **Wake the screen** button: `POST /api/remote-desktop/wake` moves the mouse onto the spot where it already is,
   which counts as input (on Windows it wakes the monitors; macOS and Linux not checked yet). It cannot unlock a locked PC, and the text says so.
4. **Nothing to capture.** When no monitor is listed and the whole-desktop screenshot fails, the core throws
   `CaptureError("no-display")`; the live view sends `{ t: "no-capture", reason }` once and tries again every 3 s
   instead of ending the session; `GET /frame` answers 503 with the reason. The phone says to turn a monitor on or
   add a dummy plug / virtual display.

### Opt-in, only by the owner (documented, never automatic)

- **HDMI / DisplayPort dummy plug** (a few dollars): the safest; Windows sees a real monitor, no software at all.
- **Virtual display driver** (Windows IddCx-based drivers, as Parsec, Sunshine/Apollo and the open "Virtual Display
  Driver" project use; macOS `CGVirtualDisplay` is private API). A kernel-adjacent driver needs administrator rights,
  a signed driver and a restart: KesherAI never installs one. If wanted later: a separate, signed plugin with its own
  approval card, uninstall button, and only after a security review. The Remote control page on the PC explains both
  ways ("Monitors off, or none connected?").

### What Roee checks on the real PC

- Let the monitors go to sleep (or Win+P "PC screen only" on a second one) while the phone watches: they must stay on.
- Start a session with the monitors already asleep: the black note appears; **Wake** brings the picture back.
- Win+L while connected: the note says the PC may be locked; unlocking at the PC brings the picture back.
- Switch one monitor off at its button: the picker drops it (topology key) and the others still work.

## Part 2: native capture + hardware H.264 (guarded optional path)

### Why

Today: Electron's `desktopCapturer` thumbnail (a full capture per frame through Chromium) → JPEG, or → FFmpeg (one
long-lived process, card encoder) → H.264 over the WebSocket. The research says this costs 25-45 % CPU on 4K
multi-monitor setups and 50-100 ms of extra latency. A native path captures only the chosen monitor on the GPU
(DXGI Desktop Duplication / ScreenCaptureKit / PipeWire) and encodes it there (NVENC, AMF, Quick Sync, Media
Foundation, VideoToolbox, VA-API), so the picture never comes back to the CPU.

### Language and weight

| Part | Runtime | Why | Cost |
|---|---|---|---|
| Capture + encode | Rust (napi-rs addon) | GPU-to-GPU, no copy through JS, no FFmpeg process | One native build per platform/arch in CI |
| Choice, rate, stats, Annex-B | Rust, pure, mirrored in TS where the JS needs it | Tested anywhere with `cargo test` | none |
| Selector + fallback | TypeScript (apps/desktop/src/native-capture.ts) | Decides and guards; JPEG always there | none |
| Transport | The existing WebSocket first; WebRTC later | WebSocket already carries H.264 to WebCodecs on the phone; WebRTC adds NAT traversal and UDP | WebRTC needs a library in Electron's main process (decision for later) |

### What is built (skeleton)

- `native/remote-capture/` (Rust, no dependencies): `pick` (capture + encoder choice per platform),
  `annexb` (NAL split, keyframe, `avc1.PPCCLL` codec string), `rate` (the same bitrate rule as the FFmpeg path, plus
  a step down on dropped frames), `stats` (fps, p50/p95 ms, kbps). `cargo test` there: 9 tests.
- `native/remote-capture/node/` (napi-rs binding): `apiVersion()`, `probe()`. **Not built**: napi, napi-derive and
  napi-build are new dependencies and need Roee's approval (AGENTS.md).
- `apps/desktop/src/native-capture.ts`: the addon is looked for only when `KESHER_NATIVE_CAPTURE=1`, only at
  `resources/native/kesher-remote-capture-<platform>-<arch>.node` (never a configurable path), must report API
  version 1 and a working backend; otherwise JPEG with the reason in main.log. `FallbackGuard`: a native failure
  gives that call the JPEG picture; three in a row drop native until restart.
- `packages/core/src/capture-meter.ts`: the JPEG path's baseline numbers, sent with every `pong` on the live socket.

### What is measured (on Roee's PC: RTX 3090, 2+ monitors; phone on the same Wi-Fi)

Each run: 60 s on one 1080p monitor, then 60 s on a 1440p one, once idle (desktop still) and once active (scrolling a
long web page), for JPEG, FFmpeg H.264 and native.

| Metric | How | JPEG baseline | Native must reach |
|---|---|---|---|
| ms per frame (capture + encode), p50 / p95 | `stats.p50Ms` / `p95Ms` in `pong` (CaptureMeter / Rust `Meter`) | measure | p95 ≤ 8 ms at 1080p |
| fps while active | `stats.fps` | measure (cap 12.5: `ACTIVE_FRAME_MS` 80) | 30, steady |
| CPU % of KesherAI's main process | `stats.cpuPct` (process.cpuUsage) + Task Manager for the GPU encoder | measure | at most half of JPEG's |
| Bandwidth at 1080p | `stats.kbps` | measure | ≤ 6000 kbps active, ≤ 300 idle |
| Glass-to-glass latency | Phone films a stopwatch on the PC next to its own view; difference of the two | measure | ≤ 60 ms on LAN |
| Monitor switch | Time from tapping "2" to the first frame of monitor 2 | measure | ≤ 150 ms (forced IDR) |

Ship rule: native goes on by default on a platform only when it beats JPEG on CPU and latency in all four runs and
nothing visual breaks (mixed DPI, a monitor left of the main one, portrait). Until then it stays behind the switch.

### Implementation status

  The Rust pure crate (`native/remote-capture/`) has the platform-free parts: `pick` (backend choice), `annexb` (NAL splitting), `rate` (adaptive bitrate) and `stats` (timing/bandwidth). The napi-rs binding skeleton (`native/remote-capture/node/`) exports `apiVersion()` and `probe()` but **is not built yet** because napi/napi-derive/napi-build are new dependencies requiring Roee's approval (AGENTS.md).

  **Platform backends needed** (cannot be added without dependency approval):
  - **Windows**: `windows` crate for DXGI Desktop Duplication (`IDXGIOutputDuplication`) + Media Foundation H.264 encoder, or NVENC/AMF via vendor SDKs.
  - **macOS**: `objc2` + `ScreenCaptureKit` framework bindings for per-display capture + VideoToolbox H.264 encoder.
  - **Linux**: `pipewire` crate for screencast portal + VA-API/NVENC encoder.

  Each backend implements: `list_displays()`, `start_capture(display_id)`, `capture_frame()` → BGRA bytes + metadata, `switch_display(display_id)` with forced IDR keyframe, `stop_capture()`.

  ### Next steps (tasks)

  1. **[S] Roee**: approve dependencies in `native/remote-capture/Cargo.toml` and `native/remote-capture/node/Cargo.toml`:
     - Core: `napi = "2"`, `napi-derive = "2"`, `napi-build = "2"` (build-dep)
     - Windows: `windows = { version = "0.58", features = ["Win32_Graphics_Dxgi", "Win32_Graphics_Direct3D11", "Win32_System_Com", "Win32_Foundation"] }`
     - macOS: `objc2 = "0.5"`, `objc2-foundation = "0.2"`
     - Linux: `pipewire = "0.8"` (optional)
  2. **[M]** Implement Windows DXGI backend in `native/remote-capture/src/windows.rs`: enumerate outputs via `IDXGIFactory1`, duplicate chosen output, acquire frames as `ID3D11Texture2D`, map to CPU for BGRA.
  3. **[M]** Implement hardware H.264 encoder wrapper (Media Foundation first, then NVENC/AMF) producing Annex-B NAL units with forced IDR on `switch_display()`.
  4. **[M]** Wire capture + encode into napi-rs binding: `open(display_id)`, `next()` → `{ data: Uint8Array, keyframe: bool, width, height }`, `switchDisplay(id)`, `close()`.
  5. **[S]** CI: build addon for win32-x64/win32-arm64/darwin-x64/darwin-arm64/linux-x64 into `resources/native/`; app falls back to JPEG when missing.
  6. **[M]** Feed native access units into the live WebSocket (same `frame` + binary messages as the FFmpeg path).
  7. **[M]** Measure (table above on Roee's PC), then decide default per platform; complete macOS and Linux backends after Windows ships.
  8. **[L]** WebRTC transport, only if the WebSocket path is the bottleneck after native capture.
