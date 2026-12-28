# R02: video_keys (part TO4, phase 1, executor: Claude Code)

## Goal
Port to Rust, as a library nothing calls yet: Keyframes (clean, value at a time, the FFmpeg expression) and the colour filter built on them.
TypeScript source (about 150 lines) and what to port:
  - `packages/core/src/keyframes.ts`: `cleanKeys`, `keyValueAt`, `keyExpr` (cases in `keyframes.test.ts`)
  - `packages/core/src/video-color.ts`: `cleanColour`, `hasColourKeys`, `colourFilter` (cases in `video-color.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/video_keys.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod video_keys;` (when merging, keep every such line)
- new `tools/identity/fixtures/video-keys.ts`: calls the TypeScript and writes the cases with `writeGolden("video_keys", cases)`
- new `apps/kesherd/crates/kesher-core/tests/fixtures/video_keys.jsonl` (made by the generator, never by hand)
- new `apps/kesherd/crates/kesher-core/tests/video_keys.rs`: the comparison test

## Done when
- `node --conditions=source --import tsx tools/identity/fixtures/video-keys.ts` writes the fixture (made-up data only).
- The test reads it with `include_str!("fixtures/video_keys.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test video_keys` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Numbers inside filter strings must print as JavaScript prints them (`kesher_base::json::Value::number(x).write()`), and match its rounding.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
