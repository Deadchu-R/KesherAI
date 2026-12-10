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
