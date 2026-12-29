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

### RT-110: Reuse the hardware probe for GET /api/hardware
Size S · Who CLAUDE · Paths packages/core/src/routes/system.ts, packages/core/src/routes/system-hardware.test.ts
Check: pnpm -s typecheck && pnpm -s lint
NS4 (K82). In `packages/core/src/routes/system.ts`, use the existing `detectHardwareCached` for `/api/hardware`.
In `packages/core/src/routes/system-hardware.test.ts`, inject a fake hardware reader through the route registration and
a controllable probe promise. Use Fastify injection to verify the current response shape and that a warm read returns
within one second without waiting for a second probe. Use the shared cache's existing lifetime. Run
`node --conditions=source --import tsx --test packages/core/src/routes/system-hardware.test.ts`.

### RT-111: Keep GPU-check diagnostics responsive on repeat reads
Size S · Who CLAUDE · Paths packages/core/src/routes/engine.ts, packages/core/src/routes/engine.test.ts
Check: pnpm -s typecheck && pnpm -s lint
NS4. In `packages/core/src/routes/engine.ts`, have `/api/engines/gpu-check` use the existing `detectHardwareCached`.
Keep reading the current engine status and log on every request. In `packages/core/src/routes/engine.test.ts`, fake the
hardware reader and engine status. Verify a warm GET returns within one second with the same GPU data and a changed
engine log. Run `node --conditions=source --import tsx --test packages/core/src/routes/engine.test.ts`.

### RT-112: Serve the last PC Health fixes preview while it refreshes
Size S · Who CLAUDE · Paths packages/core/src/routes/health.ts, packages/core/src/pc-health-routes.test.ts
Check: pnpm -s typecheck && pnpm -s lint
NS4 (K81). In `packages/core/src/routes/health.ts`, use the existing `LastReading` for the GET `/api/pc-health/fixes`
preview, following the nearby GPU-program reading. Keep the POST `/api/pc-health/fix` validation on a current context.
In `packages/core/src/pc-health-routes.test.ts`, fake the preview builder and advance the clock. Verify the expired
preview is returned within one second while a single refresh is pending, and the next GET shows the refreshed actions.
Run `node --conditions=source --import tsx --test packages/core/src/pc-health-routes.test.ts`.

### RT-113: Serve the last update check while the app refreshes it
Size S · Who CLAUDE · Paths packages/core/src/routes/library.ts, packages/core/src/routes/library-update-check.test.ts
Check: pnpm -s typecheck && pnpm -s lint
NS4 (K42). In `packages/core/src/routes/library.ts`, keep a short-lived `LastReading` of `s.updater.check()` for GET
`/api/updates`. Read `lastAttempts()` on each response and keep the existing cold 503 behavior. In
`packages/core/src/routes/library-update-check.test.ts`, inject a fake updater and clock. Verify a warm GET returns the
last successful check and current attempts within one second, concurrent warm requests share one pending refresh,
and a failed refresh keeps the last successful result. Run
`node --conditions=source --import tsx --test packages/core/src/routes/library-update-check.test.ts`.

### RT-114: Reuse the last drive list on the Storage page
Size S · Who CLAUDE · Paths packages/core/src/routes/storage.ts, packages/core/src/routes/storage-drives.test.ts
Check: pnpm -s typecheck && pnpm -s lint
NS4 (K81). In `packages/core/src/routes/storage.ts`, use `LastReading` for GET `/api/storage/drives`; use the disk
manager's existing 30-second drive-list lifetime. Keep the scan POST's current drive validation. In
`packages/core/src/routes/storage-drives.test.ts`, inject a fake drive probe and clock. Verify a warm GET returns the
last drive list, `home` and the latest scan summary within one second while one refresh is pending, then shows a
removed drive disappearing after refresh. Run
`node --conditions=source --import tsx --test packages/core/src/routes/storage-drives.test.ts`.

### RT-115: Keep inbox state polling from waiting on dispatch history
Size M · Who ANY · Paths packages/core/src/inbox-runner.ts, packages/core/src/inbox-runner.test.ts
Check: pnpm -s typecheck && pnpm -s lint
NS4. In `packages/core/src/inbox-runner.ts`, let `state()` use the last dispatch order while a single page-triggered
refresh reads `dispatchStats()` and `dispatchHours()`. Preserve the awaited refresh at queue-mutation call sites and
guard against a pending page refresh restoring order after dispatch is disabled. In `packages/core/src/inbox-runner.test.ts`,
hold the fake run-store reads open and verify a repeat state read returns the previous order within one second, only
one page refresh is started, and disabling dispatch clears the order even after the pending read resolves. Run
`node --conditions=source --import tsx --test packages/core/src/inbox-runner.test.ts`.

### RT-116: Publish freshness for the MFT index while the journal watch is active
Size S · Who CLAUDE · Paths tools/kesher-disk-scan/src/main.rs
Check: pnpm -s typecheck && pnpm -s lint
NS6 (K80/K81). In `tools/kesher-disk-scan/src/main.rs`, atomically publish a small companion record after a successful
USN watch poll. Include the index generation (`at`) it describes and a short expiry based on the existing poll interval.
Renew it on successful idle polls as well. A one-shot scan and the final write on watch exit must never advertise a new
live generation. Keep the fixture tests in the existing test module in that file. Use a fake clock and temporary files
to verify renewal, expiry, and that a record for an older generation cannot qualify a replacement index. Run
`cargo test --offline --manifest-path tools/kesher-disk-scan/Cargo.toml` with no scanner or NTFS volume required.
