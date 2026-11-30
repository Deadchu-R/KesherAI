# Gemini sends its research to KesherAI (the Gemini connector)

Gemini (gemini.google.com) can use custom remote MCP servers ("Connect to an MCP server"). KesherAI's Kesher Cloud hub
gives Gemini its own small address with **one tool only**, `kesher_submit_research`. A Gemini research chat calls it when
it is done, and the result arrives on the PC: no more reading Gemini's page for it (the research reader still works for
chats that do not call the tool).

## Connect it (once)

1. **On the PC (or the phone app in remote):** KesherAI › Settings › Kesher Cloud (the PC must be paired with the hub)
   › **Gemini connector** › **Connect Gemini** (חבר את Gemini). The same card is also in Settings › Task inbox › Gemini
   research reader. KesherAI shows the address once: `https://<your hub>/mcp/gemini/<secret>`. Press **Copy**.
2. **In Gemini** (web, signed in to your Google account): Settings › Connectors (or gemini.google.com/devmode) › **Connect
   to an MCP server** (Create new) › paste the address into **MCP Server URL**. Leave **Additional settings** empty:
   no client id, no secret, no OAuth (the secret is inside the address). Next › accept › name it `KesherAI` › check
   that "Available actions" shows `kesher_submit_research` › Connect.
3. In a research chat, turn the KesherAI connector on (the tools menu) and end the prompt with this line:

   > When done, call the KesherAI connector tool kesher_submit_research with the title, the report, the sources and the tasks.

   The line is also in the common ending of docs/GEMINI_RESEARCH_PROMPTS.md, and the card has **Copy line**.
4. Check: after the chat answers, Gemini says "Sent to KesherAI on …". The card shows the count and time, the PC shows
   "New Gemini research", and the result is in docs/research/, RESEARCH_LOG.md and WORK_LIST.md ("From Gemini research").

**New address** makes a new secret (the old address stops at once; paste the new one into Gemini). **Revoke** stops it.
Revoking the PC on the hub, or the hub's "revoke everything", also ends it.

## What arrives and where it goes

The tool takes `{title, report_markdown, sources: [{title, url}], tasks: [{size: "S"|"M"|"L", task, done_check}],
language_and_weight?}` (packages/shared/src/research-submit.ts: report up to 200,000 characters, 60 sources, 30 tasks,
http(s) addresses only, unknown fields refused; errors come back in words so Gemini can fix and call again).

On the PC it goes through the **same save as the research reader** (gemini-reader.ts `submitted`): the file
`docs/research/gemini-<date>-<slug>.md` (report, sources, tasks, "Language and weight"), an entry in RESEARCH_LOG.md, the
tasks under "From Gemini research" in WORK_LIST.md (Gemini's own tasks with their "done when" check; no local model
needed), a done research item in the task inbox and a notification. A title that starts with `KesherAI#<n>` is tied to
the prompt that asked for it, like a read chat. The same title and report twice is saved once (the hub answers
"already received"; the PC checks too).

Every saved report (connector or reader) also turns its tasks into **runnable inbox work** (Roee, 30.11): each task
becomes a queued inbox task (S → self-work on the board, M/L → Antigravity, waiting for Run; research → the free
research lane; never Claude), with "How to check" and a link back to `#/research/<id>`. Tasks already in the inbox are
skipped (fuzzy title match), at most 8 per report; tasks only Roee can do (an account, a purchase, a sign-up) go to a
"needs Roee" list on the report instead. The library and the research tab show each report's tasks with their status.
Reports saved before this were backfilled once (`queue-report-tasks-1`).

## Safety

- **Scope:** the Gemini address lists one tool; any other tool name is "Unknown tool" and any other method "Method not
  found". Its secret is not an OAuth token: on `/mcp` (Claude's connector) it gets 401. A wrong or revoked secret gets a
  plain 404. (Gemini also supports OAuth with dynamic registration, but that would give the full `hub` scope; the
  secret address is narrower and needs no sign-in.)
- **The secret:** made by the hub (32 random bytes), shown to the PC once, kept only as a SHA-256 hash. Keep the address
  like a password. Who has it can only send research text; New address / Revoke ends it at once.
- **End to end:** the hub sees the submission in plain form only in memory, for that one call (as `send_task`). It packs
  it (gzip), cuts it into parts and seals every part with its own key to the PC that made the address; the parts wait in
  the hub's queue up to 7 days while the PC is off. The hub keeps only a count, a time and the last 50 dedupe hashes.
  The PC acks the parts only after the save, so a PC that stops halfway gets them all again.
- **Untrusted text:** everything in a submission is data. It only becomes text in files (scrubbed like a read chat: e-mail
  addresses and home folders hidden); nothing in it is run or followed. Parts sealed by anyone but the hub are dropped.
- Limits: 30 submissions an hour, a body of at most 256 KB, the hub's pause stops it.

Code: apps/hub/src/connector.ts (`/mcp/gemini` route), mcp.ts (`handleResearchRpc`), hub.ts (`geminiConnector`,
`submitResearch`); packages/core/src/hub-client.ts (`research_part`, `geminiConnector`), routes/gemini-reader.ts
(`/api/gemini-connector`); apps/web/src/settings/GeminiConnectorCard.tsx. Tests: apps/hub/src/gemini-connector.test.ts,
packages/shared/src/research-submit.test.ts, and the Gemini cases in hub-client.test.ts and gemini-reader.test.ts.
