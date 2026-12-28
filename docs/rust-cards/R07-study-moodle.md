# R07: study_moodle (part SD3, phase 1, executor: GhostCLI)

## Goal
Port to Rust, as a library nothing calls yet: Reading Moodle answers: base address, courses, due items, course files.
TypeScript source (about 76 lines) and what to port:
  - `packages/core/src/moodle.ts`: `moodleBase`, `parseCourses`, `parseDue`, `parseCourseFiles` (cases in `moodle.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/study_moodle.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod study_moodle;` (when merging, keep every such line)
- new `packages/core/src/study-moodle.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./moodle.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("study_moodle", cases)`; always it compares `readGolden("study_moodle")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/study_moodle.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/study_moodle.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/study-moodle.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/study_moodle.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test study_moodle` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Cases: bad and missing fields, wrong types, addresses with and without paths, http vs https.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
