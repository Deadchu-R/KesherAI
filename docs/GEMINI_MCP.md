# Gemini sends its research to KesherAI (the Gemini connector)

Gemini (gemini.google.com) can use custom remote MCP servers ("Connect to an MCP server"). KesherAI's Kesher Cloud hub
gives Gemini its own small address with **two submit-only tools**: `kesher_submit_research` and `kesher_submit_design`
(screen designs, see "Designs" below). A Gemini research chat calls it when
it is done, and the result arrives on the PC: no more reading Gemini's page for it (the research reader still works for
chats that do not call the tool).

## Connect it (once)

1. **On the PC (or the phone app in remote):** KesherAI › Settings › Kesher Cloud (the PC must be paired with the hub)
   › **Gemini connector** › **Connect Gemini** (חבר את Gemini). The same card is also in Settings › Task inbox › Gemini
   research reader. KesherAI shows the address once: `https://<your hub>/mcp/gemini/<secret>`. Press **Copy**.
2. **In Gemini** (web, signed in to your Google account): Settings › Connectors (or gemini.google.com/devmode) › **Connect
   to an MCP server** (Create new) › paste the address into **MCP Server URL**. Leave **Additional settings** empty:
   no client id, no secret, no OAuth (the secret is inside the address). Next › accept › name it `KesherAI` › check
   that "Available actions" shows `kesher_submit_research` and `kesher_submit_design` › Connect.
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

## Designs (Gemini designs screens, Roee 30.11)

Gemini can design KesherAI screens so Claude designs less. The design doc is a private Claude artifact Gemini cannot
reach, so designs come in through KesherAI:

1. **Prompt:** Tasks › Research › **Design prompt** (בקשת עיצוב ל-Gemini): the screen or feature, new or change, what it
   must do, and for a change a text description of the screen as it is now. **Make and copy** gives a prompt with
   KesherAI's design rules (the dark theme tokens of apps/web/src/styles.css, radii, spacing, font, RTL Hebrew first,
   1280 and 390 px, how cards, pills, buttons and inputs look, no orange glow), asks for 2 variants, and ends with
   "When done, call kesher_submit_design for each variant." (design-submit.ts `designPrompt`; a test keeps its tokens
   equal to styles.css.) Paste it into a Gemini chat with the KesherAI connector on.
2. **The tool:** `kesher_submit_design({title, screen, kind: "new"|"change", html, notes, variants?: [{label, html,
   notes?}]})`: title up to 160 characters, at most 2 extra variants, all HTML of one call at most 300 KB; one
   self-contained page (inline CSS only). The hub checks it and **sanitizes** every page (scripts, iframes/objects/embeds,
   `link`/`meta`/`base`, every `on…` attribute, `javascript:` and every address that is not `#…` or an inline
   `data:image/…`, CSS `@import`/`url()`/`image-set()` are removed; a tokenizer, not a regex over the page) and tells
   Gemini what it removed. It then goes the research way: sealed parts to the PC, queued up to 7 days while the PC is
   off, a repeat answered "already received". The PC unpacks and sanitizes again.
3. **On the PC:** saved under the data folder's `design-proposals/<id>/` (`proposal.json`, `page.html`) and rendered to
   `desktop.png` (1280) and `phone.png` (390) by Playwright in a locked-down page: JavaScript off, offline, every request
   aborted, service workers blocked, and a CSP that loads nothing (`lockedPage`). A notification opens the view.
4. **Review:** Research library › **Designs from Gemini** (עיצובים מ-Gemini, `#/research/designs`; also in the chat as
   the research page): each design's desktop/phone picture, its notes, **Accept** / **Needs changes** (with a note) /
   **Reject**. Without Playwright on the PC (or before the render) the sanitized page shows in a frame with an empty
   `sandbox` and the same CSP.
5. **Accepted** designs become design-doc candidates: `design-proposals/candidates/` has a design render's layout
   (`state.json`, `project/Gemini-<id>[Phone].dc.html`, `shots/`, group "עיצוב · Gemini"), so the lead merges them with
   `tools/design/night_merge.py --render <data folder>/design-proposals/candidates …` and publishes as usual. With
   "Also a build-this-screen task" (on by default) Accept also adds an inbox task "Build screen: …" that points at the
   design. Rejecting or asking for changes after an accept takes its boards out of the candidates again.

Code: packages/shared/src/design-submit.ts (schema, sanitizer, packing, prompt), apps/hub/src/mcp.ts
(`kesher_submit_design`), hub.ts (`submitDesign`), packages/core/src/design-proposals.ts and routes/design-proposals.ts,
apps/web/src/pages/GeminiDesigns.tsx. Boards: tools/design/scenarios/gemini-designs.json. The hub must be deployed
again for the new tool to appear in Gemini (if "Available actions" still shows one tool, refresh the connector in Gemini's settings).

## Safety

- **Scope:** the Gemini address lists its two submit tools; any other tool name is "Unknown tool" and any other method "Method not
  found". Its secret is not an OAuth token: on `/mcp` (Claude's connector) it gets 401. A wrong or revoked secret gets a
  plain 404. (Gemini also supports OAuth with dynamic registration, but that would give the full `hub` scope; the
  secret address is narrower and needs no sign-in.)
- **The secret:** made by the hub (32 random bytes), shown to the PC once, kept only as a SHA-256 hash. Keep the address
  like a password. Who has it can only send research text and design pages (shown only as pictures or in a sandbox); New address / Revoke ends it at once.
- **End to end:** the hub sees the submission in plain form only in memory, for that one call (as `send_task`). It packs
  it (gzip), cuts it into parts and seals every part with its own key to the PC that made the address; the parts wait in
  the hub's queue up to 7 days while the PC is off. The hub keeps only a count, a time and the last 50 dedupe hashes.
  The PC acks the parts only after the save, so a PC that stops halfway gets them all again.
- **Untrusted text:** everything in a submission is data. It only becomes text in files (scrubbed like a read chat: e-mail
  addresses and home folders hidden); nothing in it is run or followed. Parts sealed by anyone but the hub are dropped.
- Limits: 30 research and 30 design submissions an hour, a body of at most 400 KB, the hub's pause stops it.

Code: apps/hub/src/connector.ts (`/mcp/gemini` route), mcp.ts (`handleResearchRpc`), hub.ts (`geminiConnector`,
`submitResearch`); packages/core/src/hub-client.ts (`research_part`, `geminiConnector`), routes/gemini-reader.ts
(`/api/gemini-connector`); apps/web/src/settings/GeminiConnectorCard.tsx. Tests: apps/hub/src/gemini-connector.test.ts,
packages/shared/src/research-submit.test.ts, design-submit.test.ts, packages/core/src/design-proposals.test.ts, and the Gemini cases in hub-client.test.ts and gemini-reader.test.ts.
