# kesherd: the headless core daemon

kesherd is the first step of the "modular side apps" plan (research r-20261215-102): a small Rust process that keeps
KesherAI's core state and models with no window, so the desktop app, the web page, the phone bridge and later side apps
can all be clients of it.

It is a separate Cargo crate with no `package.json`, so the pnpm workspace, the lockfile and `pnpm typecheck`/`lint`
do not see it.

## What it does

- **Headless.** No UI. It logs to stderr and stops on Ctrl+C or when the service manager stops it.
- **JIT models with a TTL** (`src/ttl.rs`). A model loads the first time something asks for it, not at start-up. Every
  use restarts its idle clock. A sweep (every `--sweep` seconds, 15 by default) unloads models that were idle for their
  TTL (`--ttl`, 300 s by default), like Ollama's `keep_alive`. A request can set its own TTL; 0 unloads at the next
  sweep. The `Loader` trait is where a real runtime (llama.cpp, ONNX) plugs in. The default `FileLoader` holds a model
  file from the models folder open.
- **SQLite WAL state** (`src/store.rs`). One file, `kesher.db`, uses `journal_mode=WAL` and `synchronous=NORMAL`.
  Readers do not wait for the writer, and a crash loses at most the last transaction. Notes have an FTS5 index
  (`unicode61`, so Hebrew and English both work) that triggers keep in step. Embeddings are kept as f32 blobs in the
  `vectors` table.
- **HNSW vector search** (`src/hnsw.rs`). It searches by cosine distance in memory. The index is rebuilt from the
  `vectors` table at start, so SQLite stays the only source of truth.
- **127.0.0.1 HTTP, backward compatible** (`src/http.rs`). It binds loopback only and listens on port 7420 by default,
  the Node server's port, so clients need no change. `GET /api/health` answers `{ "ok": true, ... }` like
  packages/core. It refuses a request whose Host is not a loopback name (DNS rebinding) or whose Origin is another
  site.

## Routes

| Route | What |
| --- | --- |
| `GET /api/health` | `{ ok, daemon: "kesherd", version }` |
| `GET /api/kesherd/status` | uptime, `journalMode` (`"wal"`), notes, vectors, loaded models |
| `GET /api/kesherd/models` | loaded models: bytes, idle and TTL seconds, uses |
| `POST /api/kesherd/models/load` | `{ name, ttlSeconds? }` → `{ cold }` (true = it was loaded now) |
| `POST /api/kesherd/models/unload` | `{ name }` |
| `POST /api/kesherd/notes` | `{ body, kind?, vector? }` → `{ id }` |
| `GET /api/kesherd/search?q=&limit=` | full-text hits (bm25) |
| `POST /api/kesherd/search/vector` | `{ vector, k? }` → nearest hits |

## Run

```
cargo run --release -- --port 7421 --ttl 120
cargo test
```

Options: `--port` (`KESHERD_PORT`, 7420 by default), `--data` (`KESHERD_DATA`, `~/.kesherai/kesherd` by default),
`--models` (`KESHERD_MODELS`, `<data>/models` by default), `--ttl` (`KESHERD_TTL`) and `--sweep`.
While the Node server still owns 7420, run kesherd on another port.

## Next

- Named pipe / Unix socket transport next to HTTP (the next task in the research).
- Have packages/core hand its memory and search to kesherd when kesherd is running.
