# Security review: unattended work in kesherd (UA-28, UA hosts)

My own review of my own code, not an independent one. 29.12.

Scope: `apps/kesherd/crates/kesher-core/src/work/`, `src/port/work_owner.rs`, `packages/core/src/kesherd-work.ts`.

## What can start something
- `NightHost` can ask the task engine to start or move a task; `WatchdogHost` can ask the app to resume self-work.
  `kesherd --task-engine` seats both loops (`work/seat.rs`). Without that flag both routes and the host channel decline.
- A loop runs only while all of these hold: the app handed it over and renews the lease (45 s), this kesherd has the lock
  file, the settings copy hands the inbox to kesherd (`engine` is `kesherd`), and the engine does everything the loop
  asks of it (`ENGINE_BUILT`). **Today the last one is false for both loops**, so nothing is offered and nothing runs.
- Nothing here runs a program, opens a connection, pushes, merges or releases.

## Routes opened (`guard_rules/agents.rs`)
- `GET /api/work/owner`, `POST /api/work/release`: the token, and `x-kesher-by: pc` (written by the app itself; the
  app has no route that forwards these, so a paired device cannot reach them). They name loops, never a path.
- `POST /v1/work-host`: the token. It takes answers only to calls kesherd made, of the group's own table (`work/link.rs`):
  `notify`, `busy`, `selfWork.run`, `selfWork.restart`.
- The app answers calls only after it sent a hand-over, and only those four names.

## Checked
- Both sides feeding at once: the app decides not to start a loop before it sends the hand-over, and keeps that
  decision when the answer is lost. A lost answer can leave a loop with nobody (safe side), never with both. kesherd's
  lease is shorter than the app's shortest loop interval, so an app started again does not overlap the old lease. The
  owner's lock is not held while a loop runs, so a slow call never stops a renewal.
- Fail closed: no settings copy turns the self-check off; an unclear `busy` answer is busy; an unknown run status or
  executor is an error; a task without a readable body counts as sensitive; engine methods that are not built answer
  an error, so nothing is started on a guess.
- The work list store's `sync.*` calls are in no table and have no app handler: nothing writes.
- No token or key is read, held or written. The lock file is empty.

## For the reviewer (not the author)
- `work/seat.rs`: that `ENGINE_BUILT` names only what `tasks/engine.rs` really does, and that `NEEDS` misses nothing a
  loop writes through.
- That no app route forwards a caller's request to `/api/work/*` or `/v1/work-host`.
- `routes/self-work.ts`: `selfWork.restart` starts self-work; it is the app's own watchdog code.

## Open before a loop can move
- The engine lacks `workList`, `claudeIdle`, `startOnClaude`, `executorOpen`, `reassign`, `localQueuedCount` and
  `releaseLocalQueue`; the app does not select kesherd's engine yet (TR11) and does not start it with `--task-engine`.
- The app asks once at its start: the settings copy must reach kesherd before that, or the app keeps the loops.
- The app's night report caches the actions file once read, so it would not show what kesherd's check adds after.
- The app renews the lease every 15 s; a kesherd that restarts forgets it, and the loop rests until the app restarts.
