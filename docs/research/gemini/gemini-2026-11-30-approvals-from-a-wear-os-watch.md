# Approvals from a Wear OS watch for a…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-11-30.

# Approvals from a Wear OS Watch for a Desktop AI Agent: Notification Delivery, Security Controls, and Implementation Plan for KesherAI

## Executive Summary

When an autonomous desktop coding or OS agent pauses for human-in-the-loop (HITL) approval—such as running a destructive shell command, pushing to Git, spending API credits, or accessing sensitive files—pulling out a phone or walking back to a desk breaks flow. A **Wear OS smartwatch** provides a sub-3-second wrist-mounted approval surface, provided the system balances **frictionless one-tap ergonomics** against **anti-accidental-tap and anti-replay safety**.

Across Wear OS platform architecture and existing open-source/commercial ecosystems—**Bridged Android Notifications (`NotificationCompat.WearableExtender`)**, **Native Wear OS Apps (`Wearable Data Layer` / `Tiles` / `Complications`)**, **ntfy**, **Home Assistant Companion for Wear OS**, and **Duo Mobile / Okta Verify**—two clear implementation tiers exist:
1. **Zero-Install Tier (Bridged Android Actionable Notifications):** The desktop agent sends a high-priority notification to the KesherAI Android phone app, which posts an Android notification with `NotificationCompat.Action` buttons (`Approve`, `Deny`). Wear OS automatically bridges phone notifications to the watch with tap-to-execute action buttons—requiring **zero watch-side app installation**.
2. **Rich Native Tier (Wear OS Companion App + Data Layer + Tile):** A lightweight Wear OS app paired over Bluetooth/Wi-Fi via Google Play Services `MessageClient` / `DataClient` adds full multi-line command/diff scrolling, **tap-and-hold / two-step confirmation** for destructive commands, **wrist-lock enforcement** (`isDeviceLocked`), and a **Wear OS Tile** showing pending agent approvals.

---

## 1. Platform Mechanics & Competitor Breakdown

