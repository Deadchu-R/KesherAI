# Research topic 5: Unified local-first…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#18 Research topic 5: Unified local-first hybrid memory and cross-modal RAG (chats, codebases, visited browser pages, and audio transcripts) using SQLite FTS5 + `sqlite-vec` vs. LanceDB on desktop and phone.

## 1. Executive Summary & Cross-Modal Workload Profile

KesherAI captures four distinct local data streams across desktop and phone:
1. **Chat & Agent Turns:** High-frequency small appends, temporal filters (`last week`, `in project X`), and conversational follow-ups.
2. **Codebases & Project Files:** Exact symbol/identifier lookups (`vram_broker`, error codes, file paths) where lexical BM25 precision is mandatory alongside semantic code search.
3. **Visited Browser Pages:** Deduplicated URL/title/cleaned-DOM snapshots with high write churn and domain/date filtering.
4. **Audio Transcripts:** Timestamped speaker segments from meetings or voice conversations requiring temporal window joins (`what did we decide in yesterday's call?`).

A local-first memory store for KesherAI must satisfy four constraints: **true hybrid search** (exact lexical match + dense semantic similarity), **ACID transactional integrity** across metadata, keyword index, and vectors, **fast pre-filtered queries** (filtering by modality, workspace, or timestamp before/during search), and **cross-platform portability** across Electron desktop (Windows/macOS/Linux) and Android/iOS mobile apps.

---

## 2. Architecture Comparison: SQLite (`FTS5` + `sqlite-vec`) vs. LanceDB Embedded

