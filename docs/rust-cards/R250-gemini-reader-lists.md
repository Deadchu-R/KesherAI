# R250: gemini_reader lists (class GeminiReader, task MD-57, executor: GhostCLI)

**Start only after:** R249 merged. A small state-only task: fit for a free agent (GhostCLI).

## Goal
Port these members of `GeminiReader` (`packages/core/src/gemini-reader.ts`, lines 1447-1520) to Rust, as a library nothing calls yet: `promptList`, `cancelPrompt`, `chatList`, `markChat`.
State only: no browser. `promptList` first calls `adoptInboxTasks` (R258): add it to `ReaderStore` as a hook that does nothing by default, and stub it in the TypeScript test. `cancelPrompt` saves the queue: use `queue_value`. Reuse `chat_records` and `status_of` (R249).

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/gemini_reader_lists.rs`: `impl GeminiReader` (the struct is in `gemini_reader_state.rs`, R248)
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod gemini_reader_lists;`
- new `packages/core/src/gemini-reader-lists.identity.test.ts`: drives the real TypeScript `GeminiReader` (temporary folder, fixed `now`, fakes) and writes or compares golden `gemini_reader_lists` with `tools/identity/golden.mjs`, flag `KESHER_GOLDEN_WRITE=1` (as R106). Record every return value and the state file after each step.
- new `apps/kesherd/crates/kesher-core/tests/gemini_reader_lists.rs` and `tests/fixtures/gemini_reader_lists.jsonl` (written by the test above, never by hand)

## Done when
- The TypeScript test passes without the flag; Rust replays the same steps and gives the same result and state for every case.
- Cases for every name, with edge cases (empty, wrong type, Hebrew).
- `cargo test -p kesher-core --test gemini_reader_lists` and `cargo +1.100.0 clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
No new library, no network, no real program or API call. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`. Reuse `gemini_reader*.rs`; never copy it. Identical to TypeScript, texts and key order included. Made-up data only.
