# R341: Answers of the saved travel routes, not mounted (executor: GhostCLI)

**Prerequisites:** none

## Goal
Port what the handlers in `packages/core/src/routes/travel-saved.ts` answer for `GET`, `POST` and `DELETE /api/travel/saved` (not tracking, which needs prices from the network) into plain functions: input (parsed body, query, path part) and the library of the group, output status and JSON. Use `travel_saved.rs` with a fake `SavedDisk`. **Not mounted:** no `Route` entry, nothing in `port/`, `endpoints/`, `guard.rs` or `guard_rules/`. Mounting waits for the access review (docs/RUST_SPLIT.md).

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/travel_saved_answers.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod travel_saved_answers;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/travel_saved_answers.rs`
- new `packages/core/src/travel-saved-answers.identity.test.ts`: calls the TypeScript routes (`app.inject` on a temporary folder with fakes, as the existing tests of this route file do) and writes or compares golden `travel_saved_answers` with `tools/identity/golden.mjs` (flag `KESHER_GOLDEN_WRITE=1`, as card R106)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/travel_saved_answers.jsonl` (written by that test, never by hand)

## Done when
- Rust replays every case with the same status and body, refusals included.
- `node --conditions=source --import tsx --test packages/core/src/travel-saved-answers.identity.test.ts` passes without the flag.
- In `apps/kesherd`: `cargo test -p kesher-core --test travel_saved_answers` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
