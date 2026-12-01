# Research topic 1: Encrypted local-first…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

KesherAI#14 Research topic 1: Encrypted local-first…

## Executive Overview

A local-first AI workstation like **KesherAI**—spanning desktop (Electron/PC), mobile (iOS/Android), and companion wearables (watchOS/Wear OS)—syncs three distinct data shapes with sharply different consistency, payload, and power constraints:

1. **Chat histories & rich agent artifacts** (append-heavy message trees, streaming token edits, branching conversations): high concurrency, structured JSON/text merges.
2. **Settings, model profiles, API keys, and prompt templates** (low-frequency key-value records): strict schema validation, fast point lookups, secret isolation.
3. **Agent execution state & blobs** (tool-call logs, browser DOM snapshots, generated images/audio): large binary payloads plus append-only audit trails.

Relying on a cloud database breaks KesherAI's offline-first and privacy guarantees. Conversely, forcing a single sync primitive across all three shapes—and across full OS sockets (PC/phone) and severely power-restricted watch runtimes—creates either unbounded tombstones or broken mobile background sync.

---

## Competitor & Protocol Breakdown

### 1. CRDT State & Document Engines: Automerge, Yjs, and Loro

* **Automerge (`automerge/automerge`, `automerge-repo`, `automerge-repo-keyhive`)**
  * **Links:** [github.com/automerge/automerge](https://github.com/automerge/automerge) | [github.com/automerge/automerge-repo-keyhive](https://github.com/automerge/automerge-repo-keyhive) | [Automerge vs GenosDB Benchmarks (2026)](https://genosdb.com/automerge)
  * **What it does:** A Rust-core, WASM- and FFI-bindable JSON/Peritext CRDT that models every edit as a node in a hash-addressed DAG (similar to Git). Automerge 3.x uses columnar byte compression and Bloom-filter head exchanges so identical states transfer zero bytes. Its experimental `keyhive` layer adds capability-based group access control and end-to-end encrypted (E2EE) document storage so untrusted relays only forward ciphertext.
  * **Trade-offs:** Preserves full edit history and per-actor attribution natively, making conversation branching and time-travel trivial. However, retaining complete history inflates memory and disk size over long-lived documents, the WASM package is heavy (~45 MB unpacked in JS bundles), and `automerge-repo` / `keyhive` remain in alpha with shifting APIs.
* **Yjs (`yjs/yjs` and `yrs`)**
  * **Links:** [github.com/yjs/yjs](https://github.com/yjs/yjs) | [github.com/y-crdt/y-crdt](https://github.com/y-crdt/y-crdt) | [Velt CRDT Comparison (2026)](https://velt.dev/blog/crdt-implementation-guide-conflict-free-apps)
  * **What it does:** The most widely deployed sequence CRDT in production, optimized for real-time collaborative text (`Y.Text`, `Y.Map`, `Y.Array`) with state-vector delta sync (`{clientID -> clock}`) and an ephemeral awareness protocol for live cursors/streaming indicators. `yrs` provides a native Rust port.
  * **Trade-offs:** Ultra-fast and lightweight for streaming token updates and collaborative canvas/prompt editing, with no full-history bloat. However, Yjs lacks built-in E2EE, identity, or SQL querying—requiring an external storage and encryption wrapper—and its JS-first ecosystem leaves mobile/watch native integration heavier than pure Rust cores.
* **Loro (`loro-dev/loro`)**
  * **Links:** [github.com/loro-dev/loro](https://github.com/loro-dev/loro) | [CRDT Benchmarks Survey (2026)](https://www.irjmets.com/upload_newfiles/irjmets81100085093/paper_file/irjmets81100085093.pdf)
  * **What it does:** A high-performance Rust CRDT supporting rich text (Fugue/Peritext), movable trees, lists, and maps with shallow snapshots (pruning old history while preserving current state).
  * **Trade-offs:** Beats Automerge on raw speed and shallow snapshot compaction, but has a younger ecosystem and fewer battle-tested network adapters.

### 2. SQLite Replication & Local-First Engines: cr-sqlite, PowerSync, ElectricSQL, and Turso

* **cr-sqlite (`vlcn-io/cr-sqlite`)**
  * **Links:** [github.com/vlcn-io/cr-sqlite](https://github.com/vlcn-io/cr-sqlite) | [OpenHaven Protocol Analysis (Oct 2026)](https://openhaven.net/protocols/cr-sqlite/)
  * **What it does:** A loadable C/Rust SQLite extension (`crsql_as_crr`) that upgrades standard SQLite tables into Conflict-Free Replicated Relations (CRRs) using causal length and Lamport clocks per column, exposing `crsql_changes` virtual tables for peer-to-peer delta exchange without requiring a central server.
  * **Trade-offs:** Directly enables P2P relational sync across SQLite databases on desktop and mobile. However, `cr-sqlite` lacks built-in cryptographic signatures or access control (any peer able to write `crsql_changes` can inject rows), complicates schema migrations, and requires disciplined clock/tombstone management.
* **PowerSync (`powersync-ja/powersync-service`)**
  * **Links:** [powersync.com/blog/electricsql-vs-powersync](https://powersync.com/blog/electricsql-vs-powersync) | [Kanopy Labs Sync Comparison (2026)](https://kanopylabs.com/blog/electric-sql-vs-powersync-vs-livestore-local-first)
  * **What it does:** Streams changes from a central PostgreSQL WAL using declarative YAML sync rules into client-side SQLite databases (OPFS WASM on web/Electron, native SQLite on iOS/Android), staging client writes through a backend validation API.
  * **Trade-offs:** Production-hardened for mobile SQLite, but **fundamentally client-server** (requires Postgres + PowerSync service) and incompatible with KesherAI's "no cloud server" requirement.
* **ElectricSQL (`electric-sql/electric`) & Turso (`tursodatabase/turso`)**
  * **Links:** [github.com/electric-sql/electric](https://github.com/electric-sql/electric) | [turso.tech](https://turso.tech/) | [Smashing Magazine Local-First Architecture (2026)](https://www.smashingmagazine.com/2026/05/architecture-local-first-web-development/)
  * **What they do:** ElectricSQL replicates Postgres "shapes" via logical replication to client SQLite/PGlite stores; Turso provides embedded SQLite replicas with per-database encryption.
  * **Trade-offs:** Like PowerSync, both assume a cloud primary server for multi-device coordination rather than direct device-to-device P2P sync.

### 3. P2P Transport, NAT Traversal & Wearable Bridges: iroh, WebRTC, and WatchConnectivity

* **iroh (`n0-computer/iroh`)**
  * **Links:** [github.com/n0-computer/iroh](https://github.com/n0-computer/iroh) | [Iroh OpenHaven Profile (2026)](https://openhaven.net/protocols/iroh/) | [Delta Chat + Iroh Architecture](https://blog.feld.me/posts/2025/03/deltachat-is-actually-good-though/)
  * **What it does:** A Rust QUIC-based P2P networking library where peers dial each other by Ed25519 `EndpointId` (public key) rather than IP address. Combines mDNS LAN discovery, UDP hole-punching (~90% NAT traversal success), and stateless encrypted QUIC relays (`iroh-relay`) when symmetric NATs block direct paths. Ships composable protocols: `iroh-blobs` (BLAKE3 verified content-addressed streaming for images/audio/models) and `iroh-gossip` (ephemeral pub/sub).
  * **Trade-offs:** Much lighter than `libwebrtc` (no SDP signaling ceremony, no heavy media stack), native TLS 1.3 / QUIC multiplexed streams without head-of-line blocking, and self-hostable dumb relays that never see plaintext. On mobile, however, iOS/Android aggressively suspend background UDP sockets, and watchOS/Wear OS do not allow persistent background QUIC listeners.
* **WebRTC DataChannels (`webrtc-rs/webrtc` or browser `RTCPeerConnection`)**
  * **Links:** [github.com/webrtc-rs/webrtc](https://github.com/webrtc-rs/webrtc) | [Nectarlink Transport Plan (2026)](https://github.com/thtbee/nectarlink/blob/main/docs/PLAN.md)
  * **What it does:** Standardized ICE/STUN/TURN NAT traversal over SCTP-over-DTLS data channels, natively available in Chromium/Electron without native addons.
  * **Trade-offs:** Requires external signaling servers to exchange SDP offers/candidates, pulls in massive `libwebrtc` binaries on native mobile, and exhibits higher connection setup latency and battery overhead than QUIC.
* **Watch Bridges (`WatchConnectivity` on watchOS / Wear OS `DataClient` + `MessageClient`)**
  * **Links:** [Apple WatchConnectivity Docs / Shiny Wearables Guide](https://shinylib.net/client/wearables/) | [Cross-Platform Wearable CRDT Sync](https://github.com/dpa99c/cordova-plugin-wearable)
  * **What they do:** OS-managed Bluetooth LE / Wi-Fi / cloud-proxied transport between a paired phone and watch (`WCSession.transferUserInfo` / `updateApplicationContext` on iOS; Google Play Services `DataClient` on Android).
  * **Trade-offs:** Neither watchOS nor Wear OS permits arbitrary background QUIC/WebRTC daemons to stay awake. The phone must act as the **local gateway peer** that bridges iroh P2P sync with the watch over OS-scheduled BLE/Wi-Fi transfers.

---

## Comparison Matrix

| Stack / Layer | Cloud-Free P2P? | Offline & Merge Semantics | E2EE & Identity | Mobile & Watch Viability | Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Automerge 3 + Keyhive** | Yes | Full DAG history, rich JSON/text CRDT | Built-in capability E2EE (alpha) | Heavy RAM/WASM if full history loaded; good via Rust FFI | **Take** core/patterns for chat trees; avoid alpha `automerge-repo` |
| **Yjs / yrs** | Yes | Fast sequence/map CRDT, low overhead | Bring-your-own encryption | Fast in Rust (`yrs`), weak native relational queries | **Take** `yrs` or ephemeral awareness for live token streaming |
| **cr-sqlite** | Yes | Column-level LWW / causal CRR in SQLite | None (must wrap at transport/storage) | Native C/Rust SQLite extension on desktop/iOS/Android | **Take** for relational settings/metadata or hybrid tables |
| **PowerSync / ElectricSQL** | **No** (Postgres required) | Row/shape replication from server WAL | TLS to server; server sees plaintext | Excellent mobile SDKs, cloud-dependent | **Leave** (violates no-cloud-server constraint) |
| **iroh (QUIC + Blobs)** | Yes (relay-assisted NAT punch) | Multiplexed QUIC streams + BLAKE3 blobs | Mandatory TLS 1.3 via Ed25519 keys | Ideal for PC & phone; watch requires phone BLE bridge | **Take** as primary P2P transport & blob sync layer |
| **WebRTC DataChannels** | Needs signaling server | SCTP unordered/ordered messages | DTLS 1.3 | Heavy `libwebrtc` dependency, slower handshake | **Leave** (use only if pure-browser web client is added later) |

---

## What to Take and What to Leave

* **Take:**
  1. **`iroh` (`iroh` + `iroh-blobs` + `iroh-gossip`)** as the unified P2P transport layer: dial paired devices by Ed25519 `EndpointId`, discover peers instantly on LAN via mDNS, punch NATs over QUIC, and stream large multimodal attachments (images, audio, browser captures) via BLAKE3 content-addressed `iroh-blobs`.
  2. **Hybrid Storage & Merge Model in SQLite (`SQLCipher` at rest):**
     * Store **chat threads & branching message DAGs** as append-only signed CRDT operation logs (using `yrs` or `automerge` Rust core serialized into SQLite BLOBs with periodic state snapshots to cap memory).
     * Store **settings, agent state checkpoints, and tool audit logs** in relational SQLite tables synced via deterministic Hybrid Logical Clock (HLC) per-column Last-Writer-Wins (LWW) deltas (inspired by `cr-sqlite`, implemented cleanly in Rust over SQLite triggers/changelog tables so every delta is cryptographically signed).
  3. **Phone-as-Gateway Architecture for Watches:** Keep the watch thin—sync only the active conversation summary, quick prompts, and voice-note blobs between Phone and Watch via `WatchConnectivity` (iOS/watchOS) and `Wearable DataClient` (Android/Wear OS), letting the phone replicate with the PC over `iroh`.
  4. **Device-Group E2EE via MLS (Messaging Layer Security, RFC 9420) or Double-Ratchet/Envelope Keys:** Derive a shared Device Group Root Key during QR-code / SPAKE2 device pairing; wrap per-stream/per-blob symmetric keys (ChaCha20-Poly1305) so even an untrusted `iroh-relay` or paired-device compromise can be revoked cleanly.
* **Leave:**
  1. **PowerSync, ElectricSQL, and Turso Cloud** as core sync engines—they center around cloud Postgres/libSQL servers.
  2. **`automerge-repo` alpha networking & raw 45 MB JS WASM bundles**—run the Rust sync engine natively via N-API (`napi-rs`) in Electron and UniFFI on iOS/Android instead of shipping giant WASM blobs.
  3. **Direct QUIC/WebRTC on watchOS/Wear OS**—background socket termination and battery drain make direct P2P on watches unreliable.

---

## Concrete Implementation Plan for KesherAI

1. **Define the Unified Rust Sync Core (`kesher-sync-core`):**
   * Create a standalone Rust crate compiled via `napi-rs` for Electron (Windows/macOS/Linux) and `uniffi` for Swift (iOS/watchOS) and Kotlin (Android/Wear OS).
   * Back local persistence with SQLite + `SQLCipher` (keys stored in OS Keychain / Keystore / DPAPI).
2. **Implement QR / SPAKE2 Device Pairing & Key Management:**
   * Generate an Ed25519 `EndpointId` per device and an X25519 identity keypair.
   * Implement out-of-band pairing (QR code or 6-digit PAKE code on LAN) that exchanges `EndpointId`s and provisions a symmetric **Device Group Master Key** (with per-device subkeys for instant revocation).
3. **Build the Dual-Lane Replication Engine over `iroh`:**
   * **Control & Metadata Lane (QUIC Bi-directional Streams):** Exchange signed HLC-timestamped row deltas for `settings`, `mcp_servers`, `agent_runs`, and `conversation_index`, plus CRDT delta frames (`yrs` / `automerge`) for active chat message trees.
   * **Bulk Media & Artifact Lane (`iroh-blobs`):** Transfer generated images, audio recordings, PDFs, and browser DOM snapshots asynchronously by BLAKE3 hash, deduplicating across devices and resuming interrupted mobile transfers automatically.
   * **Live Presence & Streaming Lane (`iroh-gossip` / Ephemeral Datagrams):** Broadcast ephemeral typing/token-generation status when PC and phone are both online without writing intermediate tokens to the persistent CRDT log.
4. **Implement Compaction & Snapshot Checkpointing:**
   * Compact CRDT operation logs into signed state snapshots every 500 messages or 24 hours so mobile devices never replay unbounded edit history on cold start.
5. **Add the Phone-to-Watch Bridge (`WatchConnectivity` & `DataClient`):**
   * On iOS/Android, expose a lightweight FFI queue (`kesher_sync_watch_pull` / `kesher_sync_watch_push`) returning compact CBOR/JSON payloads (last 10 messages of pinned chats, voice-note audio files, and quick-action triggers).
   * Bridge those payloads through native Swift (`WCSession.updateApplicationContext` / `transferFile`) and Kotlin (`DataClient` / `ChannelClient`) so the watch stays synced offline and over BLE without running `iroh`.
6. **Deploy Optional Stateless `iroh-relay` & Self-Host Option:**
   * Use default public `iroh-relay` nodes for zero-config NAT fallback, while exposing a single relay URL setting in KesherAI so privacy-conscious users can point all devices to their own Docker relay container.

---

## Recommended Languages & Runtimes per Component

* **Core Sync Engine, Cryptography, CRDT Merge & `iroh` Transport:** **Rust** (`iroh`, `iroh-blobs`, `yrs` or `automerge`, `rusqlite` with `bundled-sqlcipher`, `chacha20poly1305`, `ed25519-dalek`). Single codebase guarantees identical conflict resolution and wire framing across desktop and mobile.
* **Desktop (Electron) Binding:** **Rust via `napi-rs` + TypeScript** — runs on a dedicated worker thread in Electron's main process, avoiding renderer IPC bottlenecks and WASM memory overhead.
* **Mobile (iOS & Android) Binding:** **Rust via Mozilla `UniFFI` + Swift / Kotlin** — generates idiomatic async Swift and Kotlin bindings directly over the shared Rust static library.
* **Wearable Companion (watchOS & Wear OS):** **Native Swift (`WatchConnectivity`, `CryptoKit`) and Kotlin (`Play Services Wearable DataClient`)** — communicates with the phone's local Rust store via OS-blessed low-energy channels, keeping watch binary size under 5 MB.

---

## Sources

1. **n0-computer/iroh** — QUIC + NAT Traversal P2P Networking in Rust: https://github.com/n0-computer/iroh
2. **OpenHaven Protocol Report: Iroh** (July 2026): https://openhaven.net/protocols/iroh/
3. **Delta Chat & Iroh P2P Architecture**: https://blog.feld.me/posts/2025/03/deltachat-is-actually-good-though/
4. **Automerge GitHub Repository**: https://github.com/automerge/automerge
5. **Automerge Keyhive E2EE & Capability Access Control**: https://github.com/automerge/automerge-repo-keyhive
6. **GenosDB vs Automerge Benchmarks: Memory, WASM Bundling and Sync Compared** (Sept 2026): https://genosdb.com/automerge
7. **Yjs vs Automerge vs GenosDB: CRDT Libraries Compared** (Sept 2026): https://genosdb.com/genosdb-collaborative-editing
8. **Taskade: History of CRDTs (2026) — Lamport to Yjs, Automerge, Peritext**: https://www.taskade.com/blog/crdt-history
9. **Velt: CRDT Implementation Guide & Yjs vs Automerge Comparison** (July 2026): https://velt.dev/blog/crdt-implementation-guide-conflict-free-apps
10. **vlcn-io/cr-sqlite GitHub Repository**: https://github.com/vlcn-io/cr-sqlite
11. **OpenHaven Protocol Report: cr-sqlite** (Oct 2026): https://openhaven.net/protocols/cr-sqlite/
12. **Kanopy Labs: Electric SQL vs PowerSync vs LiveStore — Local-First Sync** (May 2026): https://kanopylabs.com/blog/electric-sql-vs-powersync-vs-livestore-local-first
13. **PowerSync vs ElectricSQL Architectural Comparison**: https://powersync.com/blog/electricsql-vs-powersync
14. **Smashing Magazine: The Architecture of Local-First Web Development** (May 2026): https://www.smashingmagazine.com/2026/05/architecture-local-first-web-development/
15. **Turso Local-First SQLite & Embedded Replicas**: https://turso.tech/blog/local-first-cloud-connected-sqlite-with-turso-embedded-replicas
16. **XMTP `libxmtp` MLS + SQLCipher Security Model**: https://github.com/xmtp/libxmtp
17. **Shiny.NET Wearables Guide (`WatchConnectivity` & Android Data Layer)**: https://shinylib.net/client/wearables/
18. **Cross-Platform Wearable CRDT State Sync (`cordova-plugin-wearable`)**: https://github.com/dpa99c/cordova-plugin-wearable

Tasks:
- [S] Define the SQLite + SQLCipher schema and Hybrid Logical Clock (HLC) changelog tables in a new `kesher-sync-core` Rust crate.
- [M] Implement QR-code / SPAKE2 device pairing and Ed25519/ChaCha20-Poly1305 key management for trusted peer groups.
- [L] Build the dual-lane `iroh` sync engine (QUIC delta streams for settings/CRDT chat trees + `iroh-blobs` for multimodal attachments) with `napi-rs` (Electron) and `UniFFI` (iOS/Android) bindings.
- [M] Implement CRDT log compaction and periodic signed state snapshots to bound mobile cold-start memory and load time.
- [M] Build the native iOS `WatchConnectivity` and Android `Wearable DataClient` phone-to-watch bridge for compact chat and voice-note sync.

## Sources

- [n0-computer/iroh: QUIC + NAT Traversal P2P Networking in Rust](https://github.com/n0-computer/iroh)
- [OpenHaven Protocol Report: Iroh](https://openhaven.net/protocols/iroh/)
- [Delta Chat & Iroh P2P Architecture](https://blog.feld.me/posts/2025/03/deltachat-is-actually-good-though/)
- [Automerge GitHub Repository](https://github.com/automerge/automerge)
- [Automerge Keyhive E2EE & Capability Access Control](https://github.com/automerge/automerge-repo-keyhive)
- [Automerge vs GenosDB: The Price of Keeping Every Version](https://genosdb.com/automerge)
- [Yjs vs Automerge vs GenosDB: CRDT Libraries Compared](https://genosdb.com/genosdb-collaborative-editing)
- [History of CRDTs (2026): Lamport to Yjs, Automerge, Peritext](https://www.taskade.com/blog/crdt-history)
- [CRDT Implementation Guide: Build Conflict-Free Apps](https://velt.dev/blog/crdt-implementation-guide-conflict-free-apps)
- [vlcn-io/cr-sqlite GitHub Repository](https://github.com/vlcn-io/cr-sqlite)
- [OpenHaven Protocol Report: cr-sqlite](https://openhaven.net/protocols/cr-sqlite/)
- [Electric SQL vs PowerSync vs LiveStore: Local-First Sync 2026](https://kanopylabs.com/blog/electric-sql-vs-powersync-vs-livestore-local-first)
- [ElectricSQL (Legacy) Vs PowerSync](https://powersync.com/blog/electricsql-vs-powersync)
- [The Architecture Of Local-First Web Development](https://www.smashingmagazine.com/2026/05/architecture-local-first-web-development/)
- [Local-First SQLite, Cloud-Connected with Turso Embedded Replicas](https://turso.tech/blog/local-first-cloud-connected-sqlite-with-turso-embedded-replicas)
- [xmtp/libxmtp: MLS + SQLCipher Security Model](https://github.com/xmtp/libxmtp)
- [Wearables | Shiny.NET (WatchConnectivity & Data Layer)](https://shinylib.net/client/wearables/)
- [Cross-Platform Wearable State Sync (cordova-plugin-wearable)](https://github.com/dpa99c/cordova-plugin-wearable)

## Tasks

- S: Define the SQLite + SQLCipher schema and Hybrid Logical Clock (HLC) changelog tables in a new `kesher-sync-core` Rust crate. (done when: `cargo test` passes unit tests verifying deterministic HLC conflict resolution and SQLCipher encrypted storage in `kesher-sync-core`.)
- M: Implement QR-code / SPAKE2 device pairing and Ed25519/ChaCha20-Poly1305 key management for trusted peer groups. (done when: Two local peers complete QR/SPAKE2 pairing, exchange Ed25519 EndpointIds, and reject unauthenticated connections.)
- L: Build the dual-lane `iroh` sync engine (QUIC delta streams for settings/CRDT chat trees + `iroh-blobs` for multimodal attachments) with `napi-rs` (Electron) and `UniFFI` (iOS/Android) bindings. (done when: Electron desktop and iOS/Android test builds sync a 100-message chat thread and a 5 MB image offline-to-online over LAN and NAT relay without cloud servers.)
- M: Implement CRDT log compaction and periodic signed state snapshots to bound mobile cold-start memory and load time. (done when: A 10,000-message conversation compacts into a signed snapshot and loads in under 150 ms on mobile.)
- M: Build the native iOS `WatchConnectivity` and Android `Wearable DataClient` phone-to-watch bridge for compact chat and voice-note sync. (done when: A watchOS simulator and Wear OS emulator receive pinned chat updates and push voice notes through the paired phone app while offline from Wi-Fi.)

## Language and weight

Rust (`iroh`, `automerge` core, `sqlx`/SQLite, `mls-rs` or `chacha20poly1305`) compiled as a shared native library (`uniffi` for Swift/Kotlin on iOS/watchOS/Android/WearOS, `napi-rs` for Electron/Node.js) runs lightest and fastest on PC and mobile (~15–25 MB RSS, <50 ms QUIC hole-punch on LAN, zero GC pauses). Swift (`WatchConnectivity` + `CryptoKit`) and Kotlin (`Wearable DataClient` + `Keystore`) handle OS-gated watch relays where raw QUIC sockets are suspended by watchOS/WearOS power budgets. First benchmark to measure: cold-start sync convergence latency and battery drain across a 10,000-message thread between Electron desktop, iOS/Android phone, and companion watch over LAN and cellular NAT traversal.
