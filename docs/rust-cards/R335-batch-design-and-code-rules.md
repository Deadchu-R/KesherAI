# R335: Design and code rules and endings for Gemini batches (R109 rest) (executor: GhostCLI)

**Prerequisites:** none

## Goal
Port `designRules` (`packages/shared/src/design-agents.ts`), `codeRules` (`code-agents.ts`), `designBatchEnding` and `codeBatchEnding` (`gemini-batch.ts`). `kesher-tools/src/chat_code.rs` has a `code_rules`: check whether it is the same text; if so, say so and keep the two equal by a test case, do not change that crate.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/batch_rules.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod batch_rules;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/batch_rules.rs`
- new `packages/core/src/batch-rules.identity.test.ts`: builds the cases from the TypeScript and writes or compares golden `batch_rules` with `tools/identity/golden.mjs` (flag `KESHER_GOLDEN_WRITE=1`, as card R106)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/batch_rules.jsonl` (written by that test, never by hand)

## Done when
- Rust replays every case of the fixture with the same output, key order included. Edge cases: empty, wrong type, Hebrew, zero and very large sizes.
- `node --conditions=source --import tsx --test packages/core/src/batch-rules.identity.test.ts` passes without the flag.
- In `apps/kesherd`: `cargo test -p kesher-core --test batch_rules` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
