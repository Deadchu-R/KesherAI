# Rust split

| Card | Task | Part | State |
| --- | --- | --- | --- |
| R203 | CX-30 | `update_drain` (`update-drain.ts`, `update-waits.ts` with `updateWaitsOf`) in `kesher-core/src/update_drain.rs` | Done: library, identity test (`update-drain.identity.test.ts`), fixture `update_drain.jsonl`, `tests/update_drain.rs`. Own switch `UpdateDrainSwitch` (`KESHER_RUST_UPDATE_DRAIN=1`), off by default; nothing in the app calls it, the app keeps its TypeScript path. |
