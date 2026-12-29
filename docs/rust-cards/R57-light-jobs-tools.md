# R57: light_jobs_tools (part TO5.1, task TO-35, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 334 lines).
TypeScript source and what to port:
  - `packages/core/src/light-jobs-tools.ts`: `lightJobsView`, `applyLightChange`, `lightJobsText`, `lightJobsTools` (cases in `light-jobs-tools.test.ts`)
  - `packages/core/src/mcp-travel-tools.ts`: `MCP_TRAVEL_TOOLS`, `travelMcpTools` (cases in `mcp-travel-tools.test.ts`)
  - `packages/core/src/mini-app-tools.ts`: `miniAppTools` (cases in `mini-app-tools.test.ts`)
  - `packages/core/src/moe-models-tool.ts`: `moeModelsTools` (no test file: write the cases yourself)
  - `packages/core/src/moe-tune-tool.ts`: `TUNE_NOTE`, `pickModel`, `tuneTools` (cases in `moe-tune-tool.test.ts`)
  - `packages/core/src/notify-categories-tool.ts`: `notifyCategoriesText`, `notifyCategoriesTools` (cases in `notify-categories-tool.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-tools/src/light_jobs_tools.rs`
- `apps/kesherd/crates/kesher-tools/src/lib.rs`: add only `pub mod light_jobs_tools;` (when merging, keep every such line)
- new `packages/core/src/light-jobs-tools.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./light-jobs-tools.js`, `./mcp-travel-tools.js`, `./mini-app-tools.js`, `./moe-models-tool.js`, `./moe-tune-tool.js`, `./notify-categories-tool.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("light_jobs_tools", cases)`; always it compares `readGolden("light_jobs_tools")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/light_jobs_tools.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-tools/tests/light_jobs_tools.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/light-jobs-tools.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("../../kesher-core/tests/fixtures/light_jobs_tools.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-tools --test light_jobs_tools` and `cargo clippy -p kesher-tools --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
