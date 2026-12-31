# R331: Schedule grammar for travel watches over the ported timer parser (executor: GhostCLI)

**Prerequisites:** none

## Goal
`ScheduleGrammar` in `apps/kesherd/crates/kesher-core/src/travel_watches.rs` has only a fake. Implement it over `parse_when` in `apps/kesherd/crates/kesher-core/src/chat_timers.rs` (and `chat_schedule.rs` for the next run). Do not write a second parser.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/travel_watches_grammar.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod travel_watches_grammar;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/travel_watches_grammar.rs`

## Done when
- For each `when` text in the TypeScript tests of travel watches and of chat timers, `parse` and `next_run` give what the TypeScript gives (write the expected values from running the TypeScript; Hebrew texts included).
- In `apps/kesherd`: `cargo test -p kesher-core --test travel_watches_grammar` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
