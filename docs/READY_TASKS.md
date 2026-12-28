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

### RT-74: Show the slowest read routes on PC Health
Size M · Who ANY · Paths packages/core/src/perf-monitor.ts, packages/core/src/perf-monitor.test.ts, packages/core/src/routes/health.ts, apps/web/src/pages/HealthPage.tsx
Check: pnpm -s typecheck && pnpm -s lint
From NS2 (w-271opqnjl66, K82 keeps live Health in the app). In `packages/core/src/perf-monitor.ts`, use the existing slow-response hook and threshold to count slow GETs by registered route pattern for the current process, with a bounded list and the worst elapsed time per route. Skip unmatched requests for the counter so raw addresses, ids and query strings cannot appear in the snapshot. Return the snapshot with `GET /api/pc-health` in `packages/core/src/routes/health.ts` and show a compact Hebrew/English list in `apps/web/src/pages/HealthPage.tsx` when there are entries.
Extend `packages/core/src/perf-monitor.test.ts` to check that two ids on one route accumulate into one entry with the correct count and maximum, and that fast, streaming and unmatched requests do not enter it. Run `node --import tsx --test packages/core/src/perf-monitor.test.ts`. Check that long route patterns can wrap at 390 px and stay left-to-right under Hebrew labels.

### RT-75: Use the shared Card for chat media previews
Size S · Who ANY · Paths apps/web/src/MediaSurface.tsx
Check: pnpm -s typecheck && pnpm -s lint
From the shared components item (w-05f5fsd9i3x). In `apps/web/src/MediaSurface.tsx`, use `Card` from `ui/Look` with `variant="bare"` for the wrappers of `VideoCard` and `SoundCard`. Keep the `item-card media-card` classes and pass through each existing ref so offscreen previews still wait to prepare. Run `node --conditions=source --import tsx --test apps/web/src/media-surface.test.ts apps/web/src/hand-made-copies.test.ts` and confirm that the ratchet reports two fewer raw cards from this change. Check that the play controls and accessible names are preserved.

### RT-76: Use the shared Switch for routine activation
Size S · Who ANY · Paths apps/web/src/Routines.tsx
Check: pnpm -s typecheck && pnpm -s lint
From the shared components item (w-05f5fsd9i3x). In `apps/web/src/Routines.tsx`, replace the raw activation checkbox in the routine list with `ui/Switch`. Use the routine name in the accessible label so each switch is identifiable by keyboard. Keep the existing save call and its enabled flag. Run `node --conditions=source --import tsx --test apps/web/src/hand-made-copies.test.ts packages/core/src/routines.test.ts`. The ratchet should report one fewer raw checkbox from this change. With a fixture routine, check that Space toggles only its enabled flag and the row fits at both narrow and desktop widths.

### RT-77: Use the shared Switch for Study success sounds
Size S · Who ANY · Paths apps/web/src/settings/StudySection.tsx
Check: pnpm -s typecheck && pnpm -s lint
From the shared components item (w-05f5fsd9i3x). In `apps/web/src/settings/StudySection.tsx`, use the shared `Switch` already used by the adjacent View settings for the device-local success-sounds setting. Initialise the controlled value from `studySoundsMuted()` and keep its inverse in sync through `muteStudySounds()` on each toggle. Run `node --import tsx --test apps/web/src/hand-made-copies.test.ts` and confirm one fewer raw checkbox from this change. With local storage, verify both directions and that reopening Study settings reflects the saved choice. No audio playback is needed for the check.

### RT-78: Prepare unpaged inbox summary deltas off the server thread
Size M · Who CLAUDE · Paths packages/core/src/inbox-delta.ts, packages/core/src/inbox-summary-worker.ts, packages/core/src/routes/task-inbox.ts, packages/core/src/routes/task-inbox-load.test.ts
Check: pnpm -s typecheck && pnpm -s lint
From NS7 (w-229wbt09jod, K97). Move the serialization and delta assembly already done by `InboxDeltas.answer()` for unpaged `GET /api/task-inbox?fields=summary` into a dedicated Node worker in `packages/core/src/inbox-summary-worker.ts`. Reuse `InboxDeltas` in `packages/core/src/inbox-delta.ts` so concurrent summary polls share one revision history. Connect only this branch in `packages/core/src/routes/task-inbox.ts`, using the already-shaped response rows and metadata. Reuse the worker across polls, dispose of it when Fastify closes, and use a full summary from the current rows if the worker fails. Keep the existing ETag and delta response rules.
Extend `packages/core/src/routes/task-inbox-load.test.ts` with a synthetic inbox that gets an initial summary, edits and reorders tasks, and polls from the same revision concurrently. Assert the returned changed rows, order and matching ETags for unchanged full polls. Cover worker failure with a fake worker and verify the full response. Run `node --conditions=source --import tsx --test packages/core/src/inbox-delta.test.ts packages/core/src/routes/task-inbox-load.test.ts`. The fixture needs no real agent runs.

### RT-79: Document independent spec checks and docs-to-code gap reporting
Size S · Who ANY · Paths AGENTS.md
Check: pnpm -s typecheck && pnpm -s lint
From w-297rnotray8. Add two rules beside the existing quality guidance in `AGENTS.md`. Before building, have a fresh-eyes agent with the spec and repository access check the spec against the code without the writer's conversation context. Use the same independent check on risky decisions before acting on them. Include a short docs-to-code gap report in the review that names the relevant doc and code locations and states what is missing or disagrees. Verify with `git diff --check` and read the added rules against both requirements in the work-list item.
