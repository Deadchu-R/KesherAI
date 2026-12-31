# R327: Real clock for chat timers (the TimerClock half) (executor: GhostCLI)

**Prerequisites:** none

## Goal
`TimerClock` in `apps/kesherd/crates/kesher-core/src/chat_timers.rs` has no real implementation. Write one. Behaviour as `packages/core/src/chat-timers.ts`. Reuse `local_time.rs` and the date helpers in the crate; do not add a date library. `wake_after` only records the delay and calls a callback given to the constructor.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/chat_timers_clock.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod chat_timers_clock;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/chat_timers_clock.rs`
- new `packages/core/src/chat-timers-clock.identity.test.ts`: builds the cases from the TypeScript under a fixed zone and writes or compares golden `chat_timers_clock` with `tools/identity/golden.mjs` (flag `KESHER_GOLDEN_WRITE=1`, as card R106)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/chat_timers_clock.jsonl` (written by that test, never by hand)

## Done when
- The Rust test replays the fixture with the same output. Cases include both daylight-saving changes in `Asia/Jerusalem`, midnight, and end of month.
- `TZ=Asia/Jerusalem node --conditions=source --import tsx --test packages/core/src/chat-timers-clock.identity.test.ts` passes without the flag.
- In `apps/kesherd`: `cargo test -p kesher-core --test chat_timers_clock` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
