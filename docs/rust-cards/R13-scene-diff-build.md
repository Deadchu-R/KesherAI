# R13: scene_diff_build (part GE4, phase 1, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: Building the before/after scene diff records for Unity, Godot and Unreal edits.
TypeScript source (about 194 lines) and what to port:
  - `packages/core/src/scene-diff-build.ts`: `parseUnityBefore`, `unityModifyDiff`, `unityCreateDiff`, `unityAddComponentDiff`, `godotEditDiff`, `unrealMaterialDiff` (cases in `scene-diff-build.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-games/src/scene_diff_build.rs`
- `apps/kesherd/crates/kesher-games/src/lib.rs`: add only `pub mod scene_diff_build;` (when merging, keep every such line)
- new `tools/identity/fixtures/scene-diff-build.ts`: calls the TypeScript and writes the cases with `writeGolden("scene_diff_build", cases)`
- new `apps/kesherd/crates/kesher-core/tests/fixtures/scene_diff_build.jsonl` (made by the generator, never by hand)
- new `apps/kesherd/crates/kesher-games/tests/scene_diff_build.rs`: the comparison test

## Done when
- `node --conditions=source --import tsx tools/identity/fixtures/scene-diff-build.ts` writes the fixture (made-up data only).
- The test reads it with `include_str!("../../kesher-core/tests/fixtures/scene_diff_build.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-games --test scene_diff_build` and `cargo clippy -p kesher-games --all-targets -- -D warnings` pass.

## Watch for
The types come from `packages/shared` (`SceneDiff` and friends): define only what these functions build. Key order in the JSON must match.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
