# R246: attachment_read (group turns, task CP-06, executor: Codex)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below.
TypeScript source and what to port:
  - `packages/core/src/attachments.ts`: `ReadAttachments`, `readAttachments` and what it calls in the file (cases in `attachments.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/attachment_read.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod attachment_read;` (when merging, keep every such line)
- new `packages/core/src/attachment-read.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("attachment_read", cases)`; always it compares `readGolden("attachment_read")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/attachment_read.jsonl` (written by that test with the flag, never by hand; commit it). Never overwrite a fixture that exists
- new `apps/kesherd/crates/kesher-core/tests/attachment_read.rs`: the comparison test

## Done when (check)
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/attachment-read.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data and temporary folders only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/attachment_read.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test attachment_read` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
A file is read only inside the given roots, after links are resolved; keep every size and count limit. Media transcription and frames are a trait with a fake. `kesher-core/src/attach_outline.rs` is ported: use it.

## Rules
- No new library and no change to any `Cargo.toml`. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern` (`{B}` for `\b`). Hebrew text stays byte for byte.
- No approvals, keys or running programs: calls to disk outside the given folders, the network, a model or a program go behind a small trait, tested with a fake. A delete never leaves the folder it was given.
- No other files. Nothing in the app calls the new module. No internet, no downloads.
- Identical to the TypeScript, including texts and key order, except where this card says otherwise. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
