# R175: flat_image (part SD6.7, task SD-40, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 275 lines).
TypeScript source and what to port:
  - `packages/core/src/flat-image.ts`: `MAX_PIXELS`, `decodeTga`, `decodePsd`, `encodePng`, `flatToPng` (no test file: write the cases yourself)
  - `packages/core/src/site-icon.ts`: `publicSite`, `iconLinks`, `siteIcon` (cases in `site-icon.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/flat_image.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod flat_image;` (when merging, keep every such line)
- new `packages/core/src/flat-image.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./flat-image.js`, `./site-icon.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("flat_image", cases)`; always it compares `readGolden("flat_image")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/flat_image.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/flat_image.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/flat-image.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/flat_image.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test flat_image` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
