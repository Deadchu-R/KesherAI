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

### RT-98: Storage clean: the last measurement answers with its time
Size S · Who ANY · Paths packages/core/src/routes/storage.ts, its test (a new `packages/core/src/routes/storage-clean.test.ts`)
Check: pnpm -s typecheck && pnpm -s lint
`GET /api/storage/clean` (routes/storage.ts, about line 142) keeps the sizes in the `measured` map but answers only `{ spots }`.
Add `measuredAt` (ms epoch, the time of the measurement) to the answer, kept per spot or for the whole answer, and set it
where `measured` is filled. Test: the answer carries a `measuredAt` close to the call time, and it is a number, not a string.
Do not change the walk or the 35 s limit.

### RT-99: Storage clean: a second open answers the last measurement without walking
Size S · Who ANY · Paths packages/core/src/routes/storage.ts, its test (`packages/core/src/routes/storage-clean.test.ts`)
Check: pnpm -s typecheck && pnpm -s lint
In `GET /api/storage/clean` (routes/storage.ts, about line 142), when `measured` already holds the sizes of the spots, answer
them at once with their `measuredAt` and do not walk again. Walk only when there is no measurement, or when the request has
`?fresh=1`. Keep the POST path as it is: after a clean, `measured` entries are deleted (line 156), so the next GET walks.
Test: a second GET does not call the sizes function (use a counter in a fake), and after a POST clean the next GET walks.

### RT-100: Storage clean: the walk stops when the page closes
Size M · Who ANY · Paths packages/core/src/pc-clean.ts, packages/core/src/routes/storage.ts, its test (`packages/core/src/routes/storage-clean.test.ts`)
Check: pnpm -s typecheck && pnpm -s lint
`measureSpots` (pc-clean.ts, line 101) takes an optional `AbortSignal` and passes it on to the sizes function. In
`GET /api/storage/clean` (routes/storage.ts), abort it when the request's connection closes (`req.raw` `close`, not the
reply's finish). An aborted measurement returns nothing and keeps the old `measured` values. Do not change the 35 s limit.
Test: calling measureSpots with an already aborted signal does not call the sizes function to the end (a fake that
records the abort).

### RT-101: Slow reads: count the slow routes and show them on the Health page
Size M · Who ANY · Paths packages/core/src/perf-monitor.ts, packages/core/src/perf-monitor.test.ts, the Health page file in apps/web/src (search for the page that shows the `/api/health` data; keep the change in its one file)
Check: pnpm -s typecheck && pnpm -s lint
`slowRouteLine` (perf-monitor.ts, line 85) writes one `[perf] slow route=` line per slow answer, and `logSlowRoutes` (line 131)
calls it. Keep a count and the worst time per route pattern in memory (no ids, no query strings; the pattern is already
the route name), add a function that returns them sorted by count, and show the top five on the Health page as one line
of text with the route, the count and the worst time. Texts in Hebrew and English in the page's existing locale files.
Test: after three slow answers of one route, the function returns that route with count 3 and the worst time.

### RT-102: Route limit test: a route that sleeps fails the check
Size S · Who ANY · Paths packages/core/src/route-limit.test.ts (new)
Check: pnpm -s typecheck && pnpm -s lint
Write one test file that builds a small Fastify app (as the other core tests do) with two GET routes: one answers at once,
one waits 2 s before it answers. Measure each with `app.inject` and assert that the fast one is under 1 s and that the
slow one is over 1 s, so the check (warm limit 1 s) fails on it. Use a short helper in the same file, not a new module.
This is the first step of the screen-route limit test; do not read the real data folder and do not add a route to the app.
</content>
