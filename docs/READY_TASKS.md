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

### RT-26: K62 fake-program replay helper for the llama-bench argv
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/port/engine_models.rs
Check: pnpm -s typecheck && pnpm -s lint (then `cargo test -p kesher-core engine_models` in apps/kesherd)
K62 leaves the routes that start llama programs in TypeScript until a replay test exists. Search engine_models.rs and
calibrate_bench.rs for how llama-bench is started, then add a test helper in engine_models.rs's tests module that runs a
small fake program (a file in the test's temp folder) and records its argv, env and stdin. Add one test that checks the
recorded argv of a fake llama-bench run. Do not change the routes.

### RT-27: K61 test that auto-setup size 0 removes the starter model
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/port/engine_run.rs
Check: pnpm -s typecheck && pnpm -s lint (then `cargo test -p kesher-core engine_run` in apps/kesherd)
`PUT /api/engines/auto-setup` in engine_run.rs treats a size of 0 as "remove the starter model" (KESHERD.md, K61 notes).
Search for the handler and any existing tests. Add one test in engine_run.rs that sends size 0 and checks the starter
model's setting is gone, and one that sends a positive size and checks it is kept. Do not change the handler unless
the test shows it differs from the note; then report it instead.

### RT-28: K65 test that the play-test stub declines a missing plan
Size S · Who ANY · Paths apps/kesherd/crates/kesher-core/src/port/unreal_tests.rs
Check: pnpm -s typecheck && pnpm -s lint (then `cargo test -p kesher-core unreal_tests` in apps/kesherd)
`GET /api/unreal/play-tests/stub` (unreal_tests.rs, `stub`) answers through `unreal_plan.rs`. Search `fn stub` and the
plan reader. Add a test in unreal_tests.rs's tests module (create the module if it is missing) that asks for a stub
of a project with no plan and checks the request is declined, the same way the other routes in that file decline.

### RT-29: K67 test that game inspector files decline Unreal projects
Size S · Who ANY · Paths apps/kesherd/crates/kesher-core/src/port/games.rs
Check: pnpm -s typecheck && pnpm -s lint (then `cargo test -p kesher-core games` in apps/kesherd)
`GET /api/games/inspect/files` (games.rs, `inspect_files`) covers Unity and Godot only; Unreal is declined (KESHERD.md,
K67). Search `fn inspect_files` and the engine check it uses. Add a test in games.rs's tests module (create the module if
it is missing) that asks for an Unreal project and checks the answer is a decline, and one for a Godot project that
checks it is served.

### RT-30: K68 test that the game source definition declines unknown engines
Size S · Who ANY · Paths apps/kesherd/crates/kesher-core/src/port/game_source.rs
Check: pnpm -s typecheck && pnpm -s lint (then `cargo test -p kesher-core game_source` in apps/kesherd)
`GET /api/games/source/definition` (game_source.rs, `definition`) reads the engine's rules through `rules`. Add one test
in game_source.rs's tests module that asks for a definition with an unknown engine and checks it is declined, the way
the TypeScript route in packages/core/src/routes/game-source.ts answers. Do not change the route.
