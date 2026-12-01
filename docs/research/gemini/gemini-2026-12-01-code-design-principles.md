# code design principles

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#32: Code Design Principles for a Modular Local-First AI App

### Executive Summary
Because KesherAI combines **9 rich user modules**, **autonomous coding/research agents**, **local LLM process orchestration**, and **desktop + mobile clients**, unprincipled coupling will quickly create an unmaintainable monolith. The codebase should follow a **Modular Monolith with Hexagonal (Ports & Adapters) Architecture**, **Local-First Single-Source-of-Truth State**, **Capability-Based Security Boundaries**, and **Schema-First Tool/UI Contracts**.

---

### 1. Core Architectural & Code Design Principles (Take vs. Leave)

1. **Modular Monolith + Hexagonal (Ports & Adapters) Core**
   * **What Leading Systems Do:** Modern Tauri v2 + Rust applications ([Rustify Tauri v2 Guide, 2026](https://rustify.rs/articles/rust-tauri-v2-desktop-app-tutorial-2026), [Deska Architecture, 2026](https://deska.dev/blog/electron-vs-tauri-2026)) isolate pure business logic and domain traits inside core Rust crates while keeping OS WebViews, SQLite storage, HTTP/OpenAI model providers, and mobile relays as replaceable adapters.
   * **What to Take:** Organize the backend as a **Cargo Workspace of vertical domain crates** (`kesher-chat`, `kesher-agents`, `kesher-library`, `kesher-sys`, `kesher-models`, `kesher-sync`) communicating only through typed trait interfaces (`ModelProvider`, `StoragePort`, `SyncTransport`, `SystemProbe`). Every feature works identically in headless CLI/test mode, desktop Tauri, and mobile FFI.
   * **What to Leave:** Microservice sprawl (separate local daemons/containers per feature) or business logic trapped inside React hooks and `#[tauri::command]` handlers.

2. **Local-First Reactive State ("Database as the UI Bus")**
   * **What Leading Systems Do:** [Smashing Magazine Local-First Architecture (2026)](https://www.smashingmagazine.com/2026/05/architecture-local-first-web-development/) and [Thrive IT Offline-First Architecture (2026)](https://thriveitbd.com/insights/offline-first-mobile-desktop-app-sync-architecture) enforce unidirectional data flow: UI components never mutate optimistic in-memory copies directly; they dispatch commands to local SQLite (WAL mode), and reactive queries push changes to both inline chat cards and full-page views simultaneously.
   * **What to Take:** Treat **local SQLite (WAL mode)** as the single source of truth. When an agent updates a task or travel item in the background, a Tauri event notifies subscribed frontend stores so the inline chat card and full-page view update in lockstep.
   * **What to Leave:** Dual state synchronization bugs between Zustand/Redux caches and backend persistence.

3. **Schema-First Contracts & Parse-Don't-Validate**
   * **What Leading Systems Do:** Structured tool-calling and Generative UI frameworks ([Big Human, 2026](https://www.bighuman.com/blog/generative-ui)) rely on single-source schemas (JSON Schema / Zod / Rust `serde` + `schemars`) to generate LLM tool definitions, validate model outputs, type-check IPC bridges, and hydrate UI widgets.
   * **What to Take:** Define every domain entity and agent tool payload once in Rust (`serde` + `schemars` / `ts-rs`) to auto-generate TypeScript types and LLM JSON Schemas. Reject malformed LLM tool calls at the boundary with structured self-correction feedback.
   * **What to Leave:** Hand-maintained duplicate TypeScript interfaces and Rust structs that drift out of sync.

4. **Principle of Least Privilege & Explicit Approval Gates**
   * **What Leading Systems Do:** Tauri v2's capability permission model ([Rustify, 2026](https://rustify.rs/articles/rust-tauri-v2-desktop-app-tutorial-2026)) and bounded agent frameworks ([Msty Studio, 2026](https://msty.ai/)) separate read-only context gathering from mutating/destructive actions.
   * **What to Take:** Tag every internal tool with a risk tier (`ReadOnly`, `LocalWrite`, `SystemExec`, `NetworkExternal`). `ReadOnly` tools run autonomously; `SystemExec` (shell commands, killing processes, deleting disk files, remote control macros) pauses execution and emits an inline **Task Inbox Approval Card** requiring explicit user confirmation.
   * **What to Leave:** Unrestricted shell/filesystem execution by local LLMs (which are prone to prompt injection from fetched web pages in the built-in browser).

5. **Non-Blocking Async Boundaries & Graceful Degradation**
   * **What Leading Systems Do:** Production Rust + Tauri apps move all disk, network, and inference I/O onto Tokio worker threads (`async #[tauri::command]`) and isolate optional plugins so a failing external tool never crashes the host UI.
   * **What to Take:** Strict cancellation tokens (`CancellationToken`) on every streaming generation, web scrape, and disk scan; structured error enums (`thiserror`) mapped to user-friendly, bilingual recovery actions in the UI.
   * **What to Leave:** Synchronous blocking calls on the UI/IPC thread or `.unwrap()` panics in library code.

---

### 2. Concrete Code Design Plan for KesherAI
1. **Restructure into Cargo Domain Workspace + Typed TS Bindings:** Split backend logic into isolated domain crates (`kesher-domain`, `kesher-storage`, `kesher-runtime`, `kesher-ipc`) and auto-export TypeScript definitions via `ts-rs` or `specta`.
2. **Implement Risk-Tiered Tool Registry:** Annotate all agent tools with capability tiers (`ReadOnly` vs. `ApprovalRequired`) and route mutating actions through a unified approval state machine in SQLite.
3. **Unify Inline & Page Subscriptions via Reactive Queries:** Build a lightweight SQLite table-change event emitter in Rust that invalidates matching TanStack Query keys on the frontend so inline chat cards and full pages stay 100% synchronized.
4. **Enforce Architectural Fitness Checks in CI:** Add `cargo clippy --deny warnings`, dependency-direction checks (preventing domain crates from importing Tauri UI crates), and zero-`any` TypeScript strict checks.

---

### 3. Language & Runtime per Component
* **Domain Core, Tool Registry & Storage Adapters:** **Rust** — algebraic data types (`enum`), exhaustive pattern matching, trait-based Ports & Adapters, and compile-time thread safety eliminate entire classes of concurrency bugs in multi-agent workflows.
* **IPC Type Generation & Frontend State:** **TypeScript (strict) + `ts-rs` / `tauri-specta` + TanStack Query** — end-to-end compile-time type safety from SQLite row -> Rust command -> React inline/page component.

## Sources

- [Rustify — Tauri v2 Tutorial 2026: Build a Rust Desktop App Step by Step](https://rustify.rs/articles/rust-tauri-v2-desktop-app-tutorial-2026)
- [Deska — Electron vs Tauri in 2026: The Desktop App Decision](https://deska.dev/blog/electron-vs-tauri-2026)
- [Smashing Magazine — The Architecture Of Local-First Web Development (2026)](https://www.smashingmagazine.com/2026/05/architecture-local-first-web-development/)
- [Thrive IT — Offline-First App Architecture & Sync Engines for Field Ops (2026)](https://thriveitbd.com/insights/offline-first-mobile-desktop-app-sync-architecture)
- [Big Human — Generative UI: Designing AI-Native Interfaces & Chat UX (2026)](https://www.bighuman.com/blog/generative-ui)
- [Msty — Private AI Workspace & Bounded Agents](https://msty.ai/)

## Tasks

- M: Refactor backend into a Hexagonal Rust workspace with tauri-specta/ts-rs end-to-end type generation. (done when: Cargo workspace compiles with kesher-core free of Tauri/UI dependencies and auto-generates valid TypeScript bindings.)
- M: Implement risk-tiered tool capability registry (ReadOnly vs ApprovalRequired) with CancellationToken support. (done when: Any SystemExec or destructive file/remote tool pauses and persists a pending approval state in SQLite until confirmed.)
- S: Build SQLite WAL table-change event broadcaster wired to frontend reactive query invalidation. (done when: Mutating a task or travel item inside a chat card immediately updates the open full-page view without manual refresh.)

## Language and weight

Core Domain & Hexagonal Ports/Adapters: Rust workspace crates (`kesher-core`, `kesher-sync`, `kesher-models`, `kesher-sys`) — compiles to native desktop daemon and mobile FFI with zero GC overhead (~15MB core binary); measure cross-crate compile times and IPC command latency (< 1ms). UI & Plugin Host: TypeScript strict mode with Zod/JSON-Schema boundary contracts — guarantees runtime-validated tool payloads between LLM agents, Rust backend, and inline React widgets; measure bundle size (< 1.5MB gzipped).
