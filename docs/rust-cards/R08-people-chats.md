# R08: people_chats (part SD2, phase 1, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: Parsing exported WhatsApp text and Instagram JSON, chat statistics and the slug. NOT `writePeopleChat` (it writes files).
TypeScript source (about 192 lines) and what to port:
  - `packages/core/src/people-chats.ts`: `parseWhatsApp`, `parseInstagram`, `chatStats`, `chatSlug` (cases in `people-chats.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/people_chats.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod people_chats;` (when merging, keep every such line)
- new `packages/core/src/people-chats.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./people-chats.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("people_chats", cases)`; always it compares `readGolden("people_chats")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/people_chats.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/people_chats.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/people-chats.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/people_chats.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test people_chats` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Made-up names only. Cases: day-first, month-first and year-first dates, am/pm, multi-line messages, Hebrew, the Latin-1 fix.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
