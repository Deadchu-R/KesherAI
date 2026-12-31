# R333: Rows of the local model list with estimates (R91 rest) (executor: Codex)

**Prerequisites:** R332

## Goal
Port the row building of `GET /api/models/local` in `packages/core/src/routes/models.ts` (search the path): own files and found files become rows with `estimate` and `measured`, then split models are joined. Model lists, hardware, fraction and measured speeds are inputs. Reuse `model_library.rs`, `model_file_rules.rs` and R332. The route itself is not built.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/local_model_rows.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod local_model_rows;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/local_model_rows.rs`
- new `packages/core/src/local-model-rows.identity.test.ts`: builds the cases from the TypeScript and writes or compares golden `local_model_rows` with `tools/identity/golden.mjs` (flag `KESHER_GOLDEN_WRITE=1`, as card R106)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/local_model_rows.jsonl` (written by that test, never by hand)

## Done when
- Rust replays every case of the fixture with the same output, key order included. Edge cases: empty, wrong type, Hebrew, zero and very large sizes.
- `node --conditions=source --import tsx --test packages/core/src/local-model-rows.identity.test.ts` passes without the flag.
- In `apps/kesherd`: `cargo test -p kesher-core --test local_model_rows` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
