# R330: Real file host for the Gemini reader state (ReaderStore) (executor: GhostCLI)

**Prerequisites:** none

## Goal
Today `ReaderStore` in `apps/kesherd/crates/kesher-core/src/gemini_reader_state.rs` has no real implementation, so the library cannot be wired. Write one over real files. The TypeScript that does the same work is `packages/core/src/gemini-reader.ts`: same file names, same bytes, same behaviour when a file is missing or broken. `pane`, `notify`, `agents_changed` and `repair` are callbacks given to the constructor. Do not touch the R250-R254 files.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/gemini_reader_disk.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod gemini_reader_disk;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/gemini_reader_disk.rs`

## Done when
- A test in a temporary folder covers: missing file, write then read, a broken file, Hebrew text, and that a failed write leaves the old file whole.
- Paths come from the constructor or from the trait's arguments; nothing is read from the environment or the user's home.
- In `apps/kesherd`: `cargo test -p kesher-core --test gemini_reader_disk` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
