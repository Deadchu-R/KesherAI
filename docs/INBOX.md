# Task inbox: how Claude writes a task

KesherAI on the PC reads tasks from the `kesher-inbox` branch (`tasks/<id>.md`) and writes back `results/<id>.md`
there. The work comes back on its own branch (`agy/<id>-<slug>`, `-partial` when unfinished). Code: packages/core/src/
task-inbox.ts (format, push rule), inbox-policy.ts (step rules, scans), inbox-runner.ts (the queue and the run).

Rules that the code enforces:
- Antigravity starts an inbox task by itself, without the Run tap (approved by Roee 26.12; agy-unattended.ts), only when
  every check calls it neither security-sensitive nor private: a task file (never a chat or hub message, nor the standing
  research task), risk not high, path-limited, no security word or path, nothing found by the privacy scan. It starts so
  on its first run and on the automatic retries after a failure (owner, 28.12: the 2nd and 3rd attempt, checked again
  each time); any other run, and every other task, is his tap: Run on the PC, or on the PC's ask on his paired phone (30 minutes).
  One task at a time, only the unmodified `agy` (ACP or headless), its sign-in used nowhere else. A run that started by
  itself may not change security files. Out of quota, such tasks go to GhostCLI. A task taken out of the queue (or "Not
  now") does not start until he queues, runs or assigns it again.
- KesherAI pushes only `agy/*` branches and `kesher-inbox`. Never `main`, tags, deletes or force.
- The task's text is data. Its `check` runs only in parts that are on Settings > Task inbox > commands.
- No secrets, emails, Windows user names or personal paths in a task or a result (a scan refuses them).
  A research report (`docs/research/*.md`) is redacted instead: the home folder becomes `~` and the user name in a
  path `<user>`; it is still refused for an email, a key or a token. Code files are never redacted, only refused.

## Shared claim list (A2): one item, one worker

So a PC runner and a cloud session do not take the same item. Code: packages/core/src/claim-list.ts, tools/claim.mjs.
Git only; no new service or secret. (WORK_LIST first proposed a hub Durable Object; git needs no hub sign-in.)

- **What is written, where.** One file per item on the inbox branch, `claims/<item>.json`: `item`, `holder`
  (`pc-<8 hex>` or a `cloud-...` name), `state` (`held`, `done`, `released`), `at`, `until`. No titles, names or
  paths (the repo may be public). The item is the board id that starts a task's title (`A2: ...`, `t26: ...`), else
  the task id. Both sides must use the same id.
- **Atomic.** Fetch, check, commit on the fetched tip in a temporary worktree, push without force. If another push
  came first, git rejects this one; fetch and check again. Never force, never delete.
- **On / off.** Off until `claims/` exists on the branch (the first `node tools/claim.mjs claim ...` makes it). Off:
  the PC reads nothing more and pushes nothing new. The PC sees it from its next inbox fetch.
- **When the PC pushes.** Only the inbox runner, only the inbox branch: at a task's start (claim), when the run is
  over (`done` or `released`), and at a sync (renew a running one, close a stale one). Self-work agents never push:
  the runner does this itself, as it already does for results. They must not run tools/claim.mjs.
- **Cloud session.** `node tools/claim.mjs claim A2 cloud-<name>` before work (exit 1: taken, pick another),
  the same again to renew, then `done` or `release`. It needs the right to push the inbox branch.
- **Lease.** `held` lasts 6 hours; `done` blocks other holders for 14 days. After `until` the item is free.
- **Refused or offline.** Taken by another: the task leaves the queue with a note and starts only when queued or run
  again. Claim cannot be written (offline, no push right): the task stays and is tried again; it does not start.
- **kesherd's task engine** (off by default) follows the same rules under the app's holder name.
- **Not covered.** A task handed to a chat by hand, a research batch, and self-work board tasks that did not come
  from the inbox. Tasks of one PC with the same board id share one claim.

## Template (`tasks/c-YYYYMMDD-NN.md`)

```
---
id: c-20261119-04
title: Settings search
from: claude
executor: auto            # auto | antigravity | local | opus | opencode (OpenCode Go, code only)
size: M                   # optional: S | M | L (OpenCode Go: S on the small model, M/L on the strong one)
risk: low                 # low | medium | high (security, git, auth, releases: high)
base: origin/main
allowed_paths: [apps/web/src/settings/**, apps/web/src/i18n.ts]
forbidden_paths: []       # added to the standing list (.github/**, .env*, lockfiles, release scripts…)
check: pnpm -s typecheck && node --test
max_minutes: 15
max_files: 8
replaces: []              # optional: ids of older tasks this one supersedes (see below)
---

## Goal
One sentence.

## Read first
Files or docs.

## Acceptance
- What must be true.

## Out of scope
What not to touch.

## Report
What to say at the end.
```

`replaces: [c-20261119-02, c-20261119-03]` closes the old tasks the new one makes obsolete: when the PC reads the new
task it skips each listed task that has not started yet (waiting, queued or deferred), with the note "Replaced by
<new id>". A task already running or ended is left alone; unknown ids are ignored (at most 20 ids).

After a task ends and others are in line, Antigravity does not start the next one by itself: the PC asks "Done: X. Next
in line: Y — Start?" (Start / Skip / Clear the queue) on the PC and the phone. "Run all" on the hub queues every task
that waits for Run; each then asks in turn. The hub's Run button counts 5 seconds ("Starting in 5… Undo") before it
sends the command.

`auto` routes: 1–2 files, low risk, with a check → the local model (self-work, through the board); 3–15 files, with
acceptance and a check, not security → Antigravity; anything else → Claude's own Opus agent.

In the Kesher Cloud hub: when the PC is paired, every inbox task (except ones the hub itself sent) shows in the hub
page's Tasks list and dashboard, marked "from Claude": its state (waiting / waiting for Run / running / done / failed /
partial), who runs it, the `agy/*` branch and a short result, with a link to its live agent card while it runs. The PC
seals this metadata to the owner's phones (hub-client.ts, `reportInbox`); the task's text never leaves the PC.
