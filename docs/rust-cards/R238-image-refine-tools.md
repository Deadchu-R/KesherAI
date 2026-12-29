# R238: image_refine_tools (part TO4.7, task LIB-23, executor: Codex)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below. Needs tasks LIB-17 and LIB-18. The pixel math may be in packages/shared: port what this file calls. Pictures go through `kesher_tools::pictures` (task LIB-13): use its functions, do not call `image` or `fast_image_resize` directly.
TypeScript source and what to port:
  - `packages/core/src/image-refine-tools.ts`: `MAX_BRUSH_POINTS`, `parseBrush`, `REFINE_EDGE_NOTE`, `MAX_REFINE_PIXELS`, `refineEdge`, `refineEdgeTool` (cases in `image-refine.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-tools/src/image_refine_tools.rs`
- `apps/kesherd/crates/kesher-tools/src/lib.rs`: add only `pub mod image_refine_tools;` (when merging, keep every such line)
- new `packages/core/src/image-refine-tools.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./image-refine-tools.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("image_refine_tools", cases)`; always it compares `readGolden("image_refine_tools")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/image_refine_tools.jsonl` (written by that test with the flag, never by hand; commit it). Never overwrite a fixture that exists
- new `apps/kesherd/crates/kesher-tools/tests/image_refine_tools.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/image-refine-tools.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("../../kesher-core/tests/fixtures/image_refine_tools.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-tools --test image_refine_tools` and `cargo clippy -p kesher-tools --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.
If the source touches the disk, the network or programs: port the decisions, arguments and texts, put the calls behind a small trait, and test with a fake. A delete never leaves the folder it was given.
Own pixel math on raw RGBA is ported exactly and compared byte for byte on tiny made-up pictures. What `sharp` did (decode, resize, encode) may differ slightly: compare sizes, rectangles and arguments, not the encoded bytes.

## Rules
- No new library and no change to any `Cargo.toml`. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet, no downloads.
- Identical to the TypeScript, including texts and key order, except where this card says otherwise. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
