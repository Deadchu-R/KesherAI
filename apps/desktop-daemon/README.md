# KesherAI desktop daemon (Mode B, LAN hybrid)

The phone agent (Gemini Nano on Android) drives the PC over the home network. This crate is the daemon's protocol
core; `packages/shared/src/desktop-bridge.ts` is the same protocol for the phone, the web app and the server.

| Part | Rust | TypeScript |
| --- | --- | --- |
| QR pairing URI, certificate pinning | `src/pairing.rs` | `pairingUri`, `parsePairingUri`, `fingerprintMatches` |
| UI tree pruning | `src/prune.rs` | `pruneUiTree` |
| AG-UI events (SSE frame / WebSocket message) | `src/agui.rs` | `encodeSse`, `parseAgUiEvent` |
| Server-side approval interrupts | `src/approval.rs` | `ApprovalGate` |

`cargo test` here needs no downloads (no dependencies).

## Flow

1. **Pair.** The daemon makes a self-signed certificate and shows a QR:
   `kesher-daemon://pair?v=1&h=<lan ip>&p=<port>&fp=<sha256 of its cert>&c=<one-time code>&e=<expiry ms>`.
   The phone pins `fp`, connects over TLS with its own client certificate and sends `c` once. The daemon then pins the
   phone's certificate; the code cannot be used again, and it expires (default 2 minutes).
2. **Connect (mTLS).** Every later connection must show the pinned client certificate; the phone refuses any server
   certificate whose SHA-256 is not `fp`. No CA, no passwords.
3. **Stream.** `GET /agui/events` (SSE) or `GET /agui/ws` (WebSocket) carries AG-UI events: `RUN_STARTED`,
   `STATE_SNAPSHOT` with the pruned UI Automation tree, `RUN_FINISHED`, `RUN_ERROR`.
4. **Act.** The phone sends an action (`click`, `scroll`, `type`, `key`, `launch`). The daemon asks its own
   `ApprovalGate`: clicks and scrolls run; typing, key presses and starting apps end the run with
   `RUN_FINISHED { outcome: "interrupt", interrupt: { id, reason: "approval", action, expiresAt } }`.
   The user answers on the PC or the phone; the daemon runs the action only after `resolve(id, true)`, once, before it
   expires. The gate lives on the daemon, so a phone that skips the dialog cannot make it run anything.

## Still to do

- The listener binary (rustls for mTLS, tungstenite for the WebSocket) and the Windows UI Automation reader that fills
  `UiNode`. They go in a separate crate so this one stays dependency-free.
- The QR on screen (the desktop app can draw it from `pairingUri`).
