# R15: free_cloud_catalog (part KS3, phase 1, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: The free cloud providers table, account id and address checks, the paid-model refusal and model list parsing.
TypeScript source (about 222 lines) and what to port:
  - `packages/core/src/free-cloud-catalog.ts`: `freeProvider`, `validAccountId`, `freeBaseUrl`, `paidModelReason`, `parseModelList`, `modelListUrl`, `FREE_PROVIDERS`, `FREE_PROVIDER_IDS` (cases in `free-cloud-catalog.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/free_cloud_catalog.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod free_cloud_catalog;` (when merging, keep every such line)
- new `packages/core/src/free-cloud-catalog.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./free-cloud-catalog.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("free_cloud_catalog", cases)`; always it compares `readGolden("free_cloud_catalog")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/free_cloud_catalog.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/free_cloud_catalog.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/free-cloud-catalog.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/free_cloud_catalog.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test free_cloud_catalog` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Also port `isTextModelId` from `packages/shared/src/text-models.ts` inside your file. Copy the table texts exactly (Hebrew too). No network, no keys.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
