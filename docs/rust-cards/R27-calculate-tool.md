# R27: calculate_tool (part TO2.4, task TO-03, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 336 lines).
TypeScript source and what to port:
  - `packages/core/src/calculate-tool.ts`: `calculateTools` (cases in `calculate-tool.test.ts`)
  - `packages/core/src/cloud-tool-search.ts`: `CLOUD_TOOL_BUDGET`, `toolSpecChars`, `cloudNeedsToolSearch` (cases in `cloud-tool-search.test.ts`)
  - `packages/core/src/mcp-exposure-tools.ts`: `exposureDirectory`, `exposureMcpTools` (no test file: write the cases yourself)
  - `packages/core/src/memory-tools.ts`: `memoryTools` (cases in `memory-tools.test.ts`)
  - `packages/core/src/sites-tools.ts`: `SITES_TEXT_MAX`, `sitesText`, `sitesTools` (cases in `sites-tools.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-tools/src/calculate_tool.rs`
- `apps/kesherd/crates/kesher-tools/src/lib.rs`: add only `pub mod calculate_tool;` (when merging, keep every such line)
- new `packages/core/src/calculate-tool.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./calculate-tool.js`, `./cloud-tool-search.js`, `./mcp-exposure-tools.js`, `./memory-tools.js`, `./sites-tools.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("calculate_tool", cases)`; always it compares `readGolden("calculate_tool")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/calculate_tool.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-tools/tests/calculate_tool.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/calculate-tool.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("../../kesher-core/tests/fixtures/calculate_tool.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-tools --test calculate_tool` and `cargo clippy -p kesher-tools --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
