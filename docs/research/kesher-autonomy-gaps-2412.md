# Why KesherAI does not keep the agents working by itself (24.12.2026)

Roee, 24.12 16:23: "why is KesherAI not useful enough for this". Measured on the results of the task inbox (`kesher-inbox`
branch, 449 tasks added 20–24.12), the PC's board (connector, 24.12 16:24–16:29) and the code at `152a350e`.
"Found" is read in the code or the data; "inferred" says so.

## How much the PC's agents worked

Codex has 3 places, GhostCLI 3, Claude Code 1: 7 at once. Agent-hours by the runs' own minutes (runs still open and
runs whose result was not written are missing, so the real numbers are a little higher):

| Day | Codex | GhostCLI | Claude Code | Together | Of 7 places | Tasks added |
|---|---|---|---|---|---|---|
| 21.12 | 2.5 | 26 | 12.5 | 41 | 24% | 96 |
| 22.12 | 5.4 | 34.2 | 18.4 | 58 | 35% | 105 |
| 23.12 | 4.6 | 15 | 14.6 | 34 | 20% | 149 |
| 24.12 to 16:20 | 0.9 | 8.2 | 0.6 | 9.7 | 8% | 35, all by hand |

## The causes, by lost work time

**1. Nothing turns the work list into tasks.** (most of the empty 65–92%)
- Found: `feedFromResearch` (`inbox-runner.ts`, "Keeps the lines fed from the research backlog") feeds only Antigravity, the
  local model and OpenCode Go, only from research reports. For Codex, GhostCLI and Claude Code there is no feeder.
  `docs/research/BACKLOG.md` is empty, and the reports have 26 tasks left, all for the lead. `routes/one-list.ts` can turn the
  work list into tasks, but only when someone presses it. The night self-check moves waiting tasks and makes none.
- Found: the PC cannot read the work list at all. `docFiles` reads files up to 512 KB; `docs/WORK_LIST.md` passed that on
  10.12 (557 KB; 740 KB now) and since then `workList()` answers "no list", with no error. The board shows it: 0 items in
  category 16 while the file has 163 open ones. So the category times, the "one list" report, the assign menu's work items,
  the list on the phone and the lead chat's context have been without it for two weeks.
- Found: few rows are ready even when it is read. Of the open rows, 83 are already built by `docs/KESHERD.md` but still
  ⬜, 59 are parts of the big move (chats and programs into kesherd, D2 and D5) that nobody split, and 7 can start now.

**2. Most of what is left may go only to Claude, and Claude Code has one place.**
- Found: the split in `docs/KESHERD.md` gives Claude 497 of 706 hours (security, writes, running programs). Of the 7 ready
  rows, 6 are Claude's. Claude Code runs one task at a time and stops at 85% of the week (`claudeQuotaBlock`; 18% were left at
  16:24). With "Run tap per task" on (the default; the PC's value was not visible) its tasks also wait for a tap.

**3. Finished work is marked as unfinished.** (49 tasks, about 9 hours of runs; some count in both lines)
- Found: 27 tasks (319 minutes) wait for the owner because the agent wrote `NEEDS-OWNER: run pnpm …`: its shell has no pnpm.
  KesherAI had already run typecheck and lint itself, and 22 of the 27 passed everything. r-20261224-32 is one.
- Found: 22 tasks (230 minutes) failed a "check" that is a sentence ("cargo test -p kesher-core passes with tests …").
- r-20261224-30 is another case: its work was thrown out because `packages/companion/native/` is outside the allowed paths
  (`packages/*/src/**`), not because of the command list. 6 tasks (120 minutes) ended so. r-20261224-31 needed a temp folder.

**4. GhostCLI goes round in circles.** 29 tasks (344 minutes) ended at the request budget and 9 (112 minutes) on the same
step repeated. Found: repeated reads get a note (`read-memo.ts`), repeated searches got none.

**5. GhostCLI falls to one task at a time after any odd error.** Found: `inbox-runner.ts` (the `ghostcliSerialUntil` line under
"An unknown GhostCLI error") drops to one lane for 15 minutes also when one task "changed no files" or "used all its tokens
thinking". 12 runs failed today, so up to 3 hours at one lane. Inferred: this is why only r-20261224-34 ran at 16:25 while
four waited (its run before had ended with that error, and the last real "too many requests" was at 10:16). The saved
setting itself was not visible.

**6. Nobody hears that the agents stopped.** Found: the board can show the lead's cloud agents (`claude-status.ts`) and the lead
has a command for it, but the `claude-status` branch does not exist, so nothing was reported. The list also held 10 at most.

**7. A service that ended kept getting tasks.** 49 tasks (86 minutes) failed on OpenCode Go after its subscription ended. Roee
turned it off on 23.12; the code still does not close a service on that answer.

## Built on branch `claude/wip-kesher-autonomy` (nothing merged)

| For | What | Where |
|---|---|---|
| 1, 6 | The work feeder: every 5 minutes the next ready task for each free place; one task that splits the next items when nothing is ready; says once when agents are idle, the list is unreadable or the last cloud agent ended. Reads the list without the 512 KB limit | `work-feeder.ts`, `server.ts`, `docs/READY_TASKS.md`, `docs/AUTONOMY.md` |
| 3 | A wish for KesherAI's own checks no longer holds a task; a sentence is not a failed command; `.kesher-tmp/` inside the worktree for try-out files (the safety hook already allows it, so the hook is unchanged) | `task-inbox.ts` |
| 4 | A repeated search gets a note, and 12 searches with no edit a push to start | `packages/agent/src/search-memo.ts` |
| 6 | 30 cloud agents in the list | `claude-status.ts`, `agents-status.mjs` |

The feeder starts tasks by itself once it is merged: it follows "Keep the work loop running" (on by default), and no new switch
was added. It cannot fix cause 2: security rows still go only to Claude Code.

## For the owner of the `inbox-*` files

`git apply docs/research/kesher-autonomy-gaps-2412.patch` (made on this branch, 4 changes in `inbox-runner.ts` and their tests; the new
tests pass on it). About 10 minutes with the tests; if the file moved, each change is a few lines:

1. `docFiles`: limit 4 MB instead of 512 KB, and a line in the log when a file is over it. **First and most urgent**: it
   brings back everything that reads the work list, not only the feeder.
2. An error that is one task's own (`isTaskOwnError`) no longer drops GhostCLI to one lane. A real "too many at once" still does.
3. A task that changed `apps/kesherd/` is checked with `cargo test -p kesher-core` when `cargo test` is on the owner's list.
4. `add({ quiet: true })`: no "new task" note for the feeder's tasks. Then add `quiet: true` in `server.ts` (`workFeeder`, `add`).

Not in the patch, only steps:

- `add`: when the goal names a file outside the allowed paths (`pathsOutside` in `work-feeder.ts`), say so in the answer to
  whoever adds it, before the run (S, about 20 minutes). The paths themselves are the owner's choice.
- Close a service for the day when it answers 403 "subscription … has ended" (S, about 20 minutes).

## For the lead session

- Mark a row 🔨 when a cloud agent takes it and ✅ in the commit that builds it. 83 built rows are ⬜ now.
- `node tools/hub-report/agents-status.mjs set|done` for every cloud agent, with the row's key in the title.
- Write small tasks into `docs/READY_TASKS.md` instead of one by one through the connector.
