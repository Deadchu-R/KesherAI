# R12: plugin_deps (part CX2, phase 1, executor: Claude Code)

## Goal
Port to Rust, as a library nothing calls yet: Plugin dependencies: parsing the list, the version range check, the state table and the install plan.
TypeScript source (about 184 lines) and what to port:
  - `packages/core/src/plugin-deps.ts`: `parseDependencies`, `satisfies`, `checkDependencies`, `planInstall` (cases in `plugin-deps.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/plugin_deps.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod plugin_deps;` (when merging, keep every such line)
- new `tools/identity/fixtures/plugin-deps.ts`: calls the TypeScript and writes the cases with `writeGolden("plugin_deps", cases)`
- new `apps/kesherd/crates/kesher-core/tests/fixtures/plugin_deps.jsonl` (made by the generator, never by hand)
- new `apps/kesherd/crates/kesher-core/tests/plugin_deps.rs`: the comparison test

## Done when
- `node --conditions=source --import tsx tools/identity/fixtures/plugin-deps.ts` writes the fixture (made-up data only).
- The test reads it with `include_str!("fixtures/plugin_deps.jsonl")` and Rust gives the same result for every case.
- Every exported function has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test plugin_deps` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
The version check is written by hand (no semver library). Cover every range form the TypeScript accepts, and cycles.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; if it is already there, stop and report where.
