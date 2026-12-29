# R54: companion_status_tool (part TO5.1, task TO-32, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 314 lines).
TypeScript source and what to port:
  - `packages/core/src/companion-status-tool.ts`: `companionStatusText`, `companionStatusTools` (cases in `companion-status-tool.test.ts`)
  - `packages/core/src/devices-status-tool.ts`: `pairedDevicesText`, `devicesStatusTools` (cases in `devices-status-tool.test.ts`)
  - `packages/core/src/fanout-tool.ts`: `hopLine`, `hopsSummary`, `fanoutTrace`, `fanoutTool` (cases in `fanout-tool.test.ts`)
  - `packages/core/src/figma-comments-tool.ts`: `figmaCommentsTools` (no test file: write the cases yourself)
  - `packages/core/src/game-workspace-tool.ts`: `WORKSPACE_KIND`, `WORKSPACE_NOTE`, `pickProject`, `gameWorkspaceTool` (cases in `game-workspace-tool.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-tools/src/companion_status_tool.rs`
- `apps/kesherd/crates/kesher-tools/src/lib.rs`: add only `pub mod companion_status_tool;` (when merging, keep every such line)
- new `packages/core/src/companion-status-tool.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./companion-status-tool.js`, `./devices-status-tool.js`, `./fanout-tool.js`, `./figma-comments-tool.js`, `./game-workspace-tool.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("companion_status_tool", cases)`; always it compares `readGolden("companion_status_tool")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/companion_status_tool.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-tools/tests/companion_status_tool.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/companion-status-tool.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("../../kesher-core/tests/fixtures/companion_status_tool.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-tools --test companion_status_tool` and `cargo clippy -p kesher-tools --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
