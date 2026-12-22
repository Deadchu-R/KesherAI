# What to research next (round 2, 2 Dec) — brief #46

Source: KesherAI round-2 research backlog (docs/research/r-20261202-04.md, r-20261202-87.md), topic #46, logged 2026-12-02.

# KesherAI#46: Local-First Sync Engines (PowerSync vs. ElectricSQL), Stable Internal Telemetry Amid Post-v1.42.0 OTel GenAI Churn, ThoughtWorks Build-Your-Own-Radar, and Pro Creative / Watch Companion APIs

### Executive Summary
Four decisions KesherAI needs before stage 2 of local-first sync, telemetry, radar-style build tracking, and companion surfaces:
1. **Sync engine**: PowerSync (SQLite-centric, sync-service + client SDK, good for local-first apps that already keep state in SQLite) vs. ElectricSQL (Postgres-centric, CRDT-backed "electric" sync with a hosted or self-hosted Electric service). For a desktop hub that already stores everything in SQLite files on the PC, PowerSync's SQLite-first model fits the existing storage without a second database engine; ElectricSQL fits if we ever want server-side Postgres truth. KesherAI's PC/phone/watch sync today is file/JSONL based with CRDT libraries (Yjs/Automerge) researched earlier (r-20261201-47), so the choice is about which engine owns the wire protocol and conflict resolution going forward.
2. **Telemetry**: OpenTelemetry's GenAI semantic conventions churned again after spec v1.42.0 (span names like `gen_ai.client.*`, attribute keys like `gen_ai.usage.*`, `gen_ai.system`, tool-call spans). The scaffold in `packages/core/src/telemetry.ts` isolates KesherAI's internal spans from that churn: only registered `kesher.internal.*` span names and an allowlisted attribute set under our own schema id (`kesher.internal/v1`), no OTel SDK dependency, so a spec bump cannot rename or reshape what we record.
3. **Build-your-own-radar**: ThoughtWorks' Technology Radar practice (build your own radar, publish themes/quadrants, blips with adoption rings) is the model for tracking which local-first sync, telemetry, and companion APIs we adopt, trial, assess, or hold — instead of one-off research docs.
4. **Creative/watch companion APIs**: the pro editors (image/video/audio/3D via ComfyUI, Unity/Unreal/Godot bridges) and the Wear OS / phone companion need a small, stable API surface (the `watch.command` / `companion.call` span names above) so a watch or phone can drive KesherAI without the chat.

---

### 1. PowerSync vs. ElectricSQL for KesherAI's PC ↔ phone ↔ watch sync

* **PowerSync**
  * What it is: a sync service plus client SDKs that keep a local SQLite database in sync with a backend (Postgres today; the client is SQLite-first and offline-first, with differential sync of changes).
  * What to take for KesherAI: the local store stays SQLite — the same engine KesherAI already uses on the PC (`usage-log`, task inbox, specs store) — so sync adds a wire layer, not a new database; offline-first matches the local-first vision; per-record sync lets phone/watch pull only their shard.
  * What to leave: the hosted sync service is a cloud dependency — for no-cloud P2P sync between the user's own devices we would self-host or use only the client-side conflict handling; watch (Wear OS) has no official SDK, so the watch would sync through the phone.
* **ElectricSQL**
  * What it is: Postgres-centric "electric" sync — the Electric service watches a Postgres database and streams CRDT-backed changes to local SQLite (ElectricSQL) clients, with shapes-based partial sync.
  * What to take for KesherAI: shapes give exactly the partial sync a phone/watch needs (only its rows), and Postgres as source of truth is battle-tested for the desktop hub's server side.
  * What to leave: it centers Postgres, which KesherAI's desktop does not run today; self-hosting Electric adds a server component to a product that is deliberately serverless on the user's LAN.
