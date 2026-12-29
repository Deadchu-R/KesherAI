# R38: sound_automate_tool (part TO4.7, task TO-16, executor: Codex)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 314 lines).
TypeScript source and what to port:
  - `packages/core/src/sound-automate-tool.ts`: `MAX_BYTES`, `readWav`, `writeWav`, `automatePcm`, `soundAutomateTool`, `soundAutomateTools` (cases in `sound-automate-tool.test.ts`)
  - `packages/core/src/sound-effect-tool.ts`: `effectPcm`, `soundEffectTool`, `soundEffectTools` (cases in `sound-effect-tool.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/sound_automate_tool.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod sound_automate_tool;` (when merging, keep every such line)
- new `packages/core/src/sound-automate-tool.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./sound-automate-tool.js`, `./sound-effect-tool.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("sound_automate_tool", cases)`; always it compares `readGolden("sound_automate_tool")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/sound_automate_tool.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/sound_automate_tool.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/sound-automate-tool.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/sound_automate_tool.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test sound_automate_tool` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.
This source touches the disk, the network or programs. Port the decisions, arguments and texts; put the calls behind a small trait, and test with a fake. No real network or program in a test. A delete never leaves the folder it was given.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
