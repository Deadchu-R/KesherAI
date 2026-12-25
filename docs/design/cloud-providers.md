# Providers that work on the repo while the PC is off (25.12.2026)

## מה נחשב גמור

1. `.github/workflows/ghostcli-task.yml` רץ רק ביד (workflow_dispatch) מ-main, רק בעל המאגר, עם טקסט משימה ושם ענף.
2. רק כשהמשתנה `GHOSTCLI_PC_OFF` הוא `true`, ורק ריצה אחת בכל רגע (המפתח אישי).
3. דוחף רק לענף `gcli/cloud-*` חדש. בלי force, מיזוג או שחרור. הרשאה יחידה: `contents: write`.
4. המפתח רק מ-`secrets.GHOSTCLI_API_KEY`, לא מודפס, ונשלח רק ל-ghostcli.cloud. בלי פרוקסי או hub לעקיפת מגבלה.
5. קלט לא נכנס לשורת shell. טקסט עם ממצא של שומר הדליפות לא נשלח.
6. המודל רק קורא ועורך קבצים במאגר (לא `.github`, `.git`, `.env`, `tools/cloud-task`). אין לו כלי שמריץ פקודות.
7. יש בדיקה לסקריפט, ו-typecheck, lint ו-test עוברים.
8. לא מפעילים עד ש-GhostCLI מאשרים בכתב שימוש כזה (למטה). זה עדיין לא קרה.

## GhostCLI: is this use allowed?

**Their rules do not clearly allow it.** No page seen says unattended or CI use of the API is allowed, and none forbids
it. `ghostcli.cloud` is blocked from the session that wrote this, so what follows is search summaries of their pages,
not the pages themselves. The Terms of Use text was not found at all. Read it before the first run.

