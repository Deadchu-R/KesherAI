# R09: console_log (part GE4, phase 1, executor: GhostCLI)

## Goal
Port to Rust, as a library nothing calls yet: Reading game engine console output into lines with a level.
TypeScript source (about 69 lines) and what to port:
  - `packages/core/src/game-console.ts`: `parseConsole`, `consoleLevel` (cases in `game-console.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-games/src/console_log.rs`
- `apps/kesherd/crates/kesher-games/src/lib.rs`: add only `pub mod console_log;` (when merging, keep every such line)
- new `tools/identity/fixtures/console-log.ts`: calls the TypeScript and writes the cases with `writeGolden("console_log", cases)`
- new `apps/kesherd/crates/kesher-core/tests/fixtures/console_log.jsonl` (made by the generator, never by hand)
- new `apps/kesherd/crates/kesher-games/tests/console_log.rs`: the comparison test

## Done when
- `node --conditions=source --import tsx tools/identity/fixtures/console-log.ts` writes the fixture (made-up data only).
- The test reads it with `include_str!("../../kesher-core/tests/fixtures/console_log.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-games --test console_log` and `cargo clippy -p kesher-games --all-targets -- -D warnings` pass.

## Watch for
Cases from each engine the TypeScript recognises, plus very long and empty input.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
