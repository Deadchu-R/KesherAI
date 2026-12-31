# R321: Real file hosts for travel rates and the flight cache (RateFile, CacheFile) (executor: Antigravity)

**Prerequisites:** none

## Goal
Today `RateFile` and `CacheFile` in `apps/kesherd/crates/kesher-core/src/travel_ils.rs` and `travel_flights_2.rs` has no real implementation, so the library cannot be wired. Write one over real files. The TypeScript that does the same work is `packages/core/src/travel/`: same file names, same bytes, same behaviour when a file is missing or broken. Find the TypeScript in `packages/core/src` by the file names the two Rust files use. `CacheFile::replace` gets a file mode: apply it on Unix, ignore it on Windows.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/travel_files_disk.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod travel_files_disk;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/travel_files_disk.rs`

## Done when
- A test in a temporary folder covers: missing file, write then read, a broken file, Hebrew text, and that a failed write leaves the old file whole.
- Paths come from the constructor or from the trait's arguments; nothing is read from the environment or the user's home.
- In `apps/kesherd`: `cargo test -p kesher-core --test travel_files_disk` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
