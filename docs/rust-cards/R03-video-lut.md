# R03: video_lut (part TO4, phase 1, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: .cube LUT reading and writing, the colour wheels and the grade filter.
TypeScript source (about 165 lines) and what to port:
  - `packages/core/src/video-lut.ts`: `parseCube`, `cubeText`, `lutFilter`, `cleanGrade`, `wheelRgb`, `gradeValue`, `gradeFilter`, `MAX_CUBE_CHARS`, `WHEEL_STRENGTH` (cases in `video-lut.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/video_lut.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod video_lut;` (when merging, keep every such line)
- new `tools/identity/fixtures/video-lut.ts`: calls the TypeScript and writes the cases with `writeGolden("video_lut", cases)`
- new `apps/kesherd/crates/kesher-core/tests/fixtures/video_lut.jsonl` (made by the generator, never by hand)
- new `apps/kesherd/crates/kesher-core/tests/video_lut.rs`: the comparison test

## Done when
- `node --conditions=source --import tsx tools/identity/fixtures/video-lut.ts` writes the fixture (made-up data only).
- The test reads it with `include_str!("fixtures/video_lut.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test video_lut` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Cases: bad and oversize .cube text (the refusal text too), every wheel. Float output as JavaScript prints it.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
