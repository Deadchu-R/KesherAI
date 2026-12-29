# R66: work_feeder_rest (part UA2.1, task UA-04, executor: Codex)

**Start only after:** r-20261228-49 is merged.

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 304 lines). Part 1 of 2 of this file: port only the names listed below and the private helpers they need. Reuse what the earlier parts already hold; never copy it.
TypeScript source and what to port:
  - `packages/core/src/work-feeder.ts`: `FEED`, `itemKey`, `itemAfter`, `kesherdRows`, `readyTasks`, `pathsOutside`, `SPLIT_ID` (cases in `work-feeder.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/work_feeder_rest.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod work_feeder_rest;` (when merging, keep every such line)
- new `packages/core/src/work-feeder-rest.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./work-feeder.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("work_feeder_rest", cases)`; always it compares `readGolden("work_feeder_rest")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/work_feeder_rest.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/work_feeder_rest.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/work-feeder-rest.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/work_feeder_rest.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test work_feeder_rest` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.
This source touches the disk, the network or programs. Port the decisions, arguments and texts; put the calls behind a small trait, and test with a fake. No real network or program in a test. A delete never leaves the folder it was given.
A taken file already holds part of this source: read it first and port only what the taken file does not hold.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