- [Docs](https://ghostcli.cloud/docs): API use needs the API add-on. The key is your own; someone else's does not work.
- [Docs](https://ghostcli.cloud/docs): **the IP must be authorized in the dashboard** (with an emailed code), or the
  answer is 403. The authorization covers that provider network (ASN), so other IPs of the same ASN pass.
- [Home](https://ghostcli.cloud/): "unlimited", under a fair use policy whose threshold is not stated. Multi-device
  use is listed as an Enterprise feature; a concurrent-IP figure appears only for another tier.
- Reported to us, not confirmed by anything found: the key is personal and may be limited if many machines use it.

**Which network GitHub-hosted runners use.** Not a stable one. Windows runners are in Azure (Microsoft, AS8075 as far
as we know). GitHub's [runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
says eligible Linux runners come from a multi-cloud pool, so they are not limited to Azure, and it advises against
allow-listing their ranges. So:

- A run will probably get 403 until its network is authorized, and a later run may land on another network.
- Authorizing a whole cloud provider's ASN would let anyone on that cloud use the key if it leaked.
- The workflow stops on 403. It does not retry, proxy or relay. A fixed network would need a self-hosted or a
  static-IP runner, which is a machine that stays on.

**Ask GhostCLI support:** may my personal key be used by a scripted job on a GitHub-hosted runner while my PC is off,
one request at a time, and how should its network be authorized?

**What others report (searched 25.12; thin).** No report of a ban for this, and no GhostCLI support answer about it.

- CI: one public repo documents GhostCLI reviews from GitHub Actions with a `GHOSTCLI_API_KEY` secret, and a local proxy
  on an always-on Mac ([review-bot](https://github.com/nickaisbitt/fleet-hub/blob/HEAD/review-bot/README.md)). It does
  not say whether either worked.
- 403: a customer's own [write-up](https://github.com/RemiPelloux/HackoogleMini/blob/HEAD/ghostcli/REPORT.md) (late
  October, unverified) saw a spell of 403s from the IP/ASN allowlist. The same write-up reports doubts about key
  visibility and ownership checks in the dashboard, silent model renaming, an injected system prompt and answers that
  do not really stream. Worth reading before trusting the key or the plan.
- [Trustpilot](https://www.trustpilot.com/review/ghostcli.cloud) (seen as a search summary): mostly negative, about
  model authenticity, reliability and support. Nothing about bans or several machines.

## Using the workflow (only after that answer)

1. Merge to `main`: GitHub offers `workflow_dispatch` only for workflows on the default branch.
2. Settings > Secrets and variables > Actions: secret `GHOSTCLI_API_KEY`; optional variable `GHOSTCLI_MODEL`
   (default `claude-sonnet-5`).
3. When the PC is off, or GhostCLI is turned off in KesherAI: variable `GHOSTCLI_PC_OFF` = `true`. Set it back before
   the PC uses GhostCLI again. Nothing checks the PC by itself. A run already going does not stop when you flip it.
4. Actions > GhostCLI task > Run workflow (the GitHub phone app can too).

Good to know:

- The repo is public, so the run log and the branch are public. Put nothing private in the task or the branch name.
- One run at a time; one more can wait, and a third replaces the waiting one.
- Nothing is built or tested in the job. Review the branch and open a PR yourself; CI runs on the PR.
- The task text is read from the event file, not passed through `env:`, because Actions prints `env:` values in the log.

## Codex, Gemini code, Antigravity (research only)

Only the two GitHub action pages were opened. The rest is search summaries or `docs/RESEARCH_LOG.md`.

| Provider | Official way without the PC, on the current plan | The owner needs | Sign-in |
|---|---|---|---|
| Codex | **Yes: Codex cloud tasks** | Connect GitHub in Codex, make an environment, start tasks on the web or phone | ChatGPT sign-in |
| Gemini code | No | (only paid API key or business account routes) | API key, Vertex or Code Assist |
| Jules | No: shutting down | Nothing; export old data before 31.12 | - |
| Antigravity | None found | - | Google sign-in |

- **Codex cloud.** [Docs](https://learn.chatgpt.com/docs/cloud),
  [environments](https://learn.chatgpt.com/docs/environments/cloud-environments). ChatGPT Plus got Codex in June 2025
  ([announcement](https://openai.com/index/introducing-codex/)); today's limits were not checked. The Plus month taken
  on 14.12 (`docs/CODEX_TRIAL.md`) ends about 14.1 unless renewed. ChatGPT may train on it unless that setting is off.
- **[openai/codex-action](https://github.com/openai/codex-action)** takes an API key or OpenAI's OIDC service account,
  not a ChatGPT plan, so it is extra API billing. Copying the PC's `auth.json` into a secret is meant for private,
  trusted runners ([docs](https://developers.openai.com/codex/noninteractive)): not for this public repo.
- **Gemini.** Since 18.6.2026 Google AI Pro no longer signs in to Gemini CLI (`docs/RESEARCH_LOG.md`, 10.11).
  [run-gemini-cli](https://github.com/google-github-actions/run-gemini-cli) takes a Gemini API key, Vertex AI or
  Gemini Code Assist. KesherAI's "Gemini code" executor is a Gemini API key too, which is ruled out.
- **Jules.** Announced 29.10.2026: read-only since 11.11, shut down 31.12
  ([report](https://techradar.com/pro/google-kills-off-jules-its-ai-coding-agent-which-promised-to-do-all-the-jobs-you-didnt-want-to)).
- **Antigravity.** The rewritten [terms](https://antigravity.google/terms) and [FAQ](https://antigravity.google/docs/faq)
  are reported to allow the unmodified `agy -p` in scripts
  ([report](https://9to5google.com/2026/11/30/google-antigravity-terms-account-bans/)), and still forbid using its
  sign-in token elsewhere. No official GitHub action or documented way to sign in on a runner was found, so do not put
  its token in a secret. Our older reading (19.11: nothing unattended) should be re-checked against the new text.

**Suggestion:** for 26.12 use Codex cloud. It is the only one that is clearly official on the current plan.

**Language and weight:** nothing new runs on the PC. The script is Node with no packages, on GitHub's runner.
