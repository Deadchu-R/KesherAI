# Codex trial (ChatGPT Plus, from 14.12)

Why: Roee took a ChatGPT Plus month. OpenAI's Codex CLI signs in with that plan, so code tasks can run on it with
no API key and no extra cost. The trial answers one question: is it worth keeping the plan after the month, as one
more executor in the task inbox next to Claude Code, GhostCLI and OpenCode Go?

## How it runs
- Executor `codex` in the task inbox (Settings › Task inbox › Codex). **Off by default**; daily limit 20; model empty
  (Codex's own default); "take heavy tasks" off (an L task goes to Claude instead).
- Takes tasks by itself (Roee 14.12 evening, "open the queue to Codex"): while it is on, free and has nothing of its
  own, it takes the next unstarted task from the other queues (Antigravity, Opus, self-work, OpenCode Go, Gemini code,
  GhostCLI) in the queue's category order, only one its rules allow: code or design (no research), not security, not
  marked sensitive or high-risk, not locked to its executor ("only this"), safe for a relay and a service that may
  train, its prompt clean in the privacy scan, a large one only with "take heavy tasks", and never one that already left
  Codex. Switch: Settings › Task inbox › Codex › "Takes tasks from the queue by itself" (`taskInbox.codex.pull`, on).
  Tasks can still be given to it by hand (Tasks page, connector, task chat). The quota failover still never moves a
  task to it. Every branch goes through the same review before a merge.
- Command (packages/core/src/codex-exec.ts): `codex -a never exec --json -C <worktree> [-m <model>] --sandbox
  workspace-write --skip-git-repo-check -o <last message file> -`, the prompt on stdin. Every `*_API_KEY` (and
  OpenAI's base URL / org / project variables) is removed from its environment, so it can only use the ChatGPT sign-in.
  `codex login status` must say ChatGPT; an API-key sign-in holds every task back. KesherAI never reads
  `~/.codex/auth.json`.
- Its own worktree on a `codex/*` branch, the run guard (stall, repeat, request budget, dangerous commands), the same
  checks, reviewer, commit and push as the other executors. Never main.

## Privacy (Roee's rules)
- Only tasks that may go to a relay and to a service that may train on them (ChatGPT trains on chats while
  "Improve the model for everyone" is on), not marked sensitive, not security work, not research.
- A task that fails these rules goes to Claude before Codex sees anything. What Codex's commands print is scanned
  too: a secret in a file it read stops the run and moves the task to Claude.

## What is measured
- Per task, not per attempt (the rule of 14.12 for GhostCLI): a task counts once, done if any Codex run finished it.
- Counted against Codex: the model failed it, its server did not complete (after 3 server cuts the task moves on, as
  with GhostCLI), or only its usage limit was hit. Not counted: stops by KesherAI's guard, by Roee, a privacy stop, a
  sign-in problem.
- Success on Codex's side = done ÷ (done + Codex's failures). Also: today's count against the daily limit, tokens
  today, the average minutes of a finished run, every usage limit and when it ends (from Codex's message, else +1 h).

## How to read it
- Settings › Task inbox › Codex: installed / signed in, today's numbers and since the start.
- Quotas (PC, hub page, `kesher_quotas`): the "Codex" row, "today: N of M tasks done, P% on its side".
- A usage limit shows as "out" until the time Codex gave; its tasks wait (deferred) and start again by themselves.

## Phone
- ChatGPT's own app can drive Codex on the PC: ChatGPT app › Settings › Connections › "Control this Mac or PC", then
  pair with the QR code the PC shows. That is OpenAI's route, separate from KesherAI.
- KesherAI's route from the phone is the task inbox: give a task to Codex on the Tasks page or through the connector;
  the run, its steps and the result show there as for any executor.

## Sources
- https://learn.chatgpt.com/docs/mobile
- https://learn.chatgpt.com/docs/remote-connections
- https://learn.chatgpt.com/docs/auth.md
- https://learn.chatgpt.com/docs/non-interactive-mode
- https://learn.chatgpt.com/docs/pricing

## Log
- 14.12: built on branch day/codex (not released): the executor, the Settings card, the Quotas row and this log. Codex
  is not installed or signed in on the PC yet (docs/NEEDS_ROEE.md). The first real run starts the count.
- 14.12 evening: installed (codex-cli 0.177.4, signed in with ChatGPT) and switched on (20 a day, no heavy tasks).
- 14.12 first comparison with Fable (GhostCLI, claude-fable-5.2), on real inbox tasks of the same kind (S/M code,
  clean, no security):

  | | Codex | Fable via GhostCLI (today) |
  |---|---|---|
  | Tasks / done on its side | 4 / 3 done + 1 correctly "already built" (100%) | 31 / 10 done (40%; 36 server cuts) |
  | Average minutes per finished run | 5.4 | 9.6 |
  | Branches reviewed 14.12 (CI-level checks, wired in, safe) | 3 code branches: 2 merged (r-20261204-46, r-20261203-45), 1 sent back (r-20261202-59) | 27 branches: 5 merged (2 of them docs only), 22 sent back |
  | Typical reason sent back | r-59: static `node:sqlite` import (Electron Node 20 has none), uncapped stderr, full error bodies on disk, store read by nothing | code not wired in (a prop, setting or surface nobody uses), stubs, only a WORK_LIST note, re-indented unrelated code |

  Early read (4 tasks): Codex is faster, finishes more of what it starts and its merged work was clean and wired in;
  it can still miss a platform limit (r-59). Too few tasks to decide; the count goes on through the month.
