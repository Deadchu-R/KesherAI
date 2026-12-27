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
- `native/remote-capture/node/` (napi-rs binding; napi, napi-derive and napi-build approved by Roee on 8.12): `apiVersion`,
  `probe`, `outputs`, `open` (switch = forced keyframe), `nextFrame`, `keyframe`, `setBitrate`, `close`. The pure crate's
  `backend.rs` has the `Backend` trait, the `Session` rules (one monitor, keyframe on every switch, closed means closed),
  a `FakeBackend` (two monitors, synthetic H.264; `cargo build --features fake` for JS-side tests, never shipped) and an
  `UnsupportedBackend` (macOS and Linux for now).
- `native/remote-capture/node/src/win.rs` (Windows only, `cfg(windows)`; the `windows` crate =0.62.2, approved by Roee
  8.12): DXGI Desktop Duplication of the chosen output, our own BGRA copy, the D3D11 video processor turns it into NV12
  on the GPU (scaled to fit 4096, even sizes, portrait monitors turned upright), then the card's Media Foundation
  hardware H.264 encoder (async MFT, picked by the adapter's LUID; low-latency, CBR, Main profile, no B-frames, IDR
  every 10 s and on demand). SPS/PPS go in front of a keyframe that lacks them. `probe` only enumerates (monitors +
  hardware encoders, no device) and names the encoder. Nothing is created when the addon loads: `open` (the first
  picture of a live session) builds everything, `close` and a switch free it all (MFShutdown last). Access lost
  (UAC, desktop switch, mode change) duplicates again on the next call; an encoder stuck 500 ms is an error, so the
  JS rule (three failures in a row: JPEG until restart) takes over. No hardware encoder: `probe` says so and JPEG/FFmpeg
  stay. Pure choices (size, ids, rotation, SPS) are in `src/plan.rs` with tests. Not drawn: the mouse pointer (the
  phone already draws its own); HDR desktops may refuse the old duplication call (then JPEG).
- `packages/core/src/native-live.ts`: loads the addon (only the app's own file names), `matchOutputs` (Electron monitor to
  capture output by physical size, reading order), `NativeLive` (opens/switches the monitor, three failures drop native).
  The live route (`routes/remote-desktop.ts`) sends native access units with the same `frame` + binary messages as the
  FFmpeg path, one session at a time owns the addon, `view.d = "all"` and any trouble use the JPEG path.
  `main.ts` sets `KESHER_NATIVE_ADDON` for the server when the addon file is there (the server probes it). CI builds the addon (also with
  `--features fake`); the release builds it on Windows into `resources/native/` (never stops a release).
- `apps/desktop/src/native-capture.ts` + `main.ts`: only tell the server where the addon file is, at
  `resources/native/kesher-remote-capture-<platform>-<arch>.node` (never a configurable path).
- `packages/core/src/native-capture-switch.ts`: the in-app switch (`remoteDesktop.nativeCapture`, default off;
  `KESHER_NATIVE_CAPTURE=1` forces it on). Loads the addon only when wanted, API version 1, the probe must find a
  working backend; otherwise JPEG with the reason shown in Settings. Three failures in a row drop native to JPEG
  until the switch is saved again. `capture-measure.ts`: the "Measure" run and its small results file.
- `packages/core/src/native-capture-addon.test.ts`: the switch against the built binding (native or old path by the
  setting). Run it with `KESHER_TEST_NATIVE_ADDON=<path of the --features fake library>`; skipped without it.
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

### How Roee measures the Windows backend (step 2)

1. Install the release that has it. In Settings > Computer > Remote control switch on "Faster capture (experimental)"
   (it is also on the phone's Remote control screen; `KESHER_NATIVE_CAPTURE=1` still forces it on). The state line must
   say native with the encoder name; if it says JPEG or "not available", the reason next to it is what Claude needs.
   Quick PC-side numbers without a phone: press "Measure" (native then JPEG, 10 s each, scroll a page while it runs; the
   chat tool `remote_capture_measure` and the MCP connector do the same). It shows frame time p50/p95, fps, CPU %, GPU
   video-encode % (Windows, from `typeperf`) and kbps for both, and keeps the last five in `native-capture-measure.json`
   in KesherAI's data folder. It covers capture and encode on the PC, not the Wi-Fi: steps 2 to 6 below still need the phone.
2. Phone on the same Wi-Fi, Remote control, one 1080p monitor: 60 s idle, then 60 s scrolling a long web page. Then the
   same on the 1440p monitor. Then the same with the switch off (JPEG), for the baseline.
3. Read the `stats` sent with every `pong` on the live socket (the same numbers as the JPEG baseline): `p50Ms` / `p95Ms`, `fps`, `cpuPct`, `kbps`.
   Task Manager › Performance › GPU: "Video Encode" and "3D" use of the card while active.
4. Latency: the phone films a stopwatch on the PC next to its own view of it; the difference of the two is the
   glass-to-glass time. Monitor switch: tap "2", time to the first picture of monitor 2.
5. Picture: text sharp while still (no smear after 1 s idle), colours right (no green/purple tint: NV12 range),
   a portrait monitor upright (if upside down, Claude swaps 90/270 in `plan.rs`), a monitor left of the main one,
   150 % + 100 % DPI mix, Win+L and back, a UAC prompt and back (must come back by itself or drop to JPEG).
6. While a game runs nothing changes from today (remote capture does not look at the game signal); note the game's fps
   with the phone watching, native vs JPEG.

Targets are the table above. Pass: native goes on by default on Windows. Fail: the numbers go to Claude.

### Next steps (tasks)

1. [S] Done 8.12: napi / napi-derive / napi-build approved; the `windows` crate approved 8.12 15:04.
2. [M] 🟨 Code done (8.12), waiting for a measurement on the PC: Windows backend (DXGI duplication + D3D11 NV12 +
   Media Foundation hardware H.264), `node/src/win.rs`. Written without a Windows machine: type-checked against the
   real `windows` 0.62.2 API on Linux, Windows CI compiles it; never run yet. NVENC/AMF SDKs directly only if the
   Media Foundation numbers fall short.
3. [S] Done (code): CI + release build the addon for win32-x64 into `resources/native/`; the app keeps working when it is missing.
4. [M] Done (code, tested with a fake addon): native access units go into the live WebSocket. Waits for the real backend.
5. [M] Measure (table above), then decide default per platform; macOS and Linux backends after Windows.
6. [L] WebRTC transport, only if the WebSocket path is the bottleneck after native capture.
