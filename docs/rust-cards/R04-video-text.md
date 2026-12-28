# R04: video_text (part TO4, phase 1, executor: GhostCLI)

## Goal
Port to Rust, as a library nothing calls yet: Caption styles and animated text: cleaning the saved values and building the FFmpeg filter text.
TypeScript source (about 233 lines) and what to port:
  - `packages/core/src/video-capstyle.ts`: `cleanCaptionStyle`, `captionForceStyle`, `CAPTION_SIZES`, `CAPTION_COLORS`, `CAPTION_HIGHLIGHT`, `CAPTION_PLACES` (cases in `video-capstyle.test.ts`)
  - `packages/core/src/video-textanim.ts`: `cleanTextAnim`, `textAnimSeconds`, `textAnimFilter`, `isTyped`, `cleanPieces`, `pieceTimes`, `pieceGraph`, `TEXT_ANIM_SECONDS`, `TYPE_CPS`, `TYPE_SHARE`, `LETTER_FADE`, `MAX_PIECES`, `TEXT_ANIM_TRAVEL` (cases in `video-textanim.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/video_text.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod video_text;` (when merging, keep every such line)
- new `packages/core/src/video-text.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./video-capstyle.js`, `./video-textanim.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("video_text", cases)`; always it compares `readGolden("video_text")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/video_text.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/video_text.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/video-text.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/video_text.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test video_text` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Lengths and cuts count UTF-16 units (`kesher_base::js`). Include Hebrew text and characters FFmpeg needs escaped.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
