# R337: DetectEngine over a whisper server call (R97 rest) (executor: Codex)

**Prerequisites:** none

## Goal
`DetectEngine` in `lang_detect.rs` has no real implementation. Write one over a small new trait that takes a WAV and a language and returns the server's reply text; port the reading of the reply (languages and probabilities, errors) from the TypeScript that `lang_detect.rs` names. The trait has only a fake in the test: no HTTP, no program. The real transport waits for review.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/whisper_detect.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod whisper_detect;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/whisper_detect.rs`
- new `packages/core/src/whisper-detect.identity.test.ts`: builds the cases from the TypeScript and writes or compares golden `whisper_detect` with `tools/identity/golden.mjs` (flag `KESHER_GOLDEN_WRITE=1`, as card R106)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/whisper_detect.jsonl` (written by that test, never by hand)

## Done when
- Rust replays every case of the fixture with the same output, key order included. Edge cases: empty, wrong type, Hebrew, zero and very large sizes.
- `node --conditions=source --import tsx --test packages/core/src/whisper-detect.identity.test.ts` passes without the flag.
- In `apps/kesherd`: `cargo test -p kesher-core --test whisper_detect` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
