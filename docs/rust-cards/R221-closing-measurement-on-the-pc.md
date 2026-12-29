# R221: Closing measurement on the PC (part R5, task Close-01, executor: PC Claude Code)

**Start only after:** a release with the switches on is merged.

## Goal
Closing measurement on the PC. Part R5: read its row in [RUST_TASKS.md](../RUST_TASKS.md) and search [KESHERD.md](../KESHERD.md) for what is already built.

## Files (only these)
`docs/RESEARCH_LOG.md`
A new Rust module adds one `pub mod` (or `mod`) line in its crate's `lib.rs` or its folder's `mod.rs`; on merge keep every such line. Tests go in the same crate's `tests/`.

## Done when
- memory before and after written down, measured as on 24.12.
- In `apps/kesherd`: `cargo test --workspace` for the crates you touched and `cargo clippy --workspace --all-targets -- -D warnings` pass. If TypeScript changed: `pnpm -s typecheck` and the changed tests pass.

## Rules
- First search `apps/kesherd` for the behaviour; what is already there is not written again: say where it is.
- No new library. Made-up data only, no real network or program in a test. A delete never leaves the folder it was given.
- No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte).
- If the task does not fit in one run, commit what passes and write what is left.
