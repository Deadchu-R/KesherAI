# R308: Ideas: session files (split from R142, executor: Codex)

## Goal
Port `get` `save` `remove` `removeRecording` `cleanupAudio` in `packages/core/src/ideas.ts`.

## Files (only these)
`apps/kesherd/crates/kesher-core/src/idea_store.rs`, one `pub mod` line in `lib.rs`, a test in `tests/`.

## Done when
- A comparison with the TypeScript: made-up inputs run through the TypeScript give a recorded fixture that the Rust test replays with the same output.
- `cargo test`, `cargo clippy --all-targets -- -D warnings` pass for the crate.

## Rules
Library only, nothing wired, no new library. Same behaviour, refusals and texts (Hebrew byte for byte; string lengths are UTF-16 units as in JavaScript). No real network, screen or model in a test.
