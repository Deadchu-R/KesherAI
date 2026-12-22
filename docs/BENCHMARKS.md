# Benchmark suite (S1)

Baseline report for the Rust-migration decision (research 16): what each part costs today.

Measured by `packages/core/src/server/bench-suite.ts`:
- RAM per process (`readRssBytes`: `tasklist` on Windows, `ps` on macOS/Linux).
- Cold start (`coldStartMs`: spawn until the ready line).
- RAG search time (`timeSearches`: median and p95).
- Bundle size (`dirSizeBytes` of the built folder).

`buildBenchReport` (packages/shared) makes the JSON; `signBenchReport` signs it with HMAC-SHA256 using a key from a CI secret.

Open: the CI job for macOS and Windows that calls these and uploads the signed report (needs `.github/`, outside this task's allowed paths).
