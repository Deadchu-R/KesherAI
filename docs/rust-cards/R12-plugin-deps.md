# R12: plugin_deps (part CX2, phase 1, executor: Claude Code)

## Goal
Port to Rust, as a library nothing calls yet: Plugin dependencies: parsing the list, the version range check, the state table and the install plan.
TypeScript source (about 184 lines) and what to port:
  - `packages/core/src/plugin-deps.ts`: `parseDependencies`, `satisfies`, `checkDependencies`, `planInstall` (cases in `plugin-deps.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/plugin_deps.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod plugin_deps;` (when merging, keep every such line)
- new `packages/core/src/plugin-deps.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./plugin-deps.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("plugin_deps", cases)`; always it compares `readGolden("plugin_deps")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/plugin_deps.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/plugin_deps.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/plugin-deps.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/plugin_deps.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test plugin_deps` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
The version check is written by hand (no semver library). Cover every range form the TypeScript accepts, and cycles.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
