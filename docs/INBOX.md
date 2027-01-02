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

## Shared claim list (A2): one part, one worker, one build

So the PC runner and a cloud session do not build the same part on two branches. Code: packages/core/src/claim-list.ts,
tools/claim.mjs. Git only; no new service or secret.

- **Part id.** `<category>-<PART>[-<slug>]`: the category as WORK_LIST numbers it (`0a`, `13`), the part as WORK_PARTS
  writes it (`F4`, `U3.1`, `NS-A`), then an optional piece in lower case. Example: `13-F4-quads`. A whole part
  (`13-F4`) overlaps every piece of it; two different pieces do not overlap.
- **In task titles.** Read at the start of a title: `13-F4-quads: …`, `13 F4: …`, `13 – F4: …`, `13 – עורכים: F4 – …`
  (also after `[Inbox …]`). `13 – עורכים: …` with no part code names no part: the task goes by its own id. Research and
  design tasks never take a part.
- **Record.** One file per part on the inbox branch, `claims/<part, lower case>.json`: `item`, `holder` (`pc-<8 hex>`
  or `cloud-…`), `state`, `at`, `until`, `branch`, `task` (the holder's task id). No titles or personal paths (a branch
  name may carry a short form of the title).
- **States.** `open`: free. `held`: being built, 6 hours (renewed while it runs). `built`: on a branch, not merged;
  blocks a new build with no time limit. `merged`: in the product; blocks everyone.
- **Refused.** KesherAI does not add or start a code task whose part is held, built or merged, and says which branch has
  it (Hebrew and English). The task that built a part may run again.
- **Atomic.** Fetch, check, commit on the fetched tip in a temporary worktree, push without force. If another push
  came first, git rejects this one; fetch and check again. Never force, never delete.
- **On.** On by itself once the inbox branch exists: the first task with a part makes `claims/`. Once `claims/` exists,
  every task claims (one without a part by its board id `A2:`, else its task id).
- **When the PC pushes.** Only the inbox runner, only the inbox branch: at a task's start (claim), when the run is over
  (`built`, `merged` for "already built", else `open`), and at a sync. Self-work agents never push and must not run
  tools/claim.mjs.
- **Offline.** A claim that cannot be written (offline, no push right): the task stays and does not start.
- **Cloud session.** See AGENTS.md, "Claim a part before you build it".
- **By hand.** A merged branch: `node tools/claim.mjs merged <part> cloud-<name>`. A dropped build:
  `node tools/claim.mjs release <part> <its holder>`.
- **Not covered.** A task handed to a chat by hand, a research batch, and self-work board tasks not from the inbox.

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
