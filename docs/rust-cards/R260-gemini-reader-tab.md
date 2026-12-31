# R260: gemini_reader tab (class GeminiReader, task MD-67, executor: PC Claude Code)

**Start only after:** R248 merged. Not for a free agent.

## Goal
Port these members of `GeminiReader` (`packages/core/src/gemini-reader.ts`, lines 1798-1928) to Rust, as a library nothing calls yet: `openList`, `openChat`, `readOpened`, `waitLoaded`.
Defines the `ReaderTab` trait; the test is a scripted fake tab and fake clock. Read only: never type or send in Gemini.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/gemini_reader_tab.rs`: `impl GeminiReader` (the struct is in `gemini_reader_state.rs`, R248)
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod gemini_reader_tab;`
- new `packages/core/src/gemini-reader-tab.identity.test.ts`: drives the real TypeScript `GeminiReader` (temporary folder, fixed `now`, fakes) and writes or compares golden `gemini_reader_tab` with `tools/identity/golden.mjs`, flag `KESHER_GOLDEN_WRITE=1` (as R106). Record every return value and the state file after each step.
- new `apps/kesherd/crates/kesher-core/tests/gemini_reader_tab.rs` and `tests/fixtures/gemini_reader_tab.jsonl` (written by the test above, never by hand)

## Done when
- The TypeScript test passes without the flag; Rust replays the same steps and gives the same result and state for every case.
- Cases for every name, with edge cases (empty, wrong type, Hebrew).
- `cargo test -p kesher-core --test gemini_reader_tab` and `cargo +1.100.0 clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
No new library, no network, no real program or API call. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`. Reuse `gemini_reader*.rs`; never copy it. Identical to TypeScript, texts and key order included. Made-up data only.
