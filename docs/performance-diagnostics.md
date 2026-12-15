# Performance diagnostics

- **Frame time.** Add `?frame-hud=1` before the URL's hash (or `&frame-hud=1` if it already has a query string), then reload the app page. The HUD and renderer console report p50, p95, and p99 in milliseconds every 120 frame intervals. Hide and show the page to start a fresh batch.
- **IPC size.** Start the desktop app with `KESHER_IPC_LOG=1`. Check `logs/main.log` in the app data directory for `[ipc]` warnings. Each warning gives the operation, direction, and V8 serialized byte count when the payload exceeds 65,536 bytes. This covers renderer IPC and the separate server bridge.
- **Idle CPU.** Start the desktop app with `KESHER_IDLE_CPU_WATCH=1`. Let startup settle, then leave the session without keyboard or mouse input for 90 seconds. Check `logs/main.log` for `[idle-cpu] PASS` or `FAIL`. Each sample sums CPU time across the processes reported by Electron over about 30 seconds. The limit is strictly below 0.5% of one logical core. The watchdog skips intervals with recent input or a changed process set.

For an idle baseline, leave the frame HUD and IPC logger disabled so their work stays out of the measurement.
