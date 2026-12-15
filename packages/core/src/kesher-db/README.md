# kesher-db

A standalone Rust library for chats and notes. Each document has a kind, a caller-provided ID,
a title, and ordered text chunks. Each chunk can carry an embedding. SQLite stores the documents,
FTS5 index, and sqlite-vec index in the same WAL database. Document replacement and deletion
update both indexes atomically.

`Database::open` takes the database path, absolute paths to trusted SQLite and sqlite-vec native
libraries, and the embedding dimension. Use a SQLite build with FTS5, WAL, and extension loading,
plus a compatible sqlite-vec 0.1.x `vec0` shared library. Use prebuilt binaries for your platform
and architecture. The crate has no Cargo dependencies. Store one embedding model per database.
Embeddings must be finite and nonzero and are normalized on write and at query time.

`put_document` replaces a document, `get_document` reads its ordered text, and `delete_document`
removes it. `search` accepts text, a vector, or both. Hybrid search retrieves up to four times
the requested hit count per index, with a minimum candidate limit of 32. It fuses one-based
BM25 and cosine ranks using weighted reciprocal rank fusion with a constant of 60. The leading
BM25 score and cosine similarity adjust the hybrid lexical weight between 0.25 and 0.75. Single-index
queries give that index full weight. Results include both candidate ranks when present.

## Verification

From this directory, `cargo test --offline` runs the tests for query handling and rank fusion.
Set `KESHER_SQLITE_LIBRARY` and `KESHER_VEC_EXTENSION` to the absolute paths of the native libraries
for the storage integration test and benchmark.

```sh
cargo test --offline --test storage persists_searches_replaces_and_deletes -- --ignored
cargo test --offline --release --test storage hybrid_50k -- --ignored --nocapture
```

The benchmark reopens a populated WAL database with 50,000 synthetic chunks and 384-dimensional
float embeddings. After 10 warm-up queries it times 200 top-10 hybrid queries and checks that
the expected document leads each result set. It reports median, p95, and maximum latency and
requires p95 below 25 ms. Measurements depend on the machine, the native builds, and the workload.
