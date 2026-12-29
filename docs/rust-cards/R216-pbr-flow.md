# R216: pbr_flow (part GE4.6, task GE-07, executor: Codex)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 376 lines).
TypeScript source and what to port:
  - `packages/core/src/pbr-flow.ts`: `CORE_NODES`, `TILING_NODES`, `FIX_NODES`, `pickCheckpoint`, `samplerFor`, `TEXTURE_WORDS`, `TEXTURE_NEGATIVE`, `albedoGraph`, `seamFixGraph`, `missingNodes`, `readPicture`, `luminance`, `seamScore`, `SEAM_LIMIT`, `wrapBlur`, `deriveMaps`, `encodePng`, `materialName` (cases in `pbr-flow.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-games/src/pbr_flow.rs`
- `apps/kesherd/crates/kesher-games/src/lib.rs`: add only `pub mod pbr_flow;` (when merging, keep every such line)
- new `packages/core/src/pbr-flow.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./pbr-flow.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("pbr_flow", cases)`; always it compares `readGolden("pbr_flow")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/pbr_flow.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-games/tests/pbr_flow.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/pbr-flow.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("../../kesher-core/tests/fixtures/pbr_flow.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-games --test pbr_flow` and `cargo clippy -p kesher-games --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
