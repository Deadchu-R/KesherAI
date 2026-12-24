# The autonomy loop: code half

Roee, 30.11: KesherAI should work almost on its own, so Claude spends almost no tokens. The research half (Gemini
research → tasks → the PC agents) is in WORK_LIST "Autonomy loop" a-01…a-05. This file is the code half: what the PC
agents finish goes to GitHub as pull requests, CI decides, small safe changes merge by themselves, and releases go out
by themselves (dry run first).

Code: `packages/core/src/autonomy.ts` (the loop), `routes/autonomy.ts` (API), `server/build-inbox.ts` `buildAutonomy`
(wiring), `TaskInbox.ciFix` in `inbox-runner.ts`, `apps/web/src/pages/CodeTab.tsx` (Task inbox › 🧩 Code). Settings:
`taskInbox.autonomy` in the config (Task inbox › Code › Settings). State: `autonomy.json` in KesherAI's data folder.

## How it runs

Every 5 minutes while the task inbox is on and not paused:

1. **PRs.** Every finished code task becomes a PR to `main`:
   - inbox tasks done by Antigravity (`agy/*`), OpenCode Go (`ocgo/*`), GhostCLI (`gcli/*`) or Claude Code
     (`claude/*`): the inbox already pushed the branch after its own checks (paths, privacy scan, version fields,
     the task's check command, the end reviewer);
   - a finished self-work run (the local model, `kesher-self/*`): the loop pushes the branch, one PR per run.

   Only work that ended after the loop first ran. The PR body: the goal, the "how to check" line, the test results, the
   diff stats, and whether it will merge by itself. Title and body go through the leak guard (no emails, Windows user
   name or personal paths). The loop never pushes to `main` except the release commit (step 5).
2. **CI is the gate.** `.github/workflows/ci.yml` runs on `pull_request` (lint, typecheck, tests, web build, smoke,
   UI check). The loop reads the head commit's checks through the GitHub account connected on the PC.
3. **Auto-merge (squash)** only when all hold: size S; ≤ 8 files and ≤ 300 lines changed (settings); no
   security-sensitive file (`isSecurityFile`); every file inside the inbox's allowed paths and outside the forbidden
   ones; the task's own checks passed; a second review pass by the cheap reviewer (the local model first, never a
   service that may train on the diff) says "ok"; CI green (CI runs lint and typecheck, so no new lint/type errors).
   Anything else waits in **Needs Roee** (Task inbox › 🧩 Code) with the reasons. A phone note "🧩 קוד: N PRs wait for
   you" comes at most once a day (sooner if the count grows), on its own Android channel "קוד".
   **Second chances for "no review".** The review pass at open time needs a model, and at night models are closed, so it
   often gets no answer. Such a PR (only "no review" in its reasons: size S, within the limits, CI green, no owner-review or
   security path) is asked again on later passes: at most 3 times (waits of 10, 30, 90 minutes), 3 PRs per pass, only in the
   autonomous hours and never while a game, an editor or the light profile holds the PC. The reviewer is the usual cheap one
   (loaded local model, free cloud helper), else the small on-loan model, which loads for the check and unloads by its own
   idle timer. "ok": the PR goes back to CI-watching and merges by the normal path. "doubtful" or "reject": it stays in
   Needs Roee and the list shows the reviewer's one-line reason instead of "no review". After 3 tries with no answer it
   stays with "no model answered": Roee decides.
   **Stale.** A PR open over 14 days with failed CI is marked "Stale" (the list shows each PR's age). "Close all stale"
   (Code tab and the chat panel) closes them all after Roee's tap; the loop never closes one by itself.
4. **Failed CI** on an automatic PR: the task goes back once to the same executor (`TaskInbox.ciFix`) with the failing
   log excerpt (leak-guarded) at the top of its prompt, continuing from its own branch (renamed `-partial`). If the fix
   lands on a new branch, the new PR replaces the old one (closed). A second failure, a failed fix run, Claude Code
   tasks and self-work PRs go to Needs Roee.
5. **Self-release.** When ≥ 5 PRs were merged since the last release, or 12 hours passed with at least one merge, and
   CI on `main` is green: the version is bumped (patch) in the 6 package.json files (the Companion's too), the release commit gets
   `Desktop-he` / `Phone-he` lines written by the local model from the merged PR titles, `main` is pushed (never forced;
   refused if main moved, then it tries again next pass) and `release` is force-pushed (the project's recipe; the only
   force push). At night (23:00–08:00, the PC's clock) there is one version only: nothing is released before 07:00, and
   from 07:00 one release takes everything merged in the night. Then the Release workflow is watched: "is building", then "is out" or "failed".
   The plan's `from` is always read from `origin/main`'s package.json (never the stored plan); the dry-run plan is
   compared with main every 30 minutes and made again when the version or the merged PRs changed. **Plan now** (Code tab,
   chat panel) makes it again at once for the current main, in any release mode, and never pushes. Merged PRs count from
   the loop's last release, or from the last change of package.json on main when a release was made another way.
   **Dry run is the default**: it writes the plan (version, message, PRs) to the Code tab and tells the phone once,
   and pushes nothing. Turning the real release on is allowed only on the PC itself.

## Keeping the agents fed (the work feeder, 24.12)

`packages/core/src/work-feeder.ts` (started in `server.ts`, state in `work-feeder.json`) looks every 5 minutes at Codex,
GhostCLI and Claude Code and gives each empty place its next task: first `docs/READY_TASKS.md`, then the items of
`docs/WORK_LIST.md` that have a row in `docs/KESHERD.md` and wait for nothing. When nothing is ready and an agent is free, it
makes one task that splits the next items into small ones in `docs/READY_TASKS.md` (at most every 4 hours); they start
after that branch is merged like any other.

- Its switch is **Feed the agents from the work list** (Settings › Task inbox), off until you turn it on; it also needs
  **Keep the work loop running** and stops with the inbox (off, paused, outside the autonomous hours) and while the
  project's drive is not connected. Turning it off keeps the tasks already made.
- Never Antigravity or a local model (its tasks are risk "medium"). Nothing that asks for the owner, a key, a download,
  an install or a release. A work-list item is split into ready tasks once. At most 4 tasks a look and 200 a day; four failures in a row among its own tasks stop it for the day.
- It never loosens a rule: security subjects and rows the list gives to Claude go only to Claude Code, an item that names a
  file outside the allowed paths is not started, and with "Run tap per task" on nothing is made for Claude Code.
- An item is tried once. After that a person or the lead decides.
- It tells the owner once: agents idle with nothing ready (with the reasons), the work list cannot be read, it stopped
  after failures, and the lead's last cloud agent ended (`claude-status` branch, LEAD_GUIDE "Show agents in the hub").
- Mark a row 🔨 when a cloud agent takes it, and ✅ in the same commit that builds it: the feeder goes by these marks.

## What Roee still does

- Merge or Close the PRs in **Needs Roee** (one tap, from the phone too; the PC holds the GitHub account).
- Switch the self-release from "Dry run" to "On" once the dry-run plans look right (on the PC).
- Anything that fails twice, security-sensitive changes, M/L tasks.

## Limits and notes

- The loop needs: a GitHub account connected in KesherAI, the task inbox's project folder, and an `origin` on GitHub.
  Otherwise the Code tab says what is missing and nothing happens.
- Research tasks are not PRs (research-publish.ts merges their reports).
- Merges count toward the release only when done by the loop or the Code tab (or seen merged on GitHub for a PR the
  loop opened).
