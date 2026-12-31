# R334: Answer of the model folder scan (R91 rest) (executor: GhostCLI)

**Prerequisites:** R332

## Goal
Port the answer of `POST /api/models/scan` in `packages/core/src/routes/models.ts`: the refusals of the body and the result rows with `estimate`. The scan itself is `model_scan.rs` (do not copy it). The route itself is not built.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/model_scan_answer.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod model_scan_answer;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/model_scan_answer.rs`
- new `packages/core/src/model-scan-answer.identity.test.ts`: builds the cases from the TypeScript and writes or compares golden `model_scan_answer` with `tools/identity/golden.mjs` (flag `KESHER_GOLDEN_WRITE=1`, as card R106)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/model_scan_answer.jsonl` (written by that test, never by hand)

## Done when
- Rust replays every case of the fixture with the same output, key order included. Edge cases: empty, wrong type, Hebrew, zero and very large sizes.
- `node --conditions=source --import tsx --test packages/core/src/model-scan-answer.identity.test.ts` passes without the flag.
- In `apps/kesherd`: `cargo test -p kesher-core --test model_scan_answer` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
