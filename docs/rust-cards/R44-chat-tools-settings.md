# R44: chat_tools_settings (part TO5.1, task TO-22, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 236 lines).
TypeScript source and what to port:
  - `packages/core/src/chat-tools-settings.ts`: `SETTABLE`, `currentSetting`, `applySetting`, `settingsTool` (cases in `chat-tools-settings.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-tools/src/chat_tools_settings.rs`
- `apps/kesherd/crates/kesher-tools/src/lib.rs`: add only `pub mod chat_tools_settings;` (when merging, keep every such line)
- new `packages/core/src/chat-tools-settings.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./chat-tools-settings.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("chat_tools_settings", cases)`; always it compares `readGolden("chat_tools_settings")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/chat_tools_settings.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-tools/tests/chat_tools_settings.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/chat-tools-settings.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("../../kesher-core/tests/fixtures/chat_tools_settings.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-tools --test chat_tools_settings` and `cargo clippy -p kesher-tools --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
