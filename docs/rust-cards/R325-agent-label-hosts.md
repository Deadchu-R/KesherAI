# R325: Real hosts for agent labels and project agents (LabelIo, ProjectAgentIo) (executor: Antigravity)

**Prerequisites:** none

## Goal
Today `LabelIo` and `ProjectAgentIo` in `apps/kesherd/crates/kesher-core/src/agent_labels.rs` has no real implementation, so the library cannot be wired. Write one over real files. The TypeScript that does the same work is `packages/core/src/agent-labels.ts`: same file names, same bytes, same behaviour when a file is missing or broken. `changed` and `warn` are callbacks given to the constructor. See also `packages/core/src/agents.ts` for the project agent files.

## Files (only these)
- new `apps/kesherd/crates/kesher-core/src/agent_labels_disk.rs`
- `apps/kesherd/crates/kesher-core/src/lib.rs`: add only `pub mod agent_labels_disk;` (on merge keep every such line)
- new `apps/kesherd/crates/kesher-core/tests/agent_labels_disk.rs`

## Done when
- A test in a temporary folder covers: missing file, write then read, a broken file, Hebrew text, and that a failed write leaves the old file whole.
- Paths come from the constructor or from the trait's arguments; nothing is read from the environment or the user's home.
- In `apps/kesherd`: `cargo test -p kesher-core --test agent_labels_disk` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
