# Research topic 1: Encrypted local-first…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

KesherAI#14 Research topic 1: Encrypted local-first…

## Executive Overview

To synchronize chats, user settings, attachments, and autonomous agent state across a desktop PC (Electron/Tauri), smartphone (iOS/Android), and smartwatch (watchOS/Wear OS) **without a central cloud database**, KesherAI must decouple **convergent state reconciliation** (how concurrent offline edits merge), **encrypted at-rest persistence** (how SQLite stores keys and ciphertext), and **authenticated peer-to-peer transport** (how devices discover each other behind NATs and stream deltas).

Evaluating the current ecosystem reveals a sharp split between **cloud-anchored SQLite sync engines** (PowerSync, ElectricSQL), **in-process SQLite CRDT extensions** (cr-sqlite), **document-oriented Rust/WASM CRDTs** (Automerge, Yjs/Yrs, Loro), and **modern NAT-traversing P2P transports** (iroh QUIC vs. WebRTC).

---

## What Each Competitor Does

### 1. Document & Tree CRDT Libraries

*   **Automerge (`automerge` / `automerge-repo` / `samod`)**
    *   **Architecture:** JSON-like document CRDT written in Rust (`automerge-rs`) with WebAssembly bindings, backed by the **Hexane** columnar storage engine (v1 landed in July 2026, delivering 2–9× faster save/load and iteration speeds) and Peritext rich-text merging ([Automerge July 2026 Blog](https://automerge.org/blog/2026-july/), [Taskade CRDT History](https://www.taskade.com/blog/crdt-history)).
    *   **Sync & Networking:** `automerge-repo` ([Automerge Repo Docs](https://automerge.org/blog/automerge-repo/)) provides pluggable storage and network adapters, while `alexjg/samod` ([GitHub: alexjg/samod](https://github.com/alexjg/samod)) is a sans-IO Rust implementation interoperable with JS `automerge-repo` and `iroh` ([n0-computer/iroh-examples](https://github.com/n0-computer/iroh-examples)).
    *   **Trade-offs:** Preserves the complete cryptographic change DAG (time travel, branching, attribution), but keeps full document history in memory during sync and ships a ~45 MB unpacked WASM bundle if used from JS ([GenosDB Comparison](https://genosdb.com/automerge)).

*   **Yjs & Yrs (`yjs` / `y-crdt` / `y-sweet`)**
    *   **Architecture:** High-throughput sequence/map/text CRDT using the YATA algorithm in JavaScript (`yjs`, [GitHub: yjs/yjs](https://github.com/yjs/yjs)) and native Rust (`yrs` / `yffi` / `ywasm`, [GitHub: y-crdt/y-crdt](https://github.com/y-crdt/y-crdt)), plus `y-octo` by AFFiNE.
    *   **Sync & Persistence:** Uses compact state-vector exchanges and V2 binary update encoding, paired with SQLite persistence providers (`y-op-sqlite` for mobile, `SwiftYrs` SQLiteProvider, [GitHub: siuying/SwiftYrs](https://github.com/siuying/SwiftYrs)) and `y-webrtc` or `y-sweet` ([NPM: @y/y](https://www.npmjs.com/package/@y/y)).
    *   **Trade-offs:** Smallest runtime memory footprint (~2× raw data size) and aggressive tombstone garbage collection, but lacks built-in full history auditing and uses 53-bit integer client IDs that require care to prevent collisions across ephemeral device instances ([Kerkour CRDT Notes](https://kerkour.com/crdt-end-to-end-encryption-research-notes), [IRJMETS CRDT Benchmark](https://www.irjmets.com/upload_newfiles/irjmets81100085093/paper_file/irjmets81100085093.pdf)).

*   **Loro (`loro-crdt`)**
    *   **Architecture:** Rust-native CRDT supporting rich text (Fugue + Peritext), movable trees, lists, and maps with shallow snapshots and fast replay ([Wal.sh Local-First Research](https://wal.sh/research/local-first)).
    *   **Trade-offs:** Fastest raw Rust execution in benchmarks, though its WASM bundle is heavy and its networking/persistence adapter ecosystem is younger than Yjs or Automerge ([IRJMETS CRDT Benchmark](https://www.irjmets.com/upload_newfiles/irjmets81100085093/paper_file/irjmets81100085093.pdf)).

### 2. SQLite Replication & Extensions

*   **cr-sqlite (`vlcn-io/cr-sqlite`)**
    *   **Architecture:** A loadable C/Rust extension for SQLite and libSQL that upgrades standard relational tables into Conflict-Free Replicated Relations (CRRs) via `SELECT crsql_as_crr('table')` and exposes delta patches through a virtual `crsql_changes` table ([GitHub: vlcn-io/cr-sqlite](https://github.com/vlcn-io/cr-sqlite), [OpenHaven Protocol Profile](https://openhaven.net/protocols/cr-sqlite/)).
    *   **Trade-offs:** Zero impedance mismatch with SQL queries and joins, and transport-agnostic (patches are plain rows). However, inserts into CRRs are ~2.5× slower than vanilla SQLite, schema migrations require explicit `crsql_begin_alter` wrappers, and mobile dynamic extension loading on iOS requires static linking.

*   **PowerSync (`powersync-js` / Kotlin / Swift SDKs)**
    *   **Architecture:** A sync engine streaming changes from a central PostgreSQL/MongoDB/MySQL WAL into client-side SQLite databases via declarative YAML Sync Rules ([Kanopy Labs Comparison](https://kanopylabs.com/blog/electric-sql-vs-powersync-vs-livestore-local-first), [PowerSync Docs](https://powersync.com/blog/electricsql-electric-next-vs-powersync)).
    *   **Trade-offs:** Production-grade mobile SQLite SDKs (Swift, Kotlin, React Native, Flutter), but fundamentally **client-server**—it requires a central backend database and sync service, violating KesherAI's cloud-free P2P requirement.

*   **ElectricSQL (`electric-next`)**
    *   **Architecture:** Streams read-only partial replicas ("Shapes") from PostgreSQL logical replication over HTTP ([PowerSync vs ElectricSQL](https://powersync.com/blog/electricsql-electric-next-vs-powersync)).
    *   **Trade-offs:** Dropped built-in client SQLite write-sync in `electric-next` in favor of Postgres-centric HTTP shape streaming, and relies on a central Postgres server.

### 3. P2P Transport & NAT Traversal

*   **iroh (`n0-computer/iroh`)**
    *   **Architecture:** Rust-native P2P networking library built on **QUIC + TLS 1.3** (`noq`). Devices dial each other by **Ed25519 public key (`EndpointId`)** rather than IP address, using DNS/Pkarr discovery, local mDNS on LAN, automatic UDP hole punching (~90% direct success), and stateless encrypted relays as fallback ([iroh Official Site](https://www.iroh.computer/), [GitHub: n0-computer/iroh](https://github.com/n0-computer/iroh), [iroh FAQ](https://docs.iroh.computer/about/faq)).
    *   **Ecosystem:** Includes `iroh-blobs` (BLAKE3 verified streaming for images/audio/video), `iroh-gossip` (ephemeral pubsub announcements), and proven production integrations with `samod`/Automerge and Tauri desktop/mobile apps ([outlmd/outl RFC #38](https://github.com/outlmd/outl/issues/38), [outl sync docs](https://github.com/outlmd/outl/blob/main/docs/sync.md)).

*   **WebRTC DataChannels (`webrtc-rs` / `libwebrtc`)**
    *   **Architecture:** Browser-standard P2P framework combining ICE, STUN, TURN, DTLS, and SCTP over UDP ([Lightyear QUIC vs WebRTC](https://lightyear.ai/tips/quic-versus-webrtc)).
    *   **Trade-offs:** Mandatory if syncing directly with an unprivileged web browser tab without a native helper, but requires custom signaling servers for SDP/ICE exchange, lacks native QUIC stream prioritization/multipath handover, and has heavy binary/battery overhead on mobile.

---

## Comparative Matrix

| Dimension | Automerge (`samod`) | Yjs / `yrs` | `cr-sqlite` | PowerSync / Electric | `iroh` (QUIC) | WebRTC DataChannels |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Role** | Document CRDT | Document/Text CRDT | Relational SQLite CRDT | Cloud-to-SQLite Sync | P2P Transport | P2P Transport |
| **Cloud Server Needed?** | No (P2P capable) | No (P2P capable) | No (P2P capable) | **Yes** (Central Postgres) | No (Stateless relay fallback) | Signaling + STUN/TURN |
| **Native Rust Core** | Yes (`automerge-rs`) | Yes (`yrs`) | C + Rust | Server in Elixir/JS | Yes (`iroh` 1.0) | `webrtc-rs` / C++ |
| **Memory & History** | High (full DAG in RAM) | Low (GC tombstones) | Low (row-level clocks) | Low (SQLite tables) | Low (~5–12 MB RSS) | Medium-High (`libwebrtc`) |
| **Rich Text / Streaming** | Peritext (excellent) | YATA (excellent) | Column LWW only | Row LWW | Multiplexed QUIC streams | SCTP channels |
| **WatchOS / Wear OS Fit** | Heavy for watch | Good (`SwiftYrs` / Kotlin) | C extension on watch | Overkill / cloud-bound | Too heavy for BLE watch | Unsupported on watchOS |

---

## What to Take and What to Leave

### What to Take
1.  **Take `iroh` (`iroh` + `iroh-blobs` + `iroh-gossip`) as the primary PC ↔ Phone P2P transport:** Dialing by Ed25519 `EndpointId` gives KesherAI mutual TLS 1.3 authentication, zero-config LAN discovery via mDNS, UDP hole punching across NATs, and multiplexed QUIC streams without running a cloud database or writing an SDP signaling server ([outlmd/outl sync.md](https://github.com/outlmd/outl/blob/main/docs/sync.md)).
2.  **Take a Hybrid Storage Model (`yrs` / `automerge` for collaborative text & agent transcripts + SQLite with `SQLCipher` / `SQLite3MultipleCiphers` for indexed local queries):** Store encrypted local SQLite databases on PC and phone (`SQLCipher` AES-256 or `Turso`/`SQLite3MultipleCiphers` ChaCha20-Poly1305/AEGIS, [Turso Encryption Guide](https://turso.tech/blog/sqlite-encryption-what-developers-actually-use)), using a Rust CRDT engine (`yrs` or `automerge-rs` with Hexane) to merge concurrent chat branches, settings, and agent state logs, while projecting materialized rows into SQLite for fast full-text search (FTS5).
3.  **Take OS-native Wearable Bridges (`WatchConnectivity` on watchOS, `DataClient`/`ChannelClient` on Wear OS):** Follow the architecture used by local-first wearable apps ([AviatorWatch Privacy](https://aviatorwatch.app/privacy.html), [CosmicLearn Wear OS ChannelClient](https://www.cosmiclearn.com/wearos/channel-client-streams.php)): pair the watch strictly to its companion phone over Bluetooth LE, keeping payloads under the 65.5 KB `WCSession` dictionary limit for settings/recent chat summaries and using file/channel transfers for larger delta snapshots.

### What to Leave
1.  **Leave PowerSync and ElectricSQL:** Both assume a centralized server-side PostgreSQL instance as the source of truth, contradicting KesherAI's strict no-cloud-server P2P design.
2.  **Leave WebRTC as the primary native transport:** Avoid `libwebrtc` SDP/ICE signaling complexity between desktop and mobile; reserve WebRTC only if a pure-browser client without the KesherAI desktop/mobile binary is ever added.
3.  **Leave raw `cr-sqlite` dynamic extensions on iOS/watchOS:** Dynamic extension loading is restricted on Apple mobile platforms, and row-level LWW alone cannot cleanly merge concurrent token streams or rich text edits in chat prompts and agent scratchpads.
4.  **Leave full-history retention on watch devices:** Watches must store only a bounded window (e.g., last 20 threads + settings) rather than the full CRDT operation log.

---

## Concrete Plan for KesherAI

1.  **Define Device Identity & Pairing Cryptographic Root (`kesher-sync-core`):**
    *   Generate an Ed25519 keypair per device stored in the OS Keychain (macOS/iOS), Android Keystore, or Windows DPAPI/Credential Manager.
    *   Derive a workspace root symmetric key (32-byte ChaCha20-Poly1305 master key) during one-time QR-code / numeric-code device pairing. Exchange `iroh` `EndpointId`s and store the peer allowlist in an encrypted local `peers` table; reject any QUIC handshake whose TLS peer public key is not in the allowlist.
2.  **Encrypt Local Persistence at Rest (`kesher-storage`):**
    *   Configure SQLite with `SQLCipher` (or `SQLite3MultipleCiphers` using ChaCha20-Poly1305 for fast ARM mobile execution without AES hardware-acceleration variance), keeping keys strictly in memory ([Turso Native Encryption](https://turso.tech/blog/introducing-fast-native-encryption-in-turso-database)).
    *   Partition local tables into: (a) `crdt_ops` (append-only encrypted binary CRDT updates), (b) `materialized_messages` & `fts_messages` (for instant UI rendering and FTS5 search), and (c) `blob_manifest` (content-addressed BLAKE3 hashes for generated images, audio, and video).
3.  **Implement Partitioned CRDT Document Shards (`kesher-crdt`):**
    *   Do not put all user data into one monolithic CRDT document (which degrades sync latency past ~50,000 ops). Shard documents by boundary:
        *   `settings.crdt`: LWW-Map for model configs, API keys (encrypted), and MCP server policies.
        *   `thread-<uuid>.crdt`: Per-conversation CRDT holding message tree (`YArray`/`Automerge List`), streaming assistant response (`YText`/`Automerge Text`), and agent tool-call state machine (`LWWRegister` keyed by `(HLC_timestamp, device_id)`).
        *   `agent-memory.crdt`: Observed-Remove Set (`OR-Set`) for user facts/preferences so deletions propagate deterministically without resurrection.
4.  **Wire `iroh` QUIC Sync & `iroh-blobs` Media Transfer (`kesher-net`):**
    *   Run an `iroh::Endpoint` in a background Tokio runtime on PC (Electron/Tauri Rust core) and mobile (foreground service / active app lifecycle).
    *   Use `iroh-gossip` on a workspace-derived topic for instant LAN/WAN presence notifications (`"thread-<uuid> at HLC <ts>"`), and open dedicated bidirectional QUIC streams (`ALPN: b"kesher/sync/1"`) to exchange state vectors and stream missing CRDT deltas.
    *   Transfer binary media (generated images, voice notes, video clips) out-of-band over `iroh-blobs` (`ALPN: b"kesher/blobs/1"`), verifying BLAKE3 hashes before writing to local encrypted storage.
5.  **Build the Phone-to-Watch BLE Delta Proxy (`kesher-watch-bridge`):**
    *   Keep the watch off `iroh` QUIC to preserve battery. Instead, have the phone maintain a lightweight "Watch View" projection (settings + latest 20 threads, truncated text, no raw media blobs).
    *   On watchOS, serialize compact `yrs`/binary deltas (< 60 KB) over `WCSession.transferUserInfo` / `sendMessage`; on Wear OS, use `DataClient` for small deltas and `ChannelClient` for initial state snapshots.
6.  **Add Compaction, HLC Clock-Skew Guard, and Conflict Tests:**
    *   Reject incoming ops whose Hybrid Logical Clock (HLC) exceeds local wall-clock time by more than 24 hours so a misconfigured device clock cannot permanently win LWW registers ([outl sync.md](https://github.com/outlmd/outl/blob/main/docs/sync.md)).
    *   Compact CRDT tombstones into periodic snapshots once all paired devices acknowledge a causal watermark (`min_acked_hlc`).

---

## Language & Runtime Suitability per Component

| Component | Recommended Language & Runtime | Rationale |
| :--- | :--- | :--- |
| **CRDT Core & HLC Engine** | **Rust** (`yrs` or `automerge-rs` + Hexane) | Compiles cleanly to desktop (`napi-rs` / Tauri), iOS (`UniFFI` XCFramework), Android (`UniFFI` JNI), and watchOS static libs with zero GC pauses and deterministic memory usage. |
| **P2P Transport & Blob Sync** | **Rust** (`iroh`, `iroh-blobs`, `iroh-gossip` on `tokio`) | `iroh` is Rust-first; running it natively avoids WebRTC C++ bloat and shares the exact same Tokio executor and Ed25519 keys as the CRDT core. |
| **Encrypted Local Database** | **C / Rust** (`rusqlite` + `SQLCipher` / `SQLite3MultipleCiphers`) | Page-level AEAD encryption runs in native code at near-raw SQLite speeds (~6–14% overhead) with zero JS bridge serialization bottlenecks. |
| **Desktop UI & Extension Host** | **TypeScript** (Electron / Tauri webview) | Subscribes to reactive state diffs emitted from the Rust core over IPC/N-API; never touches raw sockets or crypto keys directly. |
| **Watch Companion Sync** | **Swift** (watchOS) & **Kotlin** (Wear OS) + Rust FFI | Native OS watch frameworks (`WatchConnectivity`, Wear `DataClient`) are mandatory for background BLE wakeups; they pass opaque binary delta buffers directly to the Rust FFI merge function. |

---

## Named Public Sources
1.  **Automerge July 2026 Update (Hexane v1 Engine):** https://automerge.org/blog/2026-july/
2.  **Automerge vs GenosDB Architecture & Package Analysis (2026):** https://genosdb.com/automerge
3.  **Automerge-Repo Toolkit Documentation:** https://automerge.org/blog/automerge-repo/
4.  **automerge-repo-rs (Rust Implementation):** https://github.com/automerge/automerge-repo-rs
5.  **samod (Sans-IO Rust Automerge-Repo by Alex Good):** https://github.com/alexjg/samod
6.  **Yjs Official Repository & Providers:** https://github.com/yjs/yjs
7.  **y-crdt / yrs (Rust Port of Yjs & FFI Bindings):** https://github.com/y-crdt/y-crdt
8.  **SwiftYrs (Swift + SQLite Provider for Yrs):** https://github.com/siuying/SwiftYrs
9.  **cr-sqlite (Convergent Replicated SQLite Extension):** https://github.com/vlcn-io/cr-sqlite
10. **OpenHaven Protocol Analysis: cr-sqlite (2026):** https://openhaven.net/protocols/cr-sqlite/
11. **Kanopy Labs: ElectricSQL vs PowerSync vs LiveStore (2026):** https://kanopylabs.com/blog/electric-sql-vs-powersync-vs-livestore-local-first
12. **PowerSync vs ElectricSQL Architectural Comparison:** https://powersync.com/blog/electricsql-electric-next-vs-powersync
13. **iroh Official Documentation & FAQ (QUIC + NAT Traversal):** https://docs.iroh.computer/about/faq
14. **n0-computer/iroh GitHub Repository:** https://github.com/n0-computer/iroh
15. **n0-computer/iroh-examples (iroh-automerge-repo & Tauri):** https://github.com/n0-computer/iroh-examples
16. **outl P2P Sync Architecture over iroh (RFC #38 & sync.md):** https://github.com/outlmd/outl/blob/main/docs/sync.md
17. **Lightyear.ai: Comparing QUIC and WebRTC:** https://lightyear.ai/tips/quic-versus-webrtc
18. **Turso Blog: SQLite Encryption Landscape & Native Page AEAD (2026):** https://turso.tech/blog/sqlite-encryption-what-developers-actually-use
19. **Kerkour: Notes on Building CRDT-Based Local-First E2E Encrypted Systems:** https://kerkour.com/crdt-end-to-end-encryption-research-notes
20. **CosmicLearn: Wear OS ChannelClient & BLE Stream Transfers:** https://www.cosmiclearn.com/wearos/channel-client-streams.php

Tasks:
- [S] Define the `kesher-sync-core` wire schema (protobuf/postcard) for HLC timestamps, device pairing trust records, and sharded CRDT state vectors.
- [M] Implement `kesher-storage` in Rust wrapping `rusqlite` + `SQLCipher`/`SQLite3MultipleCiphers` with OS Keychain/Keystore key provisioning and FTS5 materialized views.
- [L] Build the `kesher-net` P2P sync engine using `iroh`, `iroh-gossip`, and `iroh-blobs` with mutual Ed25519 allowlist authentication and LAN mDNS discovery.
- [M] Create FFI bindings (`napi-rs` for Electron/Node and `UniFFI` for iOS/Android) exposing reactive state subscriptions and delta ingestion to UI layers.
- [M] Implement the phone-to-watch BLE proxy (`WatchConnectivity` in Swift and Wear OS `DataClient`/`ChannelClient` in Kotlin) syncing a bounded 20-thread projection.

## Sources

- [This Month in Automerge: July '26 (Hexane v1)](https://automerge.org/blog/2026-july/)
- [Automerge vs GenosDB: The Price of Keeping Every Version](https://genosdb.com/automerge)
- [A batteries-included toolkit for building local-first apps - Automerge Repo](https://automerge.org/blog/automerge-repo/)
- [GitHub - automerge/automerge-repo-rs](https://github.com/automerge/automerge-repo-rs)
- [GitHub - alexjg/samod](https://github.com/alexjg/samod)
- [GitHub - yjs/yjs: Shared data types for building collaborative software](https://github.com/yjs/yjs)
- [GitHub - y-crdt/y-crdt: Rust port of Yjs](https://github.com/y-crdt/y-crdt)
- [GitHub - siuying/SwiftYrs: Swift binding for Yjs with SQLiteProvider](https://github.com/siuying/SwiftYrs)
- [GitHub - vlcn-io/cr-sqlite: Convergent, Replicated SQLite](https://github.com/vlcn-io/cr-sqlite)
- [OpenHaven Protocol Profile: cr-sqlite](https://openhaven.net/protocols/cr-sqlite/)
- [Electric SQL vs PowerSync vs LiveStore: Local-First Sync 2026](https://kanopylabs.com/blog/electric-sql-vs-powersync-vs-livestore-local-first)
- [ElectricSQL electric-next Vs PowerSync](https://powersync.com/blog/electricsql-electric-next-vs-powersync)
- [FAQ - iroh docs](https://docs.iroh.computer/about/faq)
- [GitHub - n0-computer/iroh: QUIC + NAT Traversal](https://github.com/n0-computer/iroh)
- [GitHub - n0-computer/iroh-examples](https://github.com/n0-computer/iroh-examples)
- [outl/docs/sync.md - P2P sync transport via iroh](https://github.com/outlmd/outl/blob/main/docs/sync.md)
- [Comparing QUIC and WebRTC for Enterprise Networks - Lightyear.ai](https://lightyear.ai/tips/quic-versus-webrtc)
- [SQLite Doesn't Come With Encryption. Here's What Developers Actually Use - Turso](https://turso.tech/blog/sqlite-encryption-what-developers-actually-use)
- [Notes on building CRDT-based local-first and end-to-end encrypted systems - Kerkour](https://kerkour.com/crdt-end-to-end-encryption-research-notes)
- [Wear OS Transferring Large Files via ChannelClient - CosmicLearn](https://www.cosmiclearn.com/wearos/channel-client-streams.php)

## Tasks

- S: Define the kesher-sync-core wire schema for HLC timestamps, device pairing trust records, and sharded CRDT state vectors. (done when: Protobuf/postcard schema compiles in Rust with unit tests verifying round-trip serialization of HLC clocks, peer allowlist records, and sharded CRDT state vectors.)
- M: Implement kesher-storage in Rust wrapping rusqlite + SQLCipher/SQLite3MultipleCiphers with OS Keychain/Keystore key provisioning and FTS5 materialized views. (done when: Integration tests pass for opening an encrypted SQLite DB with key from OS keychain, writing CRDT ops, and querying FTS5 materialized messages.)
- L: Build the kesher-net P2P sync engine using iroh, iroh-gossip, and iroh-blobs with mutual Ed25519 allowlist authentication and LAN mDNS discovery. (done when: Two peers behind separate NATs discover each other by EndpointId, authenticate via Ed25519 allowlist, and sync a multi-message thread plus a 5 MB image blob without a central server.)
- M: Create FFI bindings (napi-rs for desktop and UniFFI for iOS/Android) exposing reactive state subscriptions and delta ingestion to UI layers. (done when: Desktop Electron/Tauri process and iOS/Android test harnesses subscribe to thread updates and apply remote deltas via native bindings without memory leaks.)
- M: Implement the phone-to-watch BLE proxy (WatchConnectivity in Swift and Wear OS DataClient/ChannelClient in Kotlin) syncing a bounded 20-thread projection. (done when: watchOS simulator and Wear OS emulator receive a bounded 20-thread state delta over WatchConnectivity/DataClient under 64 KB and merge offline watch replies back to the phone.)

## Language and weight

- **Core CRDT + Sync State Machine (`automerge-rs` / `loro` / custom HLC-SQLite CRR engine)**: **Rust** compiled to native static libraries (`cdylib`/`staticlib`) via `uniffi` / `flutter_rust_bridge` (iOS/Android/watchOS/Wear OS) and Node-API (`napi-rs`) or sidecar binary for Electron desktop. Rust eliminates the 45 MB WASM package overhead and gives hardware-accelerated SHA-256/AEAD and deterministic sub-millisecond delta generation.
- **P2P QUIC Transport & NAT Traversal (`iroh`)**: **Rust** (`iroh` + `iroh-blobs` + `iroh-gossip` on `tokio`). Runs in-process in a background thread on desktop and inside the native foreground/background sync service on mobile, consuming ~5–12 MB RSS and avoiding WebRTC SDP/ICE signaling complexity.
- **Encrypted Local Storage (`SQLCipher` / `SQLite3MultipleCiphers`)**: **C/Rust FFI** (`rusqlite` bundled with `SQLCipher` AES-256-CBC or `ChaCha20-Poly1305` via `SQLite3MultipleCiphers`). Page-level encryption adds ~6–14% I/O overhead while keeping keys strictly in OS Keychain / Keystore / Secure Enclave.
- **Watch Companion Bridge (`WatchConnectivity` / Wear OS `DataClient` & `ChannelClient`)**: **Swift** (watchOS) and **Kotlin** (Wear OS) thin native adapters calling into the shared Rust core via C-FFI/UniFFI. Watches should not run full QUIC sockets continuously; instead, they exchange compact binary CRDT deltas (< 64 KB) over Bluetooth LE via the phone proxy.
- **What to measure first**: (1) Cold-start memory footprint and delta-merge latency on a 10,000-message chat history; (2) NAT hole-punch success rate and relay fallback latency across cellular-to-home-Wi-Fi; (3) watchOS/Wear OS BLE delta transfer battery drain per 100 sync events.