### 2.1 SQLite `FTS5` + `sqlite-vec` (`asg017/sqlite-vec`)
* **Repositories & Benchmarks:** [github.com/asg017/sqlite-vec](https://github.com/asg017/sqlite-vec) | [Joinloop Hybrid Search Guide (Oct 2026)](https://joinloop.co.in/blog/local-first-rag-sqlite-vec-fts5-hybrid-search) | [Kanopy Labs Benchmark (Sep 2026)](https://kanopylabs.com/blog/lancedb-vs-chroma-vs-sqlite-vec) | [scrydb Paper (Aug 2026)](https://arxiv.org/html/2608.24060v1)
* **Storage & Indexing Model:**
  * Pure C extension (`sqlite-vec.c`) with zero external dependencies; compiles directly into any SQLite 3.41+ runtime across desktop Node.js/Rust, iOS, Android, and WebAssembly.
  * Pairs SQLite's built-in `FTS5` virtual table (BM25 lexical ranking with customizable tokenizers: `porter unicode61` for prose/chats/transcripts, `trigram` or `unicode61` without stemming for code identifiers) with `vec0` virtual tables for vectors.
  * Supports **partition keys** and **metadata columns** declared directly inside `vec0` (`CREATE VIRTUAL TABLE vec_chunks USING vec0(modality text partition key, timestamp integer, embedding float[512])`), restricting vector scans to matching partitions before computing distances.
  * Supports **`bit[N]` binary quantization** natively (`vec_quantize_binary()`), enabling a two-stage search: fast Hamming-distance scan over 1-bit vectors (32x smaller storage) for top-200 candidates, followed by exact `float[N]` cosine re-ranking.
* **Performance Characteristics (from 2026 benchmarks):**
  * **Insert Throughput:** ~7,500–8,000 vectors/sec.
  * **Query Latency (p50, top-10):** ~5 ms at 100K vectors; ~45 ms at 1M vectors (brute-force SIMD) or <15 ms with `bit[N]` Hamming pre-filtering.
  * **Memory Footprint:** Minimal (<20 MB overhead); no in-memory HNSW graph required.
  * **Concurrency & Transactions:** Single atomic SQLite transaction updates `chunks`, `chunks_fts`, and `vec_chunks` together—eliminating orphaned embeddings or out-of-sync FTS indexes. Supports single-writer + concurrent WAL readers.

### 2.2 LanceDB Embedded (`lancedb/lancedb`)
* **Repositories & Docs:** [github.com/lancedb/lancedb](https://github.com/lancedb/lancedb) | [LanceDB Hybrid Search Docs](https://docs.lancedb.com/enterprise/v1-14-0/search/hybrid-search) | [LanceDB FTS Docs](https://docs.lancedb.com/enterprise/v1-14-0/search/full-text-search)
* **Storage & Indexing Model:**
  * Rust core built on the **Lance columnar file format** with Apache Arrow zero-copy buffers and SDKs for Python, TypeScript (`@lancedb/lancedb`), and Rust.
  * Stores multimodal payloads (vectors, text, raw image/audio blobs, nested structs) in versioned columnar fragments on disk.
  * Implements IVF-PQ / HNSW vector indexes alongside a native/Tantivy-backed inverted Full-Text Search (FTS) index and built-in `RRFReranker` (Reciprocal Rank Fusion) with SQL `WHERE` prefiltering.
* **Performance Characteristics (from 2026 benchmarks):**
  * **Insert Throughput:** ~38,000–45,000 vectors/sec (5x faster bulk ingestion than SQLite).
  * **Query Latency (p50, top-10):** ~2 ms at 100K vectors; ~4 ms at 1M vectors; ~15–25 ms at 10M+ vectors with 95%+ recall.
  * **Operational Caveats for Local Desktop & Mobile:**
    * **Index Compaction Lag:** In LanceDB Embedded, newly inserted rows sit outside the FTS/vector index until `table.optimize()` runs; queries fall back to flat scans over unindexed fragments, requiring background compaction scheduling.
    * **Multi-File Fragment Churn:** Every write/update creates new Lance data/manifest files, complicating atomic mobile sync and backup compared to a single SQLite file.
    * **Mobile Footprint & Packaging:** While Rust core compiles for iOS/Android, shipping Apache Arrow + DataFusion + Tantivy native binaries across Android (arm64/x86_64) and iOS adds ~25–45 MB per platform and lacks first-class React Native/Capacitor embedded parity compared to SQLite.

### 2.3 Head-to-Head Summary for KesherAI

| Dimension | SQLite (`FTS5` + `sqlite-vec`) | LanceDB Embedded |
| :--- | :--- | :--- |
| **Sweet-Spot Corpus Size** | Up to ~500K–1M chunks (covers years of personal chats, browser history, transcripts, and active codebases) | 1M to 100M+ vectors / multi-GB raw binary multimodal datasets |
| **Atomic ACID Transactions** | **Native** (relational metadata + FTS5 + vectors commit in one transaction) | **Eventual index consistency** (requires `optimize()` for FTS/ANN index updates) |
| **Relational Joins & Graph Queries** | **Full SQL** (`JOIN` sessions, files, URLs, speaker turns, timestamps) | Flat table + SQL `WHERE` filters (no cross-table relational joins) |
| **Mobile (iOS/Android) Support** | **Universal** (built into every OS; `sqlite-vec.c` is ~150 KB compiled) | Heavy Rust/Arrow native bindings; no turnkey JS mobile bridge |
| **Sync & Backup Simplicity** | **Single file** (`WAL` + `sqlite3_backup` / deterministic SQL oplog sync) | Directory of immutable columnar fragments + version manifests |
| **Bulk Ingestion Speed** | ~8,000 vectors/sec | ~45,000 vectors/sec |

---

## 3. What to Take and What to Leave

| Technology | What to Take | What to Leave |
| :--- | :--- | :--- |
| **SQLite `FTS5` + `sqlite-vec`** | Single-file unified store (`kesher-memory.db`) for **both desktop and mobile**; atomic triggers/transactions keeping `chunks`, `chunks_fts`, and `vec_chunks` in sync; `vec0` partition keys (`modality`, `workspace_id`); `bit[N]` binary quantization + float re-ranking; **Reciprocal Rank Fusion (RRF, $k=60$)** in a single SQL CTE query. | Brute-force float32 scans over >250K vectors without a `bit[N]` Hamming pre-filter or partition key; single global FTS5 tokenizer for both prose and source code. |
| **LanceDB** | Columnar prefiltering design pattern (restricting candidate space by `modality` and `timestamp` before vector distance math), RRF rank-fusion weighting strategies (boosting BM25 weight `1.5x` for code/symbol queries), and optional desktop-only sidecar for massive raw media/dataset archives if ever needed. | Using LanceDB as the primary cross-platform personal memory store on desktop + phone (avoids multi-file fragment sync complexity, `optimize()` index lag, and heavy mobile Arrow/Tantivy binary bloat). |

---

## 4. Concrete Implementation Plan for KesherAI

1. **Design a Unified Cross-Modal SQLite Schema (`kesher-memory.db`):**
   * Enable `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA mmap_size=268435456;` at connection startup.
   * Create a core relational table `memory_items` (`id`, `modality` ENUM `['chat','code','browser','audio']`, `workspace_id`, `source_uri`, `title`, `created_at`, `updated_at`, `content_hash`, `deleted_at`) and `memory_chunks` (`chunk_id`, `item_id`, `chunk_index`, `text`, `metadata_json`).
2. **Configure Dual FTS5 Indexes for Prose vs. Code:**
   * Create `chunks_fts_prose` (`content='memory_chunks'`, `tokenize='porter unicode61'`) for chats, browser pages, and audio transcripts so stemmed natural language matches (`"deploying"` $\leftrightarrow$ `"deployed"`).
   * Create `chunks_fts_code` (`content='memory_chunks'`, `tokenize='trigram'`) for codebases and technical identifiers so exact symbol substrings (`"unload_all_models"`, `"ERR_OOM"`) match without stemming distortion.
   * Sanitize all user query strings before passing to `MATCH` (escaping quotes and special FTS5 operators `AND/OR/NOT/NEAR/*`).
3. **Configure Partitioned Two-Stage `vec0` Vector Tables:**
   * Use a compact, Matryoshka-capable local embedding model (`nomic-embed-text-v1.5` truncated to `512` dimensions, normalized L2).
   * Define `vec_chunks` with partition keys and two-stage binary + float storage:
     ```sql
     CREATE VIRTUAL TABLE vec_chunks USING vec0(
       modality TEXT PARTITION KEY,
       workspace_id TEXT PARTITION KEY,
       created_at INTEGER,
       embedding_bin bit[512],
       embedding_f32 float[512] distance_metric=cosine
     );
     ```
   * At query time, scan `embedding_bin` with Hamming distance for top-150 candidates within the active `modality`/`workspace_id` partition, then re-rank those 150 rows with `embedding_f32` cosine distance.
4. **Execute Single-Query Reciprocal Rank Fusion (RRF) with Modality Weighting:**
   * Combine top-40 FTS5 BM25 results and top-40 `vec0` semantic results in a single SQLite CTE using RRF:
     $$\text{Score}(d) = w_{\text{fts}} \cdot \frac{1}{60 + \text{rank}_{\text{fts}}(d)} + w_{\text{vec}} \cdot \frac{1}{60 + \text{rank}_{\text{vec}}(d)}$$
   * Set default weights $(w_{\text{fts}}=1.0, w_{\text{vec}}=1.0)$ for chats/browser/audio, and $(w_{\text{fts}}=1.5, w_{\text{vec}}=1.0)$ when searching `modality='code'` or queries containing backticks/camelCase/snake_case.
5. **Implement Modality-Specific Ingestion Pipelines with Deduplication:**
   * **Browser:** Extract main readable text (Readability/DOM distiller), hash canonical URL + content (`content_hash`), and skip re-embedding unchanged pages.
   * **Codebases:** Chunk by AST symbol/function boundary (Tree-sitter) rather than arbitrary line counts; watch filesystem events with debounce and re-index only modified files.
   * **Audio Transcripts:** Group consecutive VAD/STT turns into 45–60 second overlapping windows stamped with `start_ms`, `end_ms`, and `speaker_id`.
6. **Build Deterministic Desktop $\leftrightarrow$ Phone SQLite Delta Sync:**
   * Record every insert/update/soft-delete in a `sync_oplog` table (`seq`, `item_id`, `op`, `updated_at`) inside the same transaction.
   * Over Tailscale or the Cloudflare Worker hub, the Android/iOS client pulls deltas since `last_synced_seq` for priority modalities (`chat`, `audio`, recent `browser`, pinned `code`), storing only `embedding_bin` (64 bytes per 512d vector!) on mobile to keep phone storage under 50 MB for 100K chunks.

---

## 5. Language and Runtime Selection per Component

* **Desktop Storage & Retrieval Layer:** **TypeScript / Node.js** using `better-sqlite3` (synchronous C++ SQLite bindings, fastest raw throughput in Node/Electron) loading the compiled `sqlite-vec` C extension (`db.loadExtension(...)`).
* **Mobile Storage & Retrieval Layer:** **Kotlin (Android) & Swift (iOS)** compiling the `sqlite-vec.c` single-file amalgamation directly into the native SQLite build (exposed to KesherAI's mobile UI via native bridge).
* **Codebase Chunking & Embedding Worker:** **Rust or Node.js (`tree-sitter` + `llama-server --embedding` or `onnxruntime-node`)** running in a background worker thread so ingestion never blocks the UI or main event loop.

---

## 6. Sources Named

1. `sqlite-vec` Official GitHub Repository (`asg017/sqlite-vec`) — *Pure C vector search SQLite extension, `vec0` partition keys, `bit[N]` binary vectors* ([github.com/asg017/sqlite-vec](https://github.com/asg017/sqlite-vec))
2. `sqlite-vec` Architecture Documentation — *Query plans, partition key operators, and metadata column filtering* ([github.com/asg017/sqlite-vec/blob/main/ARCHITECTURE.md](https://github.com/asg017/sqlite-vec/blob/main/ARCHITECTURE.md))
3. Alex Garcia — *Hybrid full-text search and vector search with SQLite (`FTS5` + `sqlite-vec` + RRF)* ([alexgarcia.xyz/blog/2024/sqlite-vec-hybrid-search/index.html](https://alexgarcia.xyz/blog/2024/sqlite-vec-hybrid-search/index.html))
4. Joinloop Engineering Blog (Oct 2026) — *Local-First RAG with SQLite: Hybrid Search Using `sqlite-vec`, `FTS5`, and Reciprocal Rank Fusion* ([joinloop.co.in/blog/local-first-rag-sqlite-vec-fts5-hybrid-search](https://joinloop.co.in/blog/local-first-rag-sqlite-vec-fts5-hybrid-search))
5. Kanopy Labs Benchmark (Sep 2026) — *LanceDB vs Chroma vs SQLite-vec: Insert throughput, p50 latency, and memory footprint* ([kanopylabs.com/blog/lancedb-vs-chroma-vs-sqlite-vec](https://kanopylabs.com/blog/lancedb-vs-chroma-vs-sqlite-vec))
6. `scrydb` Paper (Aug 2026) — *SQLite is Enough: Lexical, Semantic, and Hybrid Search with Binary Quantization and Re-ranking* ([arxiv.org/html/2608.24060v1](https://arxiv.org/html/2608.24060v1))
7. LanceDB Official GitHub Repository (`lancedb/lancedb`) — *Embedded multimodal columnar vector database* ([github.com/lancedb/lancedb](https://github.com/lancedb/lancedb))
8. LanceDB Documentation — *Hybrid Search and `RRFReranker` with Prefiltering* ([docs.lancedb.com/enterprise/v1-14-0/search/hybrid-search](https://docs.lancedb.com/enterprise/v1-14-0/search/hybrid-search))
9. LanceDB Documentation — *Full-Text Search (FTS) and `optimize()` Index Maintenance* ([docs.lancedb.com/enterprise/v1-14-0/search/full-text-search](https://docs.lancedb.com/enterprise/v1-14-0/search/full-text-search))
10. LanceDB Engineering Blog — *Hybrid Search: RAG for Real-Life Production-Grade Applications* ([lancedb.com/blog/hybrid-search-rag-for-real-life-production-grade-applications-e1e727b3965a](https://www.lancedb.com/blog/hybrid-search-rag-for-real-life-production-grade-applications-e1e727b3965a))
11. Reche Inc. Technical Overview (May 2026) — *LanceDB: an embedded vector database for AI* ([recheinc.com/en/blog/lancedb-embedded-vector-database](https://recheinc.com/en/blog/lancedb-embedded-vector-database))
12. 1bench Embedded Database Ranking (Nov 2026) — *Embedded Databases Ranked & Compared (SQLite on iOS/Android vs. LanceDB)* ([1bench.dev/databases/embedded](https://1bench.dev/databases/embedded))
13. `nowen-note` Changelog (Oct 2026) — *Cross-platform `sqlite-vec` deployment alongside Android native attachments* ([github.com/cropflre/nowen-note/blob/main/CHANGELOG.md](https://github.com/cropflre/nowen-note/blob/main/CHANGELOG.md))
14. Cormack et al. (2009) — *Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods* (referenced via Joinloop & LanceDB RRF implementations)
15. Awesome Production Machine Learning (`EthicalML`) — *Embedded mobile/desktop/edge vector storage ecosystems* ([github.com/EthicalML/awesome-production-machine-learning](https://github.com/EthicalML/awesome-production-machine-learning/))

Tasks: [S] Bundle `better-sqlite3` and prebuilt `sqlite-vec` binaries across Windows, macOS, and Linux in Electron with WAL mode enabled; [M] Implement the cross-modal SQLite schema (`memory_items`, `memory_chunks`, dual `FTS5` prose/code tables, and partitioned `vec0` binary+float tables) with transactional triggers; [M] Build the single-query SQLite RRF hybrid retriever with FTS5 query sanitization and modality-aware weighting; [L] Implement the `sync_oplog` delta sync engine between desktop SQLite and statically linked mobile SQLite (`sqlite-vec.c` on Android/iOS) syncing 1-bit quantized vectors.

## Sources

- [sqlite-vec Official GitHub Repository (asg017/sqlite-vec)](https://github.com/asg017/sqlite-vec)
- [sqlite-vec Architecture Documentation](https://github.com/asg017/sqlite-vec/blob/main/ARCHITECTURE.md)
- [Hybrid full-text search and vector search with SQLite - Alex Garcia](https://alexgarcia.xyz/blog/2024/sqlite-vec-hybrid-search/index.html)
- [Local-First RAG with SQLite: Hybrid Search Using sqlite-vec, FTS5, and RRF](https://joinloop.co.in/blog/local-first-rag-sqlite-vec-fts5-hybrid-search)
- [LanceDB vs Chroma vs SQLite-vec Benchmark - Kanopy Labs](https://kanopylabs.com/blog/lancedb-vs-chroma-vs-sqlite-vec)
- [SQLite is Enough: Lexical, Semantic, and Hybrid Search with scrydb](https://arxiv.org/html/2608.24060v1)
- [LanceDB Official GitHub Repository](https://github.com/lancedb/lancedb)
- [LanceDB Hybrid Search Documentation](https://docs.lancedb.com/enterprise/v1-14-0/search/hybrid-search)
- [LanceDB Full-Text Search (FTS) Documentation](https://docs.lancedb.com/enterprise/v1-14-0/search/full-text-search)
- [Hybrid Search: RAG for Real-Life Production-Grade Applications - LanceDB](https://www.lancedb.com/blog/hybrid-search-rag-for-real-life-production-grade-applications-e1e727b3965a)
- [LanceDB: an embedded vector database for AI - Reche Inc.](https://recheinc.com/en/blog/lancedb-embedded-vector-database)
- [42+ Embedded Databases Ranked & Compared - 1bench](https://1bench.dev/databases/embedded)
- [nowen-note Changelog - Cross-platform sqlite-vec deployment](https://github.com/cropflre/nowen-note/blob/main/CHANGELOG.md)
- [EthicalML Awesome Production Machine Learning](https://github.com/EthicalML/awesome-production-machine-learning/)

## Tasks

- S: Bundle `better-sqlite3` and prebuilt `sqlite-vec` binaries across desktop platforms in Electron with WAL mode configured. (done when: Electron app loads `better-sqlite3` and `sqlite-vec` cleanly on Windows, macOS, and Linux with WAL mode and `vec_version()` verified at startup.)
- M: Implement the unified cross-modal SQLite schema with dual FTS5 prose/code indexes and partitioned two-stage `vec0` tables. (done when: Inserting, updating, or deleting a chunk atomically updates `memory_chunks`, `chunks_fts_prose`, `chunks_fts_code`, and `vec_chunks` (`bit[512]` + `float[512]`) in one transaction.)
- M: Build the single-query SQLite Reciprocal Rank Fusion (RRF) retriever with FTS5 query sanitization and modality-aware weighting. (done when: Hybrid search returns fused RRF results across chats, code, browser pages, and transcripts in <25 ms p95 at 250K chunks without FTS5 syntax errors on special characters.)
- L: Implement the `sync_oplog` delta sync engine between desktop SQLite and mobile SQLite (`sqlite-vec.c`) using 1-bit quantized vectors. (done when: Android and iOS clients compile `sqlite-vec.c` statically and sync delta batches of cross-modal chunks and `bit[512]` vectors from desktop SQLite over Tailscale/hub.)

## Language and weight

### Language and Runtime Breakdown (KesherAI Unified Hybrid Memory)

1. **Desktop Storage Engine (`better-sqlite3` C++ addon in Node.js + `sqlite-vec` C extension):**
   * **Gain:** Single-file ACID SQLite database (`kesher-memory.db`) combining WAL-mode concurrent reads, built-in `FTS5` BM25 lexical search, and `sqlite-vec` (`vec0` virtual tables with `bit[N]` binary pre-filtering + `float[N]` re-ranking). Zero separate vector server, zero multi-store sync drift, and trivial single-file backup/sync to mobile.
   * **Cost:** Native C/C++ `.node` and `.dylib`/`.dll`/`.so` binaries must be packaged per desktop OS/arch inside Electron `asarUnpack`.
   * **Measure first:** Measure p50/p95 hybrid RRF query latency at 50k, 250k, and 500k chunks on desktop NVMe (target <25 ms p95 with binary Hamming pre-filter + top-200 float re-rank).

2. **Mobile Storage Engine (iOS `SQLite.swift` / Android `androidx.sqlite` + statically linked `sqlite-vec` C amalgamation):**
   * **Gain:** Direct C compilation of `sqlite-vec.c` into the Android NDK / iOS native SQLite build avoids dynamic library loading restrictions on iOS App Store builds and keeps the mobile binary footprint under ~400 KB (vs. tens of megabytes for Rust/Arrow/LanceDB mobile bindings).
   * **Cost:** Mobile devices should sync a compacted, pruned slice (e.g., last 30 days of chats, pinned notes, and 1-bit/int8 quantized vectors) rather than full desktop codebase indexes.
   * **Measure first:** Measure Android APK / iOS IPA binary size delta and cold-query latency on mid-range mobile SoCs for 25k chunks.

3. **Local Embedding & Reranking Worker (`llama.cpp` `llama-server --embedding` or ONNX Runtime):**
   * **Gain:** Generates normalized embeddings (`nomic-embed-text-v1.5` or `bge-m3` with Matryoshka 256d/512d truncation) in a single batched pass alongside a binary `bit[N]` sign-bit projection.
   * **Cost:** ~300–600 MB RAM when pinned on CPU (or negligible VRAM burst).
   * **Measure first:** Measure ingestion throughput (chunks/sec) for large codebase trees and audio transcript batches.

4. **Desktop-to-Phone Delta Sync Protocol (TypeScript / Node.js over Tailscale or Cloudflare Worker Hub):**
   * **Gain:** Because SQLite stores an append-only `oplog` / `updated_at` watermark table in the exact same transaction as chunks, FTS5, and `vec0`, mobile sync transfers compact SQLite delta batches (or binary quantized snapshots) rather than raw Lance columnar fragments.
   * **Cost:** Requires deterministic conflict resolution (last-write-wins per `chunk_id` + tombstone rows for deletes).
   * **Measure first:** Measure sync payload size and merge time for 1,000 new cross-modal memory chunks over mobile cellular/Tailscale.
