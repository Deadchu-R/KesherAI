# Ready tasks

Small tasks that a coding agent can start now. KesherAI's work feeder (packages/core/src/work-feeder.ts) reads this file
from `main` every 5 minutes and hands the tasks to Codex, GhostCLI and Claude Code when one of them is free. These come
before the items of docs/WORK_LIST.md. When nothing is left here and nothing in the work list is ready, the feeder asks
one agent to write the next ones.

## Format

```
### RT-1: Title of the task
Size S · Who ANY · Paths apps/kesherd/**
Check: pnpm -s typecheck && pnpm -s lint
What to build, the exact files, and how to see that it works.
```

- Id: `RT-` and a number that goes on from the last one. Never reuse an id: a task is made once per id.
- `Size S|M`. `Who ANY|CLAUDE` (`CLAUDE`: sign-in, keys, permissions, deleting, running programs: only Claude Code).
- `Paths` (optional): where it may write, inside the inbox's allowed paths. `Check` (optional): only commands on the inbox's list.
- One task = one place in the code and its test, at most a few hours, with no decision of the owner, no device, no install,
  and nothing another task here must finish first.
- Start the text with `DONE` when it is built (or delete the block).
- No personal details (emails, user names, personal paths).

## Tasks

### RT-50: K129 heavy gate: golden test of the order and decisions
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/engines/heavy.rs
Check: pnpm -s typecheck && pnpm -s lint
Compare `engines/heavy.rs` (enter, cancel, release, set_pressure, low_memory) with `packages/core/src/heavy-gate.ts`. Add one
node-free `#[test]` in heavy.rs that runs a fixed sequence of enter, cancel and release calls and checks the order of the
running and waiting labels against what heavy-gate.ts does for the same sequence (read the TS code, do not run it). If a
case differs, do not change the TS: name it in the report. Test: the new `#[test]` in heavy.rs.

### RT-51: K129 heavy route: golden test of the routing decisions
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/engines/heavy_route.rs
Check: pnpm -s typecheck && pnpm -s lint
Compare the routing in `engines/heavy_route.rs` with `packages/core/src/heavy-route.ts`. List each branch of the TS
function in a comment-free test table; add a `#[test]` in heavy_route.rs for each branch that has no test yet. Do not
change behaviour. Test: the `#[test]` functions in heavy_route.rs.

### RT-52: K129 heavy jobs: golden test of the job order
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/engines/heavy_jobs.rs
Check: pnpm -s typecheck && pnpm -s lint
Compare `engines/heavy_jobs.rs` with `packages/core/src/heavy-jobs.ts`. Add a `#[test]` in heavy_jobs.rs that feeds the
same job list through both and checks the same start order and the same skipped jobs (the TS result is written by hand
into the test from reading heavy-jobs.ts). Do not change behaviour. Test: the new `#[test]` in heavy_jobs.rs.

### RT-53: K129 heavy folder: golden test of the folder rules
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/engines/heavy_folder.rs
Check: pnpm -s typecheck && pnpm -s lint
Compare `engines/heavy_folder.rs` with `packages/core/src/heavy-folder.ts`. Add a `#[test]` in heavy_folder.rs for each
path rule of the TS file that has no test yet (name the rule in the test name). Do not change behaviour.
Test: the new `#[test]` functions in heavy_folder.rs.

### RT-54: K129 heavy app: golden test of the app's gate
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/engines/heavy_app.rs
Check: pnpm -s typecheck && pnpm -s lint
Compare `engines/heavy_app.rs` with `packages/core/src/heavy-app.ts`. Add a `#[test]` in heavy_app.rs for each decision
of heavy-app.ts that has no test yet (name the decision in the test name). Do not change behaviour.
Test: the new `#[test]` functions in heavy_app.rs.

### RT-55: K97 queue file: test that a damaged file is never written over
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/tasks/queue_file.rs
Check: pnpm -s typecheck && pnpm -s lint
`tasks/queue_file.rs` is the task store over the queue file. Its rule: a damaged file is never written over. Search the
file for an existing test of that rule; if there is none, add one `#[test]`: write a damaged file to a temp folder, call
put and remove, and check the file bytes are unchanged and an error is returned. Do not change the store.
Test: the new `#[test]` in queue_file.rs.

### RT-56: K99 project assets: check the list and prefab routes against TypeScript
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/port/project_assets.rs
Check: pnpm -s typecheck && pnpm -s lint
Compare `port/project_assets.rs` with `packages/core/src/project-assets.ts` for the list rule (which folders are
skipped and how the sorting works). Add a `#[test]` in project_assets.rs for each rule that has no test yet. Do not
change behaviour. Test: the new `#[test]` functions in project_assets.rs.
