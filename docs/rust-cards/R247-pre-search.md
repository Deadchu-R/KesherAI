# R247: pre_search (group turns, task CP-07, executor: Codex)

## Goal
Port to Rust, as a library nothing calls yet: the logic of the TypeScript below.
TypeScript source and what to port:
  - `packages/agent/src/system-tools.ts`: `isSearchQuery`
  - `packages/core/src/conversations.ts`, only the block that sets `aboutProject`, `typed` and `preSearch` before a turn (search for `preSearch`): one pure function from the text, the web flag and the guest flag to `Option<typed words>`

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/pre_search.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod pre_search;` (when merging, keep every such line)
- new `packages/core/src/pre-search.identity.test.ts`: a `node:test` file that builds the cases by calling the TypeScript and `{ readGolden, writeGolden }` from `../../../tools/identity/golden.mjs`. With the environment flag `KESHER_GOLDEN_WRITE=1` it first calls `writeGolden("pre_search", cases)`; always it compares `readGolden("pre_search")` with the cases, each as its `JSON.stringify` text (so key order counts)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/pre_search.jsonl` (written by that test with the flag, never by hand; commit it). Never overwrite a fixture that exists
- new `apps/kesherd/crates/kesher-core/tests/pre_search.rs`: the comparison test

## Done when (check)
- From the repository root, `KESHER_GOLDEN_WRITE=1 node --conditions=source --import tsx --test packages/core/src/pre-search.identity.test.ts` writes the fixture (PowerShell: `$env:KESHER_GOLDEN_WRITE="1"`, run the command, then `Remove-Item Env:KESHER_GOLDEN_WRITE`). Made-up data and temporary folders only.
- The same command without the flag passes.
- The test reads it with `include_str!("fixtures/pre_search.jsonl")` and Rust gives the same result for every case.
- Every listed name has cases: the ones in the TypeScript test, plus edge cases (empty, wrong type, Hebrew).
- In `apps/kesherd`: `cargo test -p kesher-core --test pre_search` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Watch for
`asks_to_browse` is in `chat_tool_groups.rs` and the query writer in `agent/routing.rs` (`search_query_for`): use them. The TypeScript block is inline, so the identity test writes its own copy of those few lines beside the call of `isSearchQuery`; say so in the report. A guest never searches.

## Rules
- No new library and no change to any `Cargo.toml`. JSON: `kesher_base::json`. Regular expressions: `kesher_base::js::pattern` (`{B}` for `\b`). Hebrew text stays byte for byte.
- No approvals, keys or running programs: calls to disk outside the given folders, the network, a model or a program go behind a small trait, tested with a fake. A delete never leaves the folder it was given.
- No other files. Nothing in the app calls the new module. No internet, no downloads.
- Identical to the TypeScript, including texts and key order, except where this card says otherwise. If it looks wrong there, copy it and say so in the report.
- First search `apps/kesherd` for the behaviour; what is already there is not ported again: say where it is.
- If the task does not fit in one run, commit what passes and write which names are left.
