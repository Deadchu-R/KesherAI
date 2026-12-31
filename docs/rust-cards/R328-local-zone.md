# R328: Real local time zone for task assignment (LocalZone) (executor: GhostCLI)

**Prerequisites:** none

## Goal
`LocalZone` in `apps/kesherd/crates/kesher-core/src/task_assign.rs` has no real implementation. Write one. Behaviour as `packages/core/src/task-assign.ts`. Reuse `local_time.rs`.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/task_assign_zone.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod task_assign_zone;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/task_assign_zone.rs`
- new `packages/core/src/task-assign-zone.identity.test.ts`: builds the cases from the TypeScript under a fixed zone and writes or compares golden `task_assign_zone` with `tools/identity/golden.mjs` (flag `KESHER_GOLDEN_WRITE=1`, as card R106)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/task_assign_zone.jsonl` (written by that test, never by hand)

## Done when
- The Rust test replays the fixture with the same output. Cases include both daylight-saving changes in `Asia/Jerusalem`, midnight, and end of month.
- `TZ=Asia/Jerusalem node --conditions=source --import tsx --test packages/core/src/task-assign-zone.identity.test.ts` passes without the flag.
- In `apps/kesherd`: `cargo test -p kesher-core --test task_assign_zone` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
