# R76: commit_batch (part UA4.1, task UA-14, executor: GhostCLI)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 156 lines).
TypeScript source and what to port:
  - `packages/core/src/commit-batch.ts`: `batchMessage`, `CommitBatcher` (cases in `commit-batch.test.ts`)
  - `packages/core/src/run-notify.ts`: `runNoteAllowed` (cases in `run-notify.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/commit_batch.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod commit_batch;` (when merging, keep every such line)
- new `packages/core/src/commit-batch.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./commit-batch.js`, `./run-notify.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("commit_batch", cases)`; always it compares `readGolden("commit_batch")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/commit_batch.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/commit_batch.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/commit-batch.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/commit_batch.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test commit_batch` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
