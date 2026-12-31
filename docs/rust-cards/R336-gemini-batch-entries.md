# R336: Collecting the entries of a Gemini batch (R109 rest) (executor: Codex)

**Prerequisites:** none

## Goal
Port the private `entries` method of `GeminiBatches` (`packages/core/src/gemini-batch.ts`, search `private async entries`): sources, research items and code items are inputs; the result is the `Entry` list of `gemini_batch_2.rs`. Reuse `design_queue.rs` and the research and code queue ports.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/gemini_batch_entries.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod gemini_batch_entries;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/gemini_batch_entries.rs`
- new `packages/core/src/gemini-batch-entries.identity.test.ts`: builds the cases from the TypeScript and writes or compares golden `gemini_batch_entries` with `tools/identity/golden.mjs` (flag `KESHER_GOLDEN_WRITE=1`, as card R106)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/gemini_batch_entries.jsonl` (written by that test, never by hand)

## Done when
- Rust replays every case of the fixture with the same output, key order included. Edge cases: empty, wrong type, Hebrew, zero and very large sizes.
- `node --conditions=source --import tsx --test packages/core/src/gemini-batch-entries.identity.test.ts` passes without the flag.
- In `apps/kesherd`: `cargo test -p kesher-core --test gemini_batch_entries` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
