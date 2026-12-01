# algorithms

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#31: Core Algorithms & Data Structures for a Local-First AI App

### Executive Summary
A local-first AI desktop + phone companion (with Research Library RAG, cross-device sync, local LLM inference, and disk/file indexing) depends on four algorithmic pillars: **Hybrid Sparse+Dense Retrieval (BM25 + Quantized HNSW + RRF)**, **Deterministic Conflict-Free Sync (Hybrid Logical Clocks + CRDTs)**, **Memory-Bounded KV Cache & Token Scheduling**, and **Fast Content-Defined Deduplication & Prefix Trees**.

---

### 1. What Competitors & Leading Engines Do (Take vs. Leave)

1. **Hybrid Retrieval: BM25 + HNSW + Reciprocal Rank Fusion (RRF)**
   * **What Leading Systems Do:** [XERJ Hybrid Search Benchmarks (Nov 2026)](https://xerj.org/science/hybrid-vs-vector-vs-semantic-search), [Redis Iris 2026 Guide](https://redis.io/blog/vector-search-database-news-2026-guide/), and [Erathos Vector DB Comparison (Sep 2026)](https://www.erathos.com/en/blog/best-vector-databases-for-ai-data-in-2026) demonstrate that pure dense vector search misses exact identifiers, Hebrew morphological roots, and file names, whereas pure BM25 misses paraphrases. Fusing both lists via **Reciprocal Rank Fusion** ($\text{score}(d) = \sum \frac{1}{k + \text{rank}_i(d)}$, $k=60$) consistently beats either method alone on BEIR benchmarks without requiring score normalization.
   * **What to Take:** Pair **SQLite FTS5 (BM25)** with an embedded **HNSW index using Int8/Binary Scalar Quantization** (cutting RAM footprint by 4x–32x with >96% recall) inside a single local SQLite file, merged via RRF + lightweight cross-encoder reranking.
   * **What to Leave:** Standalone client-server vector databases (Milvus, Qdrant server, Pinecone) that burn idle RAM/Docker overhead on a user's PC.

2. **Cross-Device Sync & Conflict Resolution: CRDTs vs. HLC + Transactional Outbox**
   * **What Leading Systems Do:** [Smashing Magazine Local-First Architecture (May 2026)](https://www.smashingmagazine.com/2026/05/architecture-local-first-web-development/), [Kanopy Labs Mobile Sync Guide (May 2026)](https://kanopylabs.com/blog/local-first-sync-engines-for-mobile-apps), and [Thrive IT Offline-First Blueprint (Nov 2026)](https://thriveitbd.com/insights/offline-first-mobile-desktop-app-sync-architecture) contrast **CRDTs** (Yjs / Automerge: RGA arrays, OR-Sets, LWW-Registers) against **SQLite WAL + Hybrid Logical Clocks (HLC) + Idempotent Mutation Outboxes**.
   * **What to Take:** Use a **hybrid two-tier sync algorithm**:
     1. **HLC + Idempotent Row Outbox** in SQLite for structured state (Task Inbox, Travel items, Research metadata, Model configs)—simple, tiny storage overhead, and immune to wall-clock drift between PC and phone.
     2. **Automerge / Yjs CRDTs** strictly for collaborative/multi-device rich-text notes and code editor buffers where concurrent character-level edits occur offline.
   * **What to Leave:** Operational Transformation (OT), which requires a central coordination server and breaks during offline mobile disconnects, and naive wall-clock Last-Write-Wins (LWW) on complex nested records.

3. **LLM Inference & Memory Algorithms: Paged/Quantized KV Cache & Prefix Caching**
   * **What Leading Systems Do:** Modern `llama.cpp` and `vLLM` engines apply **FlashAttention** (tiled SRAM softmax avoiding $O(N^2)$ HBM materialization), **Q8_0 KV-Cache Quantization** (halving context VRAM on 24GB GPUs), and **Radix-Tree Prompt Prefix Caching** (reusing shared system prompts and Research Library context across turns).
   * **What to Take:** Maintain an explicit **Radix Prefix Cache** per active model slot so multi-turn coding agents and repeated Research Library queries skip redundant prefill computation, plus greedy/knapsack **VRAM Fit Packing** (`weights + Q8_0_KV + mmproj <= free_vram`).
   * **What to Leave:** Naive full-context re-prefill on every agent step and unquantized F16 KV caches for 64K+ context windows on 24GB GPUs.

4. **PC Disk Manager & File Indexing: Content-Defined Chunking & Parallel Arena Tree Walk**
   * **What Leading Systems Do:** Modern Rust disk/backup tools use **FastCDC (Content-Defined Chunking)** with rolling hashes (Gear/Rabin) to detect duplicate files regardless of boundary shifts, and **lock-free work-stealing directory traversal (`jwalk` / Rayon)** with bottom-up subtree size aggregation.
   * **What to Take:** Parallel work-stealing filesystem walk (`jwalk`) computing bottom-up folder sizes in < 1.5s for 1M files, paired with FastCDC + BLAKE3 hashing on large files (> 1MB) to surface exact duplicate media/models in PC Health/Disk Manager.
   * **What to Leave:** Single-threaded recursive `fs::read_dir` and full-file SHA-256 hashing of tiny files.

---

### 2. Concrete Algorithmic Plan for KesherAI
1. **Build Single-File Hybrid RAG Engine:** Combine SQLite FTS5 (with Hebrew/English tokenization) + `sqlite-vec` / `usearch` Int8 HNSW index, fused with Reciprocal Rank Fusion ($k=60$).
2. **Implement HLC + Outbox Sync Protocol:** Add `(hlc_timestamp, device_id, op_id)` columns to synced SQLite tables for deterministic, idempotent PC <-> Phone delta replay over LAN/Tailscale, reserving Automerge/Yjs CRDTs for the Editor buffer.
3. **Wire Radix Prefix Caching & VRAM Knapsack Estimator:** Configure `llama-server` slot affinity by system-prompt prefix hash and run an exact byte-budget check before loading any model/context pair.
4. **Add Parallel Disk Analyzer & FastCDC Deduplicator:** Build a Rust background scanner using `jwalk` + BLAKE3 partial-header + FastCDC chunking for the PC Health/Disk Manager module.

---

### 3. Language & Runtime per Component
* **Search, CRDT & Disk Algorithms:** **Rust** (`usearch`, `rusqlite` with FTS5, `automerge`, `jwalk`, `blake3`) — zero-copy memory safety, SIMD vector distance kernels, and multi-core Rayon work-stealing without GC stalls.
* **LLM Kernels & KV Cache:** **C++ / CUDA (`llama.cpp`)** — native FlashAttention, `Q8_0` KV quantization, and prompt prefix caching on RTX 3090.
* **UI Virtualization & Client Query Caching:** **TypeScript** — virtualized windowing (`@tanstack/virtual`) for rendering 100K+ disk entries or long chat logs at 60fps.

## Sources

- [XERJ — Hybrid search vs vector search 2026: which to use for RAG, agents](https://xerj.org/science/hybrid-vs-vector-vs-semantic-search)
- [Redis — Vector Search Database: News & 2026 Guide](https://redis.io/blog/vector-search-database-news-2026-guide/)
- [Erathos — Best Vector Databases for AI Data in 2026, Compared](https://www.erathos.com/en/blog/best-vector-databases-for-ai-data-in-2026)
- [Smashing Magazine — The Architecture Of Local-First Web Development (2026)](https://www.smashingmagazine.com/2026/05/architecture-local-first-web-development/)
- [Kanopy Labs — Local-First Sync Engines for Mobile Apps: The 2026 CTO Guide](https://kanopylabs.com/blog/local-first-sync-engines-for-mobile-apps)
- [Thrive IT — Offline-First App Architecture & Sync Engines for Field Ops (2026)](https://thriveitbd.com/insights/offline-first-mobile-desktop-app-sync-architecture)

## Tasks

- M: Implement single-file SQLite FTS5 + Int8 HNSW hybrid search with Reciprocal Rank Fusion (k=60). (done when: Hybrid FTS5 + Int8 HNSW RRF search returns top-10 Hebrew and English research chunks in < 15ms on 50K docs.)
- L: Implement Hybrid Logical Clock (HLC) + idempotent SQLite WAL mutation outbox for PC-to-phone sync, plus Automerge CRDT for editor documents. (done when: Offline edits made simultaneously on PC and phone converge deterministically upon reconnect with zero lost rows.)
- M: Build parallel work-stealing directory scanner (jwalk) and FastCDC + BLAKE3 duplicate detector in Rust. (done when: Disk scanner indexes 500K files and flags duplicate models/media in under 2 seconds without UI stutter.)

## Language and weight

Vector & Hybrid Search Engine: Rust (`usearch` / `sqlite-vec` + SQLite FTS5 BM25) or C++ (`llama.cpp`) — SIMD-accelerated HNSW + scalar quantization uses ~1/4th the RAM of float32 vectors and searches 100K chunks in < 3ms on CPU; measure recall@10 and p95 query latency (< 15ms). Sync & Conflict Resolution: Rust (`automerge` or custom SQLite WAL + HLC outbox) — deterministic CRDT merge in < 2ms with zero cloud server dependency; measure sync delta payload size and merge latency across PC and phone.