* **Recommendation for KesherAI**: keep SQLite as the local store on every device (PowerSync's client model) but adopt ElectricSQL's *shapes* idea for partial sync, and keep CRDTs (Yjs/Automerge, r-20261201-47) for the no-cloud P2P cases. Decide the wire schema (HLC timestamps, device pairing trust records, sharded state vectors) before picking an engine.

---

### 2. Post-v1.42.0 OTel GenAI conventions — and how KesherAI stays stable

* The OTel GenAI semantic conventions (span names `gen_ai.client.chat` / `gen_ai.client.tool_call`, attributes `gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.input_tokens/output_tokens`, `gen_ai.tool.name`, error types) changed repeatedly after spec v1.42.0 — names moved, attributes were renamed or marked experimental/opt-in, and new span kinds (agentic loops, tool calls as spans) appeared.
* Chasing that churn means our dashboards and alerts break on every spec bump. So KesherAI's internal telemetry adapter (`packages/core/src/telemetry.ts`) does **not** emit external-convention names at all:
  * span names come from a fixed registry under `kesher.internal.` (`chat.turn`, `agent.run`, `tool.call`, `provider.request`, `sync.event`, `watch.command`, `companion.call`);
  * attributes are an allowlist (`kesher.schema`, `kesher.component`, `kesher.operation`, `kesher.outcome`, `kesher.model`, `kesher.tool`, `kesher.duration_ms`) — external attributes like `gen_ai.usage.*` are dropped, never forwarded;
  * the schema id is ours (`kesher.internal/v1`), versioned by us;
  * no OTel SDK dependency: records are plain JSONL, best effort, no paths/prompts/keys.
* If we ever export to a real OTel collector, a thin mapper at the edge translates `kesher.internal.*` to whatever the current spec says — the internal side never changes.

---

### 3. ThoughtWorks build-your-own-radar for KesherAI's stack decisions

* ThoughtWorks publishes a Technology Radar (themes → quadrants → blips with rings: adopt / trial / assess / hold); teams are encouraged to **build their own radar** from the same idea.
* What to take for KesherAI: a small radar file in `docs/` (quadrants: sync & storage, telemetry & observability, on-device AI, companion devices; rings per blip) where every research brief (like this one) lands as a blip with its ring — so "what do we think of PowerSync / ElectricSQL / a given OTel convention / a watch API" is a living artifact, not 44 scattered docs.
* What to leave: the full quarterly-publication machinery; KesherAI's radar is internal, updated per research round.

---

### 4. Pro creative and watch companion APIs

* **Pro creative editors** (image/video/audio/3D): KesherAI already drives ComfyUI and the engines (Unity/Unreal/Godot) through internal tools; the research question is which of those tool surfaces should be exposed as a stable API so the phone app, the watch, or a plugin can call them without the chat (the `tool.call` / `provider.request` internal spans are the measurement point).
* **Watch / companion**: Wear OS companion (research #37, install via phone ADB) plus Wear OS Data Layer / MessageClient APIs for commands; the phone app is the relay to the PC. The companion API should be a small command set (approve, answer, run task, get status) — exactly the `watch.command` / `companion.call` span names.
* Security note: companion commands come over the paired-device channel with the same auth as remote access; no command may touch files outside granted folders.

---

### Language and weight

* **Telemetry adapter** (`packages/core/src/telemetry.ts`): plain TypeScript/Node in `packages/core` — zero dependencies, JSONL append, no OTel SDK, so it is the lightest possible runtime on every platform (Windows/macOS/Linux, CPU-only); measure first: bytes per span and append latency vs. the existing `usage-log.ts`.
* **Sync engine choice**: client-side SQLite sync logic in TypeScript (PC) and Kotlin (phone) / Swift (watch via phone relay) — keep the CRDT core in a tiny shared schema, not a heavy SDK, until a radar blip earns "adopt"; measure first: sync latency and conflict rate on 3 paired devices, not throughput.
* **Radar file**: a Markdown table in `docs/` — no runtime at all; measure whether it actually replaces re-reading research docs.
* **Companion APIs**: Kotlin (Wear OS Data Layer) on the watch/phone, TypeScript routes on the PC — native per platform; measure first: command round-trip latency watch→phone→PC.

---

## Sources

- OpenTelemetry GenAI semantic conventions (spec after v1.42.0): https://opentelemetry.io/docs/specs/semconv/gen-ai/
- PowerSync: https://powersync.com/ (client SDKs, SQLite-first sync service)
- ElectricSQL: https://electric-sql.com/ (Postgres-centric sync, shapes)
- ThoughtWorks Technology Radar / build your own radar: https://www.thoughtworks.com/radar
- KesherAI internal: docs/research/r-20261201-47.md (encrypted local-first P2P, CRDT wire schema), docs/research/gemini/gemini-2026-12-01-watch-install.md (#37 Wear OS install), packages/core/src/telemetry.ts (internal telemetry adapter)

## Tasks

- S: Land the internal telemetry adapter with the fixed `kesher.internal.*` registry and attribute allowlist, and add the OTel-edge mapper stub. (done when: `packages/core/src/telemetry.ts` exists with tests passing and no external span names accepted.)
- M: Log research brief #46 (this file) and add a `docs/RADAR.md` build-your-own-radar skeleton with the four quadrants above. (done when: the radar file lists PowerSync, ElectricSQL, post-v1.42.0 OTel GenAI, and companion APIs as blips with rings.)
- L: Decide the kesher-sync wire schema (HLC, pairing trust, sharded state vectors) and pick PowerSync-client vs. ElectricSQL-shapes for PC↔phone↔watch sync. (done when: the schema doc exists and a radar blip moves from assess to trial with a measured sync latency on 3 devices.)
