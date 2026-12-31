# R256: gemini_reader repair (class GeminiReader, task MD-63, executor: PC Claude Code)

**Start only after:** R248 merged. Not for a free agent.

## Goal
Port these members of `GeminiReader` (`packages/core/src/gemini-reader.ts`, lines 2104-2216) to Rust, as a library nothing calls yet: `resetReaderData`, `dropStaleDuplicates`.
Moves and deletes files: never leaves the research folder. Plug into the hook of R248.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/gemini_reader_repair.rs`: `impl GeminiReader` (the struct is in `gemini_reader_state.rs`, R248)
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod gemini_reader_repair;`
- new `packages/core/src/gemini-reader-repair.identity.test.ts`: drives the real TypeScript `GeminiReader` (temporary folder, fixed `now`, fakes) and writes or compares golden `gemini_reader_repair` with `tools/identity/golden.mjs`, flag `KESHER_GOLDEN_WRITE=1` (as R106). Record every return value and the state file after each step.
- new `apps/kesherd/crates/kesher-core/tests/gemini_reader_repair.rs` and `tests/fixtures/gemini_reader_repair.jsonl` (written by the test above, never by hand)

## Done when
- The TypeScript test passes without the flag; Rust replays the same steps and gives the same result and state for every case.
- Cases for every name, with edge cases (empty, wrong type, Hebrew).
- `cargo test -p kesher-core --test gemini_reader_repair` and `cargo +1.100.0 clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
No new library, no network, no real program or API call. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`. Reuse `gemini_reader*.rs`; never copy it. Identical to TypeScript, texts and key order included. Made-up data only.
