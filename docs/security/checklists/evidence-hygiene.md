# Evidence hygiene checklist

- **Source:** Claude-BugHunter, "web-vuln checklists for local hub + phone remote" (Gemini research r-20261221-10, `docs/research/r-20261221-10.md`).
- **Author / license:** Written by KesherAI for this product, inspired by the class names of the Claude-BugHunter checklists (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). The original text was not available when this was written, so the items are KesherAI's own, not a copy or translation. Compare with the original if it is found.
- **KesherAI adaptation:** reports and research notes in this repo may be read by other agents and committed. Keys (`kd_`, `kw_`, shared token, connector keys) and personal paths must never land in them.
- Repo pointers are in `packages/core/src/` unless noted. Mark each item pass / fail / n.a. with where you checked.

## Checks
- [ ] No token, `kd_` / `kw_` key, API key or cookie value in a report, log excerpt, screenshot, test fixture or commit message; write `kd_<redacted>` instead.
- [ ] The access log and diagnostics show the key kind only (`access-log.ts`, `hub-diag.ts`); a new log line does not add a header or query value.
- [ ] Secrets stay in the secret store (`secret-file.ts`, `secret-fields.ts`, `config-secrets.test.ts` covers the fields); none is echoed back by a settings route.
- [ ] No personal names, emails, home paths or device addresses in checked-in docs or test data (use placeholders).
- [ ] Testing uses a throwaway data folder and a throwaway paired device, removed afterwards (`DELETE` on the device).
- [ ] Proofs are minimal: status codes, route names and a marker string, not real chats, files or screenshots of the user's screen.
- [ ] Findings that touch a live key are rotated first, then written up.
- [ ] Before commit: search the diff for `kd_`, `kw_`, `Bearer`, `token=` and `key=`.
- [ ] Results go to `docs/SECURITY_REVIEW.md` as a short line: what was checked, what was found, what is next.

## Evidence to keep
Only what a reviewer needs to repeat the check.