### 1.1 Android Bridged Notifications vs. Native Wear OS App (Google Wear OS Architecture)
- **Bridged Android Notifications (`NotificationCompat` + `WearableExtender`):**
  - Any Android notification posted on a paired phone automatically bridges to Wear OS unless `setLocalOnly(true)` is set (Android Developers: *Create a notification on Wear OS*, https://developer.android.com/training/wearables/notifications).
  - By adding up to three `NotificationCompat.Action` items and calling `.extend(NotificationCompat.WearableExtender().setHintDisplayActionInline(true))`, the watch renders prominent one-tap buttons directly inside the notification card without opening an app.
  - **Limitation:** Bridged notifications truncate long text (~400–500 characters), cannot run custom confirmation dialogs (a single tap immediately fires the `PendingIntent` `BroadcastReceiver` on the phone), and do not work if the phone is offline/disconnected unless the watch has direct Wi-Fi/LTE and a native app.
- **Native Wear OS App (Data Layer API, Tiles, Complications):**
  - **Data Layer (`MessageClient` & `DataClient`):** Provides bidirectional low-latency RPC (`sendMessage`) and synced state (`DataItem`) between the Android phone app and Wear OS watch over Bluetooth or cloud node sync (Android Developers: *Send and sync data on Wear OS*, https://developer.android.com/training/wearables/data/data-layer).
  - **Wear OS Tiles (`TileService`):** Swipeable glanceable cards next to the watch face that display active agent status and pending approval count, refreshing on demand via `TileService.getUpdater()` (Android Developers: *Get started with Tiles*, https://developer.android.com/training/wearables/tiles).
  - **Watch Face Complications (`ComplicationDataSourceService`):** Displays a live badge (e.g., `1 Pending` or agent state icon) directly on the user's watch face.
- **Source Links:**
  - Android Developers — Notifications on Wear OS: https://developer.android.com/training/wearables/notifications
  - Android Developers — Wear OS Data Layer API: https://developer.android.com/training/wearables/data/data-layer
  - Android Developers — Wear OS Tiles Overview: https://developer.android.com/training/wearables/tiles

### 1.2 ntfy (Open-Source Pub-Sub Notification Service)
- **How It Works:**
  - `ntfy` is an open-source HTTP-based pub-sub notification service with a native Android app supporting **UnifiedPush**, self-hosting, and **Action Buttons (`actions` JSON array)** (ntfy Official Website: https://ntfy.sh/; ntfy GitHub Repository: https://github.com/binwiederhier/ntfy).
- **Watch Integration & Approval Flow:**
  - A desktop script or agent sends an HTTP `POST` to a topic with `"actions": [{"action": "http", "label": "Approve", "url": "https://...", "method": "POST", "headers": {"Authorization": "Bearer <one-time-token>"}}]`.
  - When the `ntfy` Android app receives the message, it renders standard Android notification action buttons (`Approve` / `Deny`), which **Wear OS automatically bridges to the watch**. Tapping `Approve` on the watch triggers the phone's `ntfy` app to execute the signed HTTP callback directly to the desktop/relay endpoint (ntfy Android GitHub Repository: https://github.com/binwiederhier/ntfy-android).
- **Strengths & Gaps:**
  - *Strength:* Zero custom watch code required; works over self-hosted servers or local networks.
  - *Gap:* Single-tap execution has no accidental-tap guard (a wet sleeve or stray wrist bump can trigger an HTTP action), and payload length on the watch notification card is limited.
- **Source Links:**
  - ntfy Official Platform: https://ntfy.sh/
  - ntfy Server & CLI GitHub Repository: https://github.com/binwiederhier/ntfy
  - ntfy Android Client GitHub Repository: https://github.com/binwiederhier/ntfy-android

### 1.3 Home Assistant Companion for Wear OS
- **How It Works:**
  - Home Assistant provides both **actionable mobile notifications** (bridged to Wear OS with `URI` or `REPLY` actions) and a **dedicated open-source Wear OS app** built with Jetpack Compose for Wear OS (Home Assistant Companion Docs: *Wear OS*, https://companion.home-assistant.io/docs/wear-os/; *Actionable Notifications*, https://companion.home-assistant.io/docs/notifications/actionable-notifications/).
- **Safety & Watch UX Patterns:**
  - **Confirmation Prompts (`confirmation: true`):** In Home Assistant's Wear OS app and Tiles, sensitive entity toggles or script triggers display a **confirmation overlay (`Are you sure?` with checkmark/cross)** before firing the service call, preventing accidental wrist activations.
  - **Direct WebSocket / REST Fallback:** While initial configuration syncs from the phone via Wear OS Data Layer, the Wear OS app communicates directly with the Home Assistant server over Wi-Fi/LTE using a long-lived access token when the phone is out of Bluetooth range (Home Assistant Android GitHub Repository, https://github.com/home-assistant/android).
  - **Tiles & Shortcuts:** Users pin frequently used actions or status sensors to a Wear OS Tile for one-swipe access.
- **Source Links:**
  - Home Assistant Wear OS Documentation: https://companion.home-assistant.io/docs/wear-os/
  - Home Assistant Actionable Notifications: https://companion.home-assistant.io/docs/notifications/actionable-notifications/
  - Home Assistant Android & Wear OS GitHub Repository: https://github.com/home-assistant/android

### 1.4 Duo Mobile & Okta Verify (2FA / Push Approval Benchmarks)
- **How They Work:**
  - Both Duo Mobile and Okta Verify deliver push approvals to Wear OS via bridged actionable notifications (`Approve` / `Deny`) and companion watch views (Cisco Duo Documentation: https://duo.com/; Okta Help: *Okta Verify*, https://help.okta.com/).
- **Security Mechanisms:**
  - **Short TTL Timeouts (60–120 seconds):** Pending approval requests expire automatically on both server and watch if unanswered; late taps return an expired-request error instead of executing stale actions.
  - **Number Matching / Verified Push (Anti-Push-Fatigue):** For high-risk logins, the desktop screen displays a 2-digit or 3-digit verification code, and the watch/phone prompts the user to tap the matching number rather than a blind `Approve` button (Okta Help Center, https://help.okta.com/).
  - **Wrist Detection & Device Lock Enforcement:** Wear OS locks automatically when removed from the user's wrist (`KeyguardManager.isDeviceLocked`), ensuring an unattended watch sitting on a desk cannot approve desktop actions (Android Developers — KeyguardManager API, https://developer.android.com/reference/android/app/KeyguardManager).
- **Source Links:**
  - Cisco Duo Security Documentation: https://duo.com/
  - Okta Help Center: https://help.okta.com/
  - Android Developers — KeyguardManager API Reference: https://developer.android.com/reference/android/app/KeyguardManager

---

## 2. Comparative Summary Matrix

| Approach / System | Watch App Needed? | Offline / Wi-Fi Direct? | Multi-Line Command / Diff View | Accidental-Tap Protection | Single-Use & Timeout Safety |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Bridged Android Notification** | No (uses phone app) | No (requires phone BT/Cloud bridge) | Truncated (~450 chars) | Low (single tap fires immediately) | Enforced by phone/desktop backend |
| **ntfy HTTP Actions** | No (bridged via ntfy Android) | No (relies on phone `ntfy` client) | Truncated summary | Low (immediate HTTP POST on tap) | Supported via short-lived token URLs |
| **Home Assistant Wear OS** | Yes (Compose Wear app) | Yes (direct Wi-Fi/LTE to server) | Full scrollable card | High (`confirmation: true` dialog) | Server-side session & state validation |
| **Duo / Okta Verify** | Optional (bridged + watch UI) | Limited (via phone push relay) | Context metadata (IP/app/location) | High (number matching + wrist lock) | Strict 60–120 s TTL + single-use nonce |

---

## 3. What to Take and What to Leave for KesherAI

KesherAI is an **open-source, local-first AI application** running on desktop (Electron) and phone, with coding agents that execute terminal commands, edit files, and browse the web. Its watch approval system must support **instant zero-setup approvals on day one** while offering **high-security wrist controls** for destructive agent actions.

### What to Take
1. **Two-Tier Progressive Architecture (Bridged Notifications First + Native Wear OS Companion Second):**
   - **Tier A (Immediate, Zero-Watch-Install):** Use KesherAI's existing Android app to post `NotificationCompat` actionable notifications (`Approve`, `Deny`) with `WearableExtender` inline actions so *every* Wear OS user gets wrist approvals immediately without installing anything on their watch.
   - **Tier B (Native Wear OS Micro-App + Tile):** Build a lightweight Jetpack Compose for Wear OS module that intercepts notifications via `MessageClient` / `DataClient` when installed, providing full scrollable command/diff previews, hold-to-confirm buttons, and a `Pending Approvals` Tile.
2. **Risk-Tiered Approval UX (from Home Assistant & Duo/Okta):**
   - **Medium-Risk Actions** (e.g., `npm test`, `git commit`, reading external URL): Allow **one-tap `Approve` / `Deny`** directly on the watch.
   - **High-Risk / Destructive Actions** (e.g., `rm -rf`, `git push --force`, production deploy, credential access): Require **Tap-and-Hold (1.5 s progress ring)** in the Wear OS app or **2-digit code match** shown on the desktop agent prompt, preventing accidental sleeve/pocket taps and push fatigue.
3. **Cryptographic Single-Use Nonces, 120-Second TTL, and Wrist-Lock Check:**
   - Every approval request carries a random 128-bit `request_id`, a monotonic `nonce`, an HMAC-SHA256 signature tied to the paired device key, and a strict **120-second expiration (`expires_at`)** (defaulting to **Deny / Pause** on timeout).
   - Reject watch approvals if `KeyguardManager.isDeviceLocked` is true (watch off wrist).
4. **Local-First Transport with LAN-Direct + Relay Fallback (from Home Assistant & ntfy):**
   - When the phone/watch and PC share the same LAN/Tailscale network, deliver approval requests directly over local WebSocket/mDNS (`<50 ms` latency, zero cloud dependency). Fall back to FCM/UnifiedPush (or user-configured `ntfy` endpoint) when away from home.

### What to Leave
1. **Unauthenticated HTTP GET Action URLs:** Never encode approval actions as clickable `GET` links without single-use `POST` nonces and device-key signatures—link prefetchers or notification scanners could accidentally trigger approvals.
2. **Approving on Timeout:** Never auto-approve an expired watch prompt; timeout must always fail closed (`DENIED` / `PAUSED`).
3. **Heavy Always-On Background Polling on the Watch:** Polling the desktop PC every few seconds from Wear OS drains watch battery in hours. Keep the watch completely passive until woken by a bridged notification or a `MessageClient` push from the phone.
4. **Streaming Full Code Files to the Watch:** Only send a concise **structured summary** (`tool_name`, `command_preview` max 300 chars, `risk_level`, `files_affected_count`, and `2_digit_code` if high-risk).

---

## 4. Concrete Implementation Plan for KesherAI

1. **Step 1: Desktop Agent Approval Broker & Risk Classifier (`KesherAI Desktop`)**
   - Intercept tool executions in KesherAI's agent runtime that require human approval and classify them into three tiers:
     - `LOW` (auto-run per user policy)
     - `MEDIUM` (one-tap wrist approval: e.g., package installs, git commits, non-destructive shell commands)
     - `HIGH` (confirmed wrist approval: destructive shell commands, `git push`, secret/env file access, external API writes)
   - Generate a signed approval payload:
     ```json
     {
       "requestId": "req_9f8a2c",
       "agentName": "RepoCoder",
       "risk": "HIGH",
       "title": "Run shell command",
       "summary": "git push origin feat/auth-fix (3 files, +84/-12)",
       "challengeCode": "47",
       "issuedAt": 1796071200,
       "expiresAt": 1796071320,
       "nonce": "b7e1...94a2"
     }
     ```
   - Broadcast the payload to paired mobile clients over the existing LAN WebSocket / P2P tunnel (and optional UnifiedPush / `ntfy` webhook).

2. **Step 2: Android Companion Notification & Wear Bridge (`KesherAI Android`)**
   - Create a dedicated high-importance `NotificationChannel` (`agent_approvals`, `IMPORTANCE_HIGH`, vibration pattern `[0, 150, 80, 150]`).
   - Check via `CapabilityClient` (`getCapability("kesher_wear_app", FILTER_REACHABLE)`) whether the native Wear OS companion is currently reachable:
     - **If Native Watch App is NOT installed/reachable:** Post a `NotificationCompat` notification with `WearableExtender().setHintDisplayActionInline(true)` and two `NotificationCompat.Action` buttons (`Approve` for `MEDIUM` risk; `Open on Phone` + `Deny` for `HIGH` risk so destructive commands cannot be accidentally single-tapped from a bridged card).
     - **If Native Watch App IS reachable:** Send the full JSON payload via `Wearable.getMessageClient(context).sendMessage(nodeId, "/kesher/approval/new", payloadBytes)` and suppress duplicate bridged notifications via `setLocalOnly(true)`.
   - Implement a `BroadcastReceiver` / `WearableListenerService` on the phone that validates the response nonce and forwards the signed `{ requestId, decision: "APPROVE" | "DENY", nonce, signature }` back to the desktop PC.

3. **Step 3: Native Wear OS Companion Micro-App (`kesher-wear`)**
   - Build a minimal **Jetpack Compose for Wear OS** app (`minSdk = 30`, Wear OS 3+):
     - **Approval Screen (`ScalingLazyColumn`):** Displays agent badge, countdown timer ring (`120s -> 0s`), risk pill (`MEDIUM` amber / `HIGH` crimson), and full monospace scrollable command/diff summary.
     - **Safe Action Controls:**
       - For `MEDIUM` risk: Single-tap green `Approve` pill + `Deny` button.
       - For `HIGH` risk: Displays the `challengeCode` prompt (*"Verify code on PC: 47"*) + a **1.5-second press-and-hold `Hold to Approve` circular progress button** (using Compose `pointerInput` / Horologist confirmation components).
     - **Wrist-Lock Guard:** Check `KeyguardManager.isDeviceLocked`; if locked, require PIN/pattern unlock before exposing the approval screen.

4. **Step 4: Wear OS Tile & Watch Face Complication**
   - Implement `ApprovalTileService` (Wear OS Tiles / ProtoLayout) showing the count of pending desktop agent approvals, the latest agent action summary, and a tap target opening the approval screen directly.
   - Add a `SHORT_TEXT` / `RANGED_VALUE` watch face complication (`Kesher Agent`) showing `0` (idle) or `1!` (awaiting approval).

5. **Step 5: Desktop Verification, Replay Protection & Audit Log**
   - When the desktop Approval Broker receives `{ requestId, decision, nonce, signature }`:
     1. Verify HMAC/Ed25519 signature against the paired device's public key.
     2. Verify `now <= expiresAt` and `nonce` has not been used (mark `nonce` spent atomically in SQLite).
     3. Resume or abort the agent tool call and append the watch approval event (device ID, timestamp, risk tier, decision) to KesherAI's local audit log.

---

## 5. Recommended Languages & Runtimes by Component

- **Desktop Approval Broker & Cryptographic Verification (`KesherAI Desktop`):** **TypeScript (Node.js in Electron Main)** using Node's native `node:crypto` (Ed25519 / HMAC-SHA256) and SQLite (`better-sqlite3`) for atomic single-use nonce tracking. Zero extra dependencies; sub-2 ms verification.
- **Android Companion Bridge (`KesherAI Android`):** **Kotlin** using `androidx.core:core-ktx` (`NotificationCompat.WearableExtender`), `com.google.android.gms:play-services-wearable` (`MessageClient`, `CapabilityClient`), and existing WebSocket/UnifiedPush client.
- **Wear OS Companion App, Tile & Complication (`kesher-wear`):** **Kotlin** with **Jetpack Compose for Wear OS** (`androidx.wear.compose:compose-material3`), **Google Horologist** (`horologist-compose-layout`), and **androidx.wear.tiles** (ProtoLayout). Produces a lean ~4–6 MB APK with native rotary crown scrolling and haptic feedback.
- **Optional Self-Hosted Push Relay (when off-LAN):** **ntfy** (Go binary, self-hosted or public) or **UnifiedPush** distributor, keeping KesherAI 100% open-source and local-first without mandatory proprietary cloud relays.

---

## 6. Sources

1. **Android Developers — Create a notification on Wear OS (`NotificationCompat.WearableExtender` & bridged actions):** https://developer.android.com/training/wearables/notifications
2. **Android Developers — Send and sync data on Wear OS (`MessageClient`, `DataClient`, `CapabilityClient`):** https://developer.android.com/training/wearables/data/data-layer
3. **Android Developers — Get started with Tiles on Wear OS (`TileService` & ProtoLayout):** https://developer.android.com/training/wearables/tiles
4. **Android Developers — Expose data to watch face complications (`ComplicationDataSourceService`):** https://developer.android.com/training/wearables/watch-faces/complications
5. **Android Developers — Jetpack Compose for Wear OS:** https://developer.android.com/training/wearables/compose
6. **Google Horologist GitHub Repository (Wear OS UI & Confirmation Components):** https://github.com/google/horologist
7. **ntfy Official Website:** https://ntfy.sh/
8. **ntfy Server & CLI GitHub Repository (`binwiederhier/ntfy`):** https://github.com/binwiederhier/ntfy
9. **ntfy Android Client GitHub Repository (`binwiederhier/ntfy-android`):** https://github.com/binwiederhier/ntfy-android
10. **UnifiedPush Documentation — Open-Source Push Notifications for Android:** https://unifiedpush.org/
11. **Home Assistant Companion Documentation — Wear OS App & Tiles:** https://companion.home-assistant.io/docs/wear-os/
12. **Home Assistant Companion Documentation — Actionable Notifications & Confirmations:** https://companion.home-assistant.io/docs/notifications/actionable-notifications/
13. **Home Assistant Android & Wear OS GitHub Repository (`home-assistant/android`):** https://github.com/home-assistant/android
14. **Cisco Duo Security Platform:** https://duo.com/
15. **Okta Help Center — Okta Verify Push & Number Challenge:** https://help.okta.com/
16. **Android Developers — `KeyguardManager` API Reference:** https://developer.android.com/reference/android/app/KeyguardManager

Tasks:
- [M] Implement the Desktop Approval Broker in KesherAI (risk classifier `LOW`/`MEDIUM`/`HIGH`, Ed25519/HMAC challenge signing, 120 s TTL, and SQLite atomic single-use nonce store).
- [M] Add `NotificationCompat.WearableExtender` bridged actionable notifications and `CapabilityClient` watch routing to the KesherAI Android companion app.
- [L] Build the `kesher-wear` Jetpack Compose for Wear OS micro-app with `MessageClient` listener, scrollable command/diff preview, countdown timer, wrist-lock check, and 1.5 s tap-and-hold confirmation for `HIGH` risk actions.
- [S] Add a Wear OS `TileService` and watch face complication displaying pending desktop agent approval count and one-tap launch into the active prompt.
- [S] Add optional `ntfy` / UnifiedPush webhook delivery in KesherAI Desktop so watch approvals work seamlessly when phone and watch are off the local Wi-Fi network.

## Sources

- [Android Developers — Create a notification on Wear OS](https://developer.android.com/training/wearables/notifications)
- [Android Developers — Wear OS Data Layer API](https://developer.android.com/training/wearables/data/data-layer)
- [Android Developers — Get started with Tiles on Wear OS](https://developer.android.com/training/wearables/tiles)
- [Android Developers — Watch face complications](https://developer.android.com/training/wearables/watch-faces/complications)
- [Android Developers — Jetpack Compose for Wear OS](https://developer.android.com/training/wearables/compose)
- [Google Horologist GitHub Repository](https://github.com/google/horologist)
- [ntfy Official Website](https://ntfy.sh/)
- [ntfy GitHub Repository](https://github.com/binwiederhier/ntfy)
- [ntfy Android GitHub Repository](https://github.com/binwiederhier/ntfy-android)
- [UnifiedPush Documentation](https://unifiedpush.org/)
- [Home Assistant Companion Docs — Wear OS](https://companion.home-assistant.io/docs/wear-os/)
- [Home Assistant Companion Docs — Actionable Notifications](https://companion.home-assistant.io/docs/notifications/actionable-notifications/)
- [Home Assistant Android & Wear OS GitHub Repository](https://github.com/home-assistant/android)
- [Cisco Duo Security Platform](https://duo.com/)
- [Okta Help Center](https://help.okta.com/)
- [Android Developers — KeyguardManager API Reference](https://developer.android.com/reference/android/app/KeyguardManager)

## Tasks

- M: Implement the Desktop Approval Broker in KesherAI (risk classifier `LOW`/`MEDIUM`/`HIGH`, Ed25519/HMAC challenge signing, 120 s TTL, and SQLite atomic single-use nonce store). (done when: Desktop Approval Broker signs approval requests with a 120 s TTL, rejects expired or replayed nonces in SQLite, and logs decisions to the audit trail.)
- M: Add `NotificationCompat.WearableExtender` bridged actionable notifications and `CapabilityClient` watch routing to the KesherAI Android companion app. (done when: Android app bridges one-tap notifications to Wear OS when no watch app is installed and routes full payloads via `MessageClient` when `kesher-wear` is reachable.)
- L: Build the `kesher-wear` Jetpack Compose for Wear OS micro-app with `MessageClient` listener, scrollable command/diff preview, countdown timer, wrist-lock check, and 1.5 s tap-and-hold confirmation for `HIGH` risk actions. (done when: `kesher-wear` app renders pending agent prompts, enforces device unlock, requires 1.5 s hold-to-approve on `HIGH` risk actions, and returns signed decisions to desktop.)
- S: Add a Wear OS `TileService` and watch face complication displaying pending desktop agent approval count and one-tap launch into the active prompt. (done when: Wear OS Tile and watch face complication update on new approval requests and open the active prompt on tap.)
- S: Add optional `ntfy` / UnifiedPush webhook delivery in KesherAI Desktop so watch approvals work seamlessly when phone and watch are off the local Wi-Fi network. (done when: Approval requests reach the Android/Wear OS client over self-hosted `ntfy` or UnifiedPush when LAN WebSocket is unreachable.)

## Language and weight

- **Desktop Approval Broker & Cryptographic Signer (TypeScript/Node.js in Electron Main or Rust daemon):** Evaluates tool-call risk tiers (`safe` vs `elevated` vs `destructive`), generates short-lived HMAC/Ed25519 single-use approval challenges (`ttl: 120s`, `nonce`), and pushes notifications over LAN WebSocket/mDNS or self-hosted UnifiedPush/ntfy. Memory footprint: <10 MB; challenge generation & verification latency: <2 ms. Measure end-to-end desktop-to-watch notification delivery latency first.
- **Android Companion Bridge Service (Kotlin on Android):** Receives high-priority push/WebSocket payloads from the desktop PC, posts `NotificationCompat.MessagingStyle` / `BigTextStyle` notifications with `WearableExtender` (`setHintDisplayActionInline(true)`, `addAction` for Approve / Deny / Inspect), and forwards Data Layer `MessageClient` RPCs to a dedicated Wear OS app when installed. Memory footprint: ~15–25 MB; zero battery drain when idle via FCM/UnifiedPush or foreground LAN socket. Measure wake-from-doze latency first.
- **Native Wear OS Companion Micro-App & Tile (Kotlin + Jetpack Compose for Wear OS + Horologist):** Optional standalone/companion Wear OS app using `Wearable.getMessageClient()` / `DataClient` and `TileService` (ProtoLayout) for instant wrist review of multi-line shell commands/diffs, wrist-detection check (`KeyguardManager.isDeviceLocked`), and tap-and-hold confirmation for destructive commands. APK size: ~4–6 MB; cold launch: <400 ms. Measure Tile refresh and `MessageClient` round-trip latency first.
