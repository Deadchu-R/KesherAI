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
