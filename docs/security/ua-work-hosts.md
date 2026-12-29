# Security review: unattended work in kesherd (UA-28, UA hosts)

My own review of my own code, not an independent one. 29.12.

Scope: `apps/kesherd/crates/kesher-core/src/work/`, `src/port/work_owner.rs`, `packages/core/src/kesherd-work.ts`.

## What can start something
- `NightHost` can ask the task engine to start or move a task; `WatchdogHost` can ask the app to resume self-work.
  Nothing in the program builds either host, and no loop is added to `Loops`.
- Even when built: a loop runs only while the app holds a fresh lease for it (45 s) and this kesherd has the lock file.
- Nothing here runs a program, opens a connection, pushes, merges or releases.

## Checked
- Both sides feeding at once: the app decides not to start a loop before it sends the hand-over, and keeps that
  decision when the answer is lost. A lost answer can leave a loop with nobody (safe side), never with both. kesherd's
  lease is shorter than the app's shortest loop interval, so an app started again does not overlap the old lease.
- Fail closed: no settings copy turns the self-check off; an unclear `busy` answer is busy; an unknown run status or
  executor is an error; a task without a readable body counts as sensitive; engine methods that are not built answer
  an error, so nothing is started on a guess.
- The new host call names (`selfWork.*`, `sync.*`) are refused by the real app link until they are listed there.
- No token or key is read, held or written. The lock file is empty.

## Open before it is served
- The two routes need rules in `guard::RULES`; `release` must be allowed to the app on this computer only.
- The app renews the lease every 15 s; a kesherd that restarts forgets it, and the loop rests until the app restarts.
