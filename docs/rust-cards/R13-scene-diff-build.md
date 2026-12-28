# R13: scene_diff_build (part GE4, phase 1, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: Building the before/after scene diff records for Unity, Godot and Unreal edits.
TypeScript source (about 194 lines) and what to port:
  - `packages/core/src/scene-diff-build.ts`: `parseUnityBefore`, `unityModifyDiff`, `unityCreateDiff`, `unityAddComponentDiff`, `godotEditDiff`, `unrealMaterialDiff` (cases in `scene-diff-build.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-games/src/scene_diff_build.rs`
- `apps/kesherd/crates/kesher-games/src/lib.rs`: add only `pub mod scene_diff_build;` (when merging, keep every such line)
- new `packages/core/src/scene-diff-build.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./scene-diff-build.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("scene_diff_build", cases)`; always it compares `readGolden("scene_diff_build")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/scene_diff_build.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-games/tests/scene_diff_build.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/scene-diff-build.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("../../kesher-core/tests/fixtures/scene_diff_build.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-games --test scene_diff_build` and `cargo clippy -p kesher-games --all-targets -- -D warnings` pass.

## Watch for
The types come from `packages/shared` (`SceneDiff` and friends): define only what these functions build. Key order in the JSON must match.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
