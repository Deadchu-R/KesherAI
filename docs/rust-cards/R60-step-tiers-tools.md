# R60: step_tiers_tools (part TO5.1, task TO-38, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 344 lines).
TypeScript source and what to port:
  - `packages/core/src/step-tiers-tools.ts`: `stepTiersText`, `stepTiersTools` (cases in `step-tiers-tools.test.ts`)
  - `packages/core/src/stuck-stop-tools.ts`: `stuckRecentText`, `stuckStopText`, `stuckStopTools` (no test file: write the cases yourself)
  - `packages/core/src/task-board-tool.ts`: `taskBoardTool` (no test file: write the cases yourself)
  - `packages/core/src/task-manage-tool.ts`: `manageTasksTool` (cases in `task-manage-tool.test.ts`)
  - `packages/core/src/watch-notify-test-tool.ts`: `watchNotifyTools` (no test file: write the cases yourself)
  - `packages/core/src/who-waits-tool.ts`: `whoWaitsText`, `whoWaitsTools` (cases in `who-waits-tool.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-tools/src/step_tiers_tools.rs`
- `apps/kesherd/crates/kesher-tools/src/lib.rs`: add only `pub mod step_tiers_tools;` (when merging, keep every such line)
- new `packages/core/src/step-tiers-tools.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./step-tiers-tools.js`, `./stuck-stop-tools.js`, `./task-board-tool.js`, `./task-manage-tool.js`, `./watch-notify-test-tool.js`, `./who-waits-tool.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("step_tiers_tools", cases)`; always it compares `readGolden("step_tiers_tools")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/step_tiers_tools.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-tools/tests/step_tiers_tools.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/step-tiers-tools.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("../../kesher-core/tests/fixtures/step_tiers_tools.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-tools --test step_tiers_tools` and `cargo clippy -p kesher-tools --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
