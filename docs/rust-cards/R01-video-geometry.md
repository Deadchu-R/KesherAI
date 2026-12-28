# R01: video_geometry (part TO4, phase 1, executor: GhostCLI)

## Goal
Port to Rust, as a library nothing calls yet: Turning, mirroring and cropping a video clip: clamping the saved values, the FFmpeg filter strings and the drag math.
TypeScript source (about 192 lines) and what to port:
  - `packages/core/src/video-orient.ts`: `cleanOrient`, `isSideways`, `orientFilter`, `orientedFrame` (cases in `video-orient.test.ts`)
  - `packages/core/src/video-crop.ts`: `cleanCrop`, `insideRect`, `dragCrop`, `cropFilter`, `croppedFrame`, `MIN_CROP`, `MAX_ANGLE` (cases in `video-crop.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/video_geometry.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod video_geometry;` (when merging, keep every such line)
- new `tools/identity/fixtures/video-geometry.ts`: calls the TypeScript and writes the cases with `writeGolden("video_geometry", cases)`
- new `apps/kesherd/crates/kesher-core/tests/fixtures/video_geometry.jsonl` (made by the generator, never by hand)
- new `apps/kesherd/crates/kesher-core/tests/video_geometry.rs`: the comparison test

## Done when
- `node --conditions=source --import tsx tools/identity/fixtures/video-geometry.ts` writes the fixture (made-up data only).
- The test reads it with `include_str!("fixtures/video_geometry.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test video_geometry` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Trigonometry: `kesher_base::v8_math::{cos,sin}`, never `f64::cos`. Include odd angles and crops at the edges.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
