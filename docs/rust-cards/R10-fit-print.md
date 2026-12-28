# R10: fit_print (part MD2, phase 1, executor: GhostCLI)

## Goal
Port to Rust, as a library nothing calls yet: Parsing what llama-fit-params prints into a plan per graphics card.
TypeScript source (about 99 lines) and what to port:
  - `packages/core/src/fit-preview.ts`: `parseFitPrint`, `parseFit` (cases in `fit-preview.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/fit_print.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod fit_print;` (when merging, keep every such line)
- new `tools/identity/fixtures/fit-print.ts`: calls the TypeScript and writes the cases with `writeGolden("fit_print", cases)`
- new `apps/kesherd/crates/kesher-core/tests/fixtures/fit_print.jsonl` (made by the generator, never by hand)
- new `apps/kesherd/crates/kesher-core/tests/fit_print.rs`: the comparison test

## Done when
- `node --conditions=source --import tsx tools/identity/fixtures/fit-print.ts` writes the fixture (made-up data only).
- The test reads it with `include_str!("fixtures/fit_print.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test fit_print` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Cases: fits, does not fit, several cards, no card, unrelated output.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
