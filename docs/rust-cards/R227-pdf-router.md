# R227: pdf_router (part SD4.3, task LIB-08, executor: Codex)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below. The PDF text comes in as plain data: no PDF library here.
TypeScript source and what to port:
  - `packages/core/src/pdf-router.ts`: `MIN_TEXT_CHARS`, `MAX_IMAGE_PAGES`, `fileIdOf`, `classifyPage`, `pageToMarkdown`, `planPdf`, `mergePlan` (cases in `pdf-router.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/pdf_router.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod pdf_router;` (when merging, keep every such line)
- new `packages/core/src/pdf-router.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./pdf-router.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("pdf_router", cases)`; always it compares `readGolden("pdf_router")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/pdf_router.jsonl` (written by that test with the flag, never by hand; commit it). Never overwrite a fixture that exists
- new `apps/kesherd/crates/kesher-core/tests/pdf_router.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/pdf-router.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/pdf_router.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test pdf_router` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.
If the source touches the disk, the network or programs: port the decisions, arguments and texts, put the calls behind a small trait, and test with a fake. A delete never leaves the folder it was given.

## Rules
- No new library and no change to any `Cargo.toml`. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet, no downloads.
- Identical to the TypeScript, including texts and key order, except where this card says otherwise. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
