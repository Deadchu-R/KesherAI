# GhostCLI 7-day trial (Roee 10.12 09:53)

Goal: use the flat plan (~$39/month, "unlimited") as much as possible, with its strongest models (Fable / Opus), and find out
where the limits are and what the success rate is. Decision on 17.12: keep the plan or not.

How it is measured (once a day, from the task inbox, `kesher_tasks` / task results):
- runs on ghostcli: total, done, failed (and why: relay error, timeout, rate limit, bad output), retries
- limits seen: a window, a daily cap, a parallel cap, a model that is refused, the hours (`ghostcliHours`), cooldowns
- success rate = tasks that finished with a merged/accepted result / tasks started
- quality: per model (Fable, Opus, Sonnet) how many needed a rerun

Rules: no sensitive content or private data goes through it; heavy code, review and research-with-no-private-data only.

## Log
- 10.12 09:53 started. 3 heavy tasks queued (r-20261210-10, -11, -12) on top of the ~600 already waiting for ghostcli.

- 10.12 12:25: first findings. (1) The relay's model list took a few minutes to show Fable after it was added on their site (KesherAI keeps the list up to 10 min). (2) Old order code cut the list to 3 and dropped Fable; fixed in 0.6.624 (Fable/Mythos first). (3) The privacy guard blocks task texts with security words and also files that look like they hold a phone number (a "phone" code file). (4) A KesherAI restart stops a running task; it goes back to waiting and starts again by itself; two review tasks (r-14, r-18) vanished from the list after restarts. (5) Review r-17 (connectors, computer control) finished on claude-opus-5-5: 10 findings, 1 fix with a test (branch gcli/r-20261210-17-…-r2).

- 10.12 16:30 — parallel 3 confirmed (14:04: r-36, r-20, r-29 started together; 14:44: r-26, r-27, r-30; 16:00: r-02, r-04, r-25), all on claude-fable-5.2 from 13:44 (PC on 0.6.624). Parallel raised to 5 at 16:01. First limit found: around 16:20 GhostCLI answered "too many requests" for every model while three heavy tasks ran (r-04 failed twice with no output, then a third run on claude-sonnet-5); the runner cools down all models until 16:56 and r-04, r-05, r-06, r-12, r-15 wait. Done since 14:30: 11 tasks incl. research r-20261210-25 (Nano Banana Pro). Fix shipped for the loop: it wakes every 15 s (queued tasks found without a lane ending).

- 10.12 21:35 — Roee's rule for the verdict (17.12): measure GhostCLI ONLY on tasks meant for it (no security-word tasks, no designs for other tools, no tasks KesherAI stopped by its own guard) — a failure counts only if it is GhostCLI's or a KesherAI bug. Also report the share of the board that suits it. Snapshot now: 630 open tasks; 260 are designs (Antigravity), 377 code/other; 227 of those 377 (60%) have no security word (36% of the whole board); by category the clean/all counts are 0a 1/16, 0b 0/1, 0c 7/20, 7 0/7, 8 0/9, 9 3/14, 10 1/19, models 30/49, engines 12/13, editors 42/48, platform 43/64, future 84/106. The text scan is the only filter used here; phone-number-looking files and size/fit are not counted.
- 11.12 13:55: today GhostCLI ran ~20 tasks (morning: 6, 5 done + 1 failed: Explorer context menu; 10:23-13:00: 13 design boards for 0a/0b screens + Vidu S3 models, done), up to 4-5 lanes at once, models claude-fable-5.2 / claude-opus-5-5 / claude-sonnet-5. At 13:55 KesherAI's own quota guard reports GhostCLI "low" and holds 4 waiting tasks ("waits for you (quota)"). 2 of 15 assigns refused by the security-word guard (not counted).

- 11.12 13:30 — Roee: drop the "its text mentions a security topic" check; a task is marked sensitive or clean once when it enters the inbox, and GhostCLI (and the training services) go by that stored mark. Branch `ghostcli/intake-sensitivity`: `safeForRelay`/`safeForTrainingProvider` read `t.sensitivity` (no new text scan); `taskSensitivity` no longer counts bare "token"/"key"/"relay" (every design goal says "use tokens only", translation keys, token savings) and matches Hebrew as whole words ("מפתחים", "יסודי" were hits); design-board tasks are marked only by real security subjects. The queue is reclassified by itself at the next start (load runs `refreshSensitivity` on every task). Before it: every design task and e.g. r-20261210-07 (Hebrew strings) were refused for GhostCLI.

- 11.12 13:45 — parallel test: 6 clean code tasks given to GhostCLI. Two ran (Fable, Opus); three went to "every GhostCLI model is cooling down after too many requests" for ~30–60 min; one (r-20261209-57) vanished from the list. Cause found in `runOpencode`: for GhostCLI any error of a task (not only a 429) called `blockGhostcliModel` for 60 min, so one task's own failure cooled the model for every lane, and the note blamed "too many requests". Fixed on the same branch: only a real limit answer cools a GhostCLI model; a task's own error only moves that task to its next model. The relay report also shows 0 rate-limited runs while limits were hit, so part of the "failed" count is limits and model fallbacks.
