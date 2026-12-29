# R206: lazy_deps (part CX6.3, task CX-33, executor: Antigravity)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below (about 325 lines).
TypeScript source and what to port:
  - `packages/core/src/lazy-deps.ts`: `MissingDependencyError`, `lazyRequire`, `lazyImport` (cases in `lazy-deps.test.ts`)
  - `packages/core/src/native-sync.ts`: `SYNC_FFI_VERSION`, `loadSyncBinding`, `syncAdapter`, `loadSync` (cases in `native-sync.test.ts`)
  - `packages/core/src/optional-deps-lock.ts`: `OPTIONAL_LOCK`, `LEAN_EXCLUDES` (no test file: write the cases yourself)
  - `packages/core/src/optional-deps.ts`: `OPTIONAL_DEPS`, `depIdOf` (cases in `optional-deps.test.ts`)

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/lazy_deps.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod lazy_deps;` (when merging, keep every such line)
- new `packages/core/src/lazy-deps.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript (import from `./lazy-deps.js`, `./native-sync.js`, `./optional-deps-lock.js`, `./optional-deps.js`) and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("lazy_deps", cases)`; always it compares `readGolden("lazy_deps")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/lazy_deps.jsonl` (written by that test with the flag, never by hand; commit it)
- new `apps/kesherd/crates/kesher-core/tests/lazy_deps.rs`: the comparison test

## Done when
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/lazy-deps.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/lazy_deps.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test lazy_deps` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
Copy every regular expression with its flags (`kesher_base::js::pattern`; `{B}` for `\b`). Hebrew text stays byte for byte.

## Rules
- No new library. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern`.
- No other files. No TypeScript in `packages/` changes except the new identity test. Nothing in the app calls the new module. No internet.
- Identical to the TypeScript, including texts and key order. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
