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

### RT-86: Keep a late grab refusal from cancelling the next scene drag
Size S · Who ANY · Paths plugins/model-editor/ui/editor.js, plugins/model-editor/ui/room-drag.js, plugins/model-editor/ui/room-drag.test.mjs
Check: pnpm -s typecheck && pnpm -s lint
From w-0nbc8rp1yil. The editor already sends live transforms and draws lock chips. In `plugins/model-editor/ui/editor.js`, bind the asynchronous grab refusal to the drag that issued it. Extract that small request handler into `plugins/model-editor/ui/room-drag.js` and test it in `plugins/model-editor/ui/room-drag.test.mjs` with deferred fake bridge replies. Verify that a refusal for drag A after drag B starts leaves B alone, and that a refusal for the current drag still marks it clashed and reports the existing message. Run `node --test plugins/model-editor/ui/room-drag.test.mjs`.

### RT-87: Score a recorded batch of model answers offline
Size S · Who ANY · Paths packages/core/src/bench-set.ts, packages/core/src/bench-set.test.ts
Check: pnpm -s typecheck && pnpm -s lint
From w-05feig3mc3p (K62 benchmark code). Add a pure scorer to `packages/core/src/bench-set.ts` for one run of a model sweep, using `BENCH_SET` and `benchRight`. Accept answers keyed by their zero-based question index and return correct, answered and total counts. In `packages/core/src/bench-set.test.ts`, cover out-of-order answers, an absent question, an out-of-range index and an answer whose thinking block contains the only correct text. Run `node --conditions=source --import tsx --test packages/core/src/bench-set.test.ts` with synthetic answers.
