# R252: gemini_reader mega (class GeminiReader, task MD-59, executor: GhostCLI)

**Start only after:** R249 merged. A small state-only task: fit for a free agent (GhostCLI).

## Goal
Port these members of `GeminiReader` (`packages/core/src/gemini-reader.ts`, lines 2531-2636) to Rust, as a library nothing calls yet: `batch`, `batchSource`, `batchDone`, `markBatchSent`, `unmarkBatchSent`, `megaReadFromHere`.
State only; reuse `gemini_batch`, `gemini_batch_2`, `gemini_mega`.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/gemini_reader_mega_state.rs`: `impl GeminiReader` (the struct is in `gemini_reader_state.rs`, R248)
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod gemini_reader_mega_state;`
- new `packages/core/src/gemini-reader-mega.identity.test.ts`: drives the real TypeScript `GeminiReader` (temporary folder, fixed `now`, fakes) and writes or compares golden `gemini_reader_mega_state` with `tools/identity/golden.mjs`, flag `KESHER_GOLDEN_WRITE=1` (as R106). Record every return value and the state file after each step.
- new `apps/kesherd/crates/kesher-core/tests/gemini_reader_mega_state.rs` and `tests/fixtures/gemini_reader_mega_state.jsonl` (written by the test above, never by hand)

## Done when
- The TypeScript test passes without the flag; Rust replays the same steps and gives the same result and state for every case.
- Cases for every name, with edge cases (empty, wrong type, Hebrew).
- `cargo test -p kesher-core --test gemini_reader_mega_state` and `cargo +1.100.0 clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
No new library, no network, no real program or API call. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`. Reuse `gemini_reader*.rs`; never copy it. Identical to TypeScript, texts and key order included. Made-up data only.
