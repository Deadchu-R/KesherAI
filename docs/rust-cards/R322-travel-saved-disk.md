# R322: Real file host for saved travel items (SavedDisk) (executor: Antigravity)

**Prerequisites:** none

## Goal
Today `SavedDisk` in `apps/kesherd/crates/kesher-core/src/travel_saved.rs` has no real implementation, so the library cannot be wired. Write one over real files. The TypeScript that does the same work is `packages/core/src/travel/`: same file names, same bytes, same behaviour when a file is missing or broken. Find the TypeScript by the file names in the Rust file. `replace` is a rename over the old file.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/travel_saved_disk.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod travel_saved_disk;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/travel_saved_disk.rs`

## Done when
- A test in a temporary folder covers: missing file, write then read, a broken file, Hebrew text, and that a failed write leaves the old file whole.
- Paths come from the constructor or from the trait's arguments; nothing is read from the environment or the user's home.
- In `apps/kesherd`: `cargo test -p kesher-core --test travel_saved_disk` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
