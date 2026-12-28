# R14: question_router (part UA5, phase 1, executor: Claude Code)

## Goal
Port to Rust, as a library nothing calls yet: The ask router: classifying a question, choosing a route, the context and prompt, and checking the answer.
TypeScript source (about 218 lines) and what to port:
  - `packages/core/src/question-router.ts`: `classifyQuestion`, `answerStatus`, `planRoute`, `contextFor`, `promptFor`, `vetAnswer`, `taskFromQuestion`, `CONTEXT_ROWS`, `NO_DATA` (cases in `question-router.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/question_router.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod question_router;` (when merging, keep every such line)
- new `packages/core/src/question-router.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./question-router.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("question_router", cases)`; always it compares `readGolden("question_router")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/question_router.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/question_router.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/question-router.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/question_router.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test question_router` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew and English cases for every route.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
