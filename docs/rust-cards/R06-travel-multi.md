# R06: travel_multi (part SD6, phase 1, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: Multi-city trips: cleaning the legs, warnings, search links, pricing from given prices, and the text.
TypeScript source (about 196 lines) and what to port:
  - `packages/core/src/travel/multi-city.ts`: `cleanLegs`, `multiWarnings`, `multiCityLinks`, `priceMultiCity`, `multiCityText`, `MIN_LEGS`, `MAX_LEGS` (cases in `travel/multi-city.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/travel_multi.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod travel_multi;` (when merging, keep every such line)
- new `packages/core/src/travel-multi.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./travel/multi-city.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("travel_multi", cases)`; always it compares `readGolden("travel_multi")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/travel_multi.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/travel_multi.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/travel-multi.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/travel_multi.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test travel_multi` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
`priceMultiCity` takes its price lookup and clock as arguments: take a closure and a time. No network. TypeScript throws `TravelError`: return its code and message as an error.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
