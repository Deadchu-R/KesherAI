# R224: docx_read (part SD4.3, task LIB-05, executor: PC Claude Code)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below. Own code over `crate::zip` in place of `mammoth`; no Word library.
TypeScript source and what to port:
  - `packages/core/src/docx-io.ts`: `MAX_DOCX_BYTES`, `DOCX_MIME`, `guardDocxPath`, `docxToMarkdown`, `docxLossyFeatures`, `isRtlText`, `imageInfo`, `dataUrlImage` (cases in `docx-io.test.ts`, `docx-fidelity.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/docx_read.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod docx_read;` (when merging, keep every such line)
- new `packages/core/src/docx-read.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./docx-io.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("docx_read", cases)`; always it compares `readGolden("docx_read")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/docx_read.jsonl` (written by that test with the flag, never by hand; commit it). Never overwrite a fixture that exists
- new `apps/kesherd/crates/kesher-core/tests/docx_read.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/docx-read.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/docx_read.jsonl")` and Rust gives the same result for every case.
- The made-up `.docx` files of the cases are built by the TypeScript test (with the `docx` library the app has) and kept in the fixture as base64.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test docx_read` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.
If the source touches the disk, the network or programs: port the decisions, arguments and texts, put the calls behind a small trait, and test with a fake. A delete never leaves the folder it was given.
`mammoth` decides the Markdown today: match its output for headings, lists, tables, links, bold, italic, pictures and right-to-left text. A damaged or hostile file (bad XML, deep nesting, huge part) is an error, never a panic.

## Rules
- No new library and no change to any `Cargo.toml`. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet, no downloads.
- Identical to the TypeScript, including texts and key order, except where this card says otherwise. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
