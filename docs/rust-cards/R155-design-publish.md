# R155: design_publish (part SD5.6, task SD-20, executor: PC Claude Code)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 413 lines).
TypeScript source and what to port:
  - `packages/core/src/design-publish.ts`: `defaultPublishDir`, `cleanPublishDir`, `writeBoardFolder`, `listIncoming`, `readIncoming`, `checkPublishDir`, `batchFolderName`, `newBatchId`, `writeBatchIndex`, `DRIVE_TOP_FOLDER`, `uploadBatchToDrive` (cases in `design-publish.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/design_publish.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod design_publish;` (when merging, keep every such line)
- new `packages/core/src/design-publish.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./design-publish.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("design_publish", cases)`; always it compares `readGolden("design_publish")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/design_publish.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/design_publish.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/design-publish.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/design_publish.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test design_publish` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.
This source touches the disk, the network or programs. Port the decisions, arguments and texts; put the calls behind a small trait, and test with a fake. No real network or program in a test. A delete never leaves the folder it was given.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
