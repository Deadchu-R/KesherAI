# R11: code_errors (part TO2, phase 1, executor: Claude Code)

## Goal
Port to Rust, as a library nothing calls yet: Reading compiler and test errors, taking the code out of a model answer, the edit prompt, and applying the answer to text.
TypeScript source (about 134 lines) and what to port:
  - `packages/core/src/code-errors.ts`: `parseCodeErrors`, `codeFromAnswer`, `codeEditPrompt`, `applyCodeAnswer`, `WHOLE_FILE_UP_TO` (cases in `code-errors.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/code_errors.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod code_errors;` (when merging, keep every such line)
- new `tools/identity/fixtures/code-errors.ts`: calls the TypeScript and writes the cases with `writeGolden("code_errors", cases)`
- new `apps/kesherd/crates/kesher-core/tests/fixtures/code_errors.jsonl` (made by the generator, never by hand)
- new `apps/kesherd/crates/kesher-core/tests/code_errors.rs`: the comparison test

## Done when
- `node --conditions=source --import tsx tools/identity/fixtures/code-errors.ts` writes the fixture (made-up data only).
- The test reads it with `include_str!("fixtures/code_errors.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test code_errors` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
`applyCodeAnswer` works on strings only; no file is read or written. Cases must include refused or partial answers.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
