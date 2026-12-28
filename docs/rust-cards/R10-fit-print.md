# R10: fit_print (part MD2, phase 1, executor: GhostCLI)

## Goal
Port to Rust, as a library nothing calls yet: Parsing what llama-fit-params prints into a plan per graphics card.
TypeScript source (about 99 lines) and what to port:
  - `packages/core/src/fit-preview.ts`: `parseFitPrint`, `parseFit` (cases in `fit-preview.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/fit_print.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod fit_print;` (when merging, keep every such line)
- new `packages/core/src/fit-print.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./fit-preview.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("fit_print", cases)`; always it compares `readGolden("fit_print")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/fit_print.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/fit_print.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/fit-print.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/fit_print.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test fit_print` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Cases: fits, does not fit, several cards, no card, unrelated output.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
