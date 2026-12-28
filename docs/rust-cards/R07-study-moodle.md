# R07: study_moodle (part SD3, phase 1, executor: GhostCLI)

## Goal
Port to Rust, as a library nothing calls yet: Reading Moodle answers: base address, courses, due items, course files.
TypeScript source (about 76 lines) and what to port:
  - `packages/core/src/moodle.ts`: `moodleBase`, `parseCourses`, `parseDue`, `parseCourseFiles` (cases in `moodle.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/study_moodle.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod study_moodle;` (when merging, keep every such line)
- new `tools/identity/fixtures/study-moodle.ts`: calls the TypeScript and writes the cases with `writeGolden("study_moodle", cases)`
- new `apps/kesherd/crates/kesher-core/tests/fixtures/study_moodle.jsonl` (made by the generator, never by hand)
- new `apps/kesherd/crates/kesher-core/tests/study_moodle.rs`: the comparison test

## Done when
- `node --conditions=source --import tsx tools/identity/fixtures/study-moodle.ts` writes the fixture (made-up data only).
- The test reads it with `include_str!("fixtures/study_moodle.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test study_moodle` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Cases: bad and missing fields, wrong types, addresses with and without paths, http vs https.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
