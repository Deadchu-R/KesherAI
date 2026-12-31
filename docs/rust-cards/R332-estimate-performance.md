# R332: Port of estimateFit, gpuBandwidth and estimatePerformance (R91 rest) (executor: GhostCLI)

**Prerequisites:** none

## Goal
Port `estimateFit`, `appleBandwidth`, `gpuBandwidth` and `estimatePerformance` from `packages/downloads/src/hardware.ts`. The hardware facts are an input; nothing is detected.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/estimate_performance.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod estimate_performance;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/estimate_performance.rs`
- new `packages/core/src/estimate-performance.identity.test.ts`: builds the cases from the TypeScript and writes or compares golden `estimate_performance` with `tools/identity/golden.mjs` (flag `KESHER_GOLDEN_WRITE=1`, as card R106)
- new `apps/kesherd/crates/kesher-core/tests/fixtures/estimate_performance.jsonl` (written by that test, never by hand)

## Done when
- Rust replays every case of the fixture with the same output, key order included. Edge cases: empty, wrong type, Hebrew, zero and very large sizes.
- `node --conditions=source --import tsx --test packages/core/src/estimate-performance.identity.test.ts` passes without the flag.
- In `apps/kesherd`: `cargo test -p kesher-core --test estimate_performance` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
