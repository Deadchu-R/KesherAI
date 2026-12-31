# R311: Journal: search of screen text, observations and entities (split from R142, executor: Codex)

## Goal
Port `search` in `journal.ts` (the journal half; `port/journal_days.rs` already reads days).

## Files (only these)
`apps/kesherd/crates/kesher-core/src/journal_search.rs`, one `pub mod` line in `lib.rs`, a test in `tests/`.

## Done when
- A comparison with the TypeScript: made-up inputs run through the TypeScript give a recorded fixture that the Rust test replays with the same output.
- `cargo test`, `cargo clippy --all-targets -- -D warnings` pass for the crate.

## Rules
Library only, nothing wired, no new library. Same behaviour, refusals and texts (Hebrew byte for byte; string lengths are UTF-16 units as in JavaScript). No real network, screen or model in a test.
