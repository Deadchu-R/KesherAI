# R05: travel_rank (part SD6, phase 1, executor: Claude Code)

## Goal
Port to Rust, as a library nothing calls yet: Flexible-date price grid and the "best option" ranking and its text.
TypeScript source (about 259 lines) and what to port:
  - `packages/core/src/travel/flight-grid.ts`: `addDays`, `gridAxes`, `buildGrid`, `GRID_MAX_DAYS`, `GRID_MAX_SPREAD`, `gridKey`, `monthsOf` (cases in `travel/flight-grid.test.ts`)
  - `packages/core/src/travel/best-option.ts`: `rankBest`, `bestText`, `BEST_MAX_OPTIONS` (cases in `travel/best-option.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/travel_rank.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod travel_rank;` (when merging, keep every such line)
- new `packages/core/src/travel-rank.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./travel/flight-grid.js`, `./travel/best-option.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("travel_rank", cases)`; always it compares `readGolden("travel_rank")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/travel_rank.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/travel_rank.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/travel-rank.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/travel_rank.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test travel_rank` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Dates are UTC days; write the day arithmetic by hand (no date library). Ties must sort in the same order. Hebrew and English text.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
