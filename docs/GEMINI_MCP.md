# Gemini sends its research to KesherAI (the Gemini connector)

Gemini (gemini.google.com) can use custom remote MCP servers ("Connect to an MCP server"). KesherAI's Kesher Cloud hub
gives Gemini its own small address with **two submit-only tools**: `kesher_submit_research` and `kesher_submit_design`
(screen designs, see "Designs" below), plus `kesher_next_research` for the research agents (see "Research agents"), and
`kesher_next_code` / `kesher_submit_code` for small code tasks (see "Code"). A Gemini research chat calls it when
it is done, and the result arrives on the PC: no more reading Gemini's page for it (the research reader still works for
chats that do not call the tool).

## Connect it (once)

1. **On the PC (or the phone app in remote):** KesherAI › Settings › Kesher Cloud (the PC must be paired with the hub)
   › **Gemini connector** › **Connect Gemini** (חבר את Gemini). The same card is also in Settings › Task inbox › Gemini
   research reader. KesherAI shows the address once: `https://<your hub>/mcp/gemini/<secret>`. Press **Copy**.
2. **In Gemini** (web, signed in to your Google account): Settings › Connectors (or gemini.google.com/devmode) › **Connect
   to an MCP server** (Create new) › paste the address into **MCP Server URL**. Leave **Additional settings** empty
   (no client id, no secret). Next › accept › name it `KesherAI`.
   - **If Gemini opens a KesherAI hub page** (it signs in with OAuth even on this address): the page must say
     **"Gemini — send research, designs and small code tasks only"** (Gemini — שליחת מחקרים, עיצובים ומשימות קוד קטנות בלבד) and "Returns to:
     oauth-redirect.googleusercontent.com". Sign in to the hub if it asks, press **Approve** (אשר); the browser goes
     back to Gemini by itself. If the page says anything else (a full "asks to use your hub" page), press **Refuse**.
   - Check that "Available actions" shows `kesher_submit_research`, `kesher_submit_design` and `kesher_next_research`
     › Connect.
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
6. **Published**: once the publish is live, the lead marks the accepted designs published with the version id it made:
   `POST /api/design-proposals/published` `{ "doc": "<doc>", "version": "<version id>" }` (optionally `"ids": [...]`).
   Each gets state `published` with the time, doc and version, leaves "ממתינים לפרסום" for "פורסמו", and its boards
   leave the candidates so the next night's merge does not carry them again. One card can also be marked with
   "סמן כפורסם" (`POST /api/design-proposals/<id>/published`). Both are idempotent.

Code: packages/shared/src/design-submit.ts (schema, sanitizer, packing, prompt), apps/hub/src/mcp.ts
(`kesher_submit_design`), hub.ts (`submitDesign`), packages/core/src/design-proposals.ts and routes/design-proposals.ts,
apps/web/src/pages/GeminiDesigns.tsx. Boards: tools/design/scenarios/gemini-designs.json. The hub must be deployed
again for the new tool to appear in Gemini (if "Available actions" still shows one tool, refresh the connector in Gemini's settings).

## Design agents (Gemini takes a design task from KesherAI, Roee 1.12)

The design half of the research agents (shared `design-agents.ts`, core `design-queue.ts`). Same outbox, own leases.
- **Queue** (the PC builds it, privacy-scanned, into the outbox's `designs` + `designEnding`): designs sent back with a note
  (state `changes`, id `rev-<proposal>`), then inbox tasks of kind `design` (waiting or queued), in category order. A task with a
  proposal waiting or approved is not offered again. A new screen without a board is not a source yet (open item).
- **`kesher_next_design({agent, count 1-3})`** (readOnly, idempotent; scope `design:submit`, so older Gemini connections keep
  working): leases tasks like research (3 hours; the same agent gets the same tasks again; expired leases return). Each prompt:
  the screen and what to change, why, the owner's note, the current board picture (public `boards.json`, read once an hour),
  then the rules: KesherAI's `:root` tokens, fonts, radii and spacing (generated: `node tools/gen-design-style.mjs` from
  `styles.css`), `docs/DESIGN_PRINCIPLES.md` (generated into the same file; a test fails when stale), 390 px phone and 1280 px
  desktop, RTL Hebrew, the in-chat view (`id="in-chat"` section), the page rules, and how to send it back.
- **`kesher_submit_design`** takes `task_id` and `agent` (title starts `KesherAI-D#<id>`): the hub closes the lease; the PC
  links the proposal to the task (`taskId`) and shows it in 🎨 עיצובים as pending review; a redo (`rev-…`) closes the old one.
- **No-tools link**: `/g/<secret>/<A..H>/design[?n=1-3]` (text). The agent writes the title line, `KESHER-DESIGN-ID:` line,
  notes and one ```html block per variant in a chat titled `KesherAI design <letter>` (or `agent`); the Gemini reader saves it as
  a proposal and sends the id in `designDone`.
- The Designs tab shows the prompt to paste ("take a design task from KesherAI and design it") with a Copy button.
- **Copy many for Gemini** (Roee 5.12, mixed kinds 5.12 21:05; shared `gemini-batch.ts`, core `gemini-batch.ts`, pages/GeminiBatch.tsx):
  one card on every Tasks tab (Designs, Research, Deep Research, Gemini code), ONE selection shared across kinds: tick design tasks,
  research (normal and deep) and Gemini code tasks together (by kind, by category, only the waiting, select all) and ONE batch
  prompt goes on the clipboard: each kind's rules once per copy (design rules, research context and output rule, code rules),
  each item as `## KesherAI#<id> <kind>: <title>` with its `Title:` and `task_id:`, and each kind's own ending (design:
  `kesher_submit_design`, or the `KESHER-DESIGN-ID:` chat format; research: `kesher_submit_research` via `submitEnding`; code:
  `kesher_submit_code`, one diff per task). The prompts are the single-task ones (design-queue, the reader's research prompts and
  `buildDeepPrompt`, chat-code). Long batches split into copies ("Copy 1 of 3", at most 4 items / 26k characters each); a copy
  that reached the clipboard moves its items to "In progress at Gemini" (one state model for every kind: waiting → sent → done
  or returned; `gemini-batch-asked.json` holds the marks and the limits; research is also marked sent in the reader; an item whose
  answer arrives leaves the section by itself). The owner's limits (default 10 items at Gemini at once, 4 per copy; Settings ›
  research card or the card itself) block "Select all" beyond the free slots; the section has Mark done, Return to waiting, Copy again. Private text is held back (the outbox scan). Routes `GET/POST /api/gemini-batch`,
  `POST /api/gemini-batch/state` (`sent` / `waiting` / `done`), `GET/PUT /api/gemini-batch/limits`; chat tool `gemini_batch_status` (card `gemini-batch`); connector tools `kesher_batch_items`
  (list, keys `<kind>:<id>`) and `kesher_batch_plan` (counts per kind and copies; the prompt text stays on the PC, it is too long
  for the sealed line).
- **How a copy reaches Gemini** (Roee 7.12, shared `gemini-batch-remote.ts`; Gemini's box cut a 26,000-character paste at ~7,500).
  A mode on the card (saved on the PC, `PUT /api/gemini-batch/mode`, the same on the phone and the chat card):
  - `connector` (default): the clipboard gets a short prompt (copy id, keys, steps); Gemini calls **`kesher_batch_get`**
    (`copy`, `part` from 1; read-only, scope `design:submit`) and gets the whole copy (tasks, full rules, delivery) in parts of
    at most 8,000 UTF-8 bytes, asked live of the PC (op `batch-get`, no Claude opt-in needed, never queued or kept on the hub).
    Not in Deep Research chats (Google blocks connectors there): Deep Research items are pasted as text.
  - `link`: the short prompt holds `https://<hub>/gb/<22-char random id>`; the hub serves it as plain text (`no-store`,
    `noindex`) by asking the PC for every part; a wrong, expired (24 h) or finished (all items done) link is a plain 404, an
    offline PC a 503; 20 reads a minute per IP. Anyone with the link can read it for 24 h, so tasks with security words
    (`isSecurityItem`) and private text never go this way: they are pasted.
  - `text`: the whole copy pasted, split by the character budget (default 7,000, Settings), rules in a Gem if set up.
  Without a paired hub every copy is pasted text. The PC keeps fetchable copies in `gemini-batch-asked.json` (`published`, at
  most 60, dropped after 24 h or when done) and scans them for private text again at every read.

## Code (a Gemini chat does one small code task, Roee 2.12)

Two more tools on the same address and the same OAuth scope, for small CODE tasks. Letters E to H are meant for them
(a scheduled chat titled "KesherAI code E"); the prompts are `manualCodePrompt` / `scheduleCodePrompt` in
`packages/shared/src/code-agents.ts`, next to the research and design ones, and end with "If it returns idle, reply only idle".

- **`kesher_next_code({agent})`** returns the next eligible task of the task inbox as `{id, title, prompt}`, leased to the
  agent for 3 hours (the same agent gets the same task again; another agent never gets a task that is leased), or `idle`.
  Eligible (`packages/core/src/chat-code.ts`): kind code, waiting or queued, risk **low** only, size S/M, at most 4 files,
  the same guard as Gemini code (nothing about secrets, keys, tokens, auth, security, installers, `.env`, `.github`, or an
  unlimited path) plus nothing in the hub, a connector, OAuth, sealing or encryption, privacy or private data (paths and
  words). The prompt has the goal, the done-when line, the allowed paths, the check KesherAI will run and the CURRENT content
  of the files it may touch on main (at most 12 files, 16 000 characters each, 36 000 together; text only; through the
  same privacy scan as research prompts; a task whose files cannot be shown is not offered), and the rule: answer with ONE
  unified diff in git format, nothing else.
- **`kesher_submit_code({task_id, diff, agent})`**. The hub checks the diff's SHAPE at once and answers with the exact
  reason (the agent fixes it and sends again): git format, at most 60 000 characters, at most 4 files, plain repository
  paths, no binary patch, no rename or copy, no mode change, no symlink or executable file. The task must be leased to
  that agent. A diff that passes closes the lease and goes to the PC sealed (kind `code`, like a design).
- **On the PC** (`TaskInbox.chatCodeSubmit`): the diff is checked again (only the task's allowed paths, no security file,
  no `package.json` version change, the privacy scan of every added line: keys, tokens, e-mail addresses, this computer's
  user name and paths), then applied on branch `gem/<task-id>-<slug>` from `origin/main` in the task's own worktree
  (`git apply --check` first), checked with the task's own checks (lint, typecheck, changed tests, as for gcli and
  Antigravity tasks), committed and pushed as that branch. **Never merged; `main` and the release branch are never
  touched** (only `gem/*`, `agy/*`, `ocgo/*`, `gcli/*`, `claude/*` and the inbox branch can be pushed). The task ends done
  or failed with the reason.
- **A refused diff, the second try.** The PC cannot answer the agent's call (the hub never waits for the PC), so a diff
  the PC refuses (it does not apply to the current main, a path outside the task, a secret in an added line, the checks
  fail) puts the task back in the outbox under the id `<id>-r2` with the exact reason in its prompt; `kesher_next_code`
  hands it out again (the next time an agent asks), once. A second refusal fails the task. A `-r2` branch is named
  `gem/<id>-<slug>-r2`.
- **Settings › Task inbox › "צ'אט Gemini (קוד)":** the switch (default on; only low-risk tasks, always) and a daily limit
  (default 20 diffs taken in a day). Off or full: nothing is offered and a late diff is not applied (the task goes back to its
  executor). The task card shows the executor "✧ צ'אט Gemini" with the `gem/…` branch; the quotas page lists "Gemini chat"
  with today's count and the limit.
- While a task is leased to a chat, it is held for it (executor "Gemini chat", no other executor takes it); a lease that runs
  out gives it back to the executor it had.

## Research agents (Gemini scheduled chats pull from KesherAI's queue, Roee 30.11)

Up to 8 recurring Gemini scheduled actions ("KesherAI agent A" … "H", 4 by default) do the research with no input
from Roee: every run calls `kesher_next_research({agent})`, researches the prompt it gets, sends it back with
`kesher_submit_research` (with its `research_id` and `agent`) and stops. KesherAI keeps the queue.

**Set up (once):** Tasks › Research › **Gemini research agents** (סוכני מחקר ב-Gemini): tick "Hand research to the
agents", pick how many agents, and the lease hours. For each agent press **Copy scheduled action**
and paste it into a new Gemini chat with the KesherAI connector on (it says: "Schedule this task: run it every day at 02:00
(Israel time). Title each chat exactly: KesherAI agent A. Each run repeats up to 3 times: call the KesherAI connector
tool kesher_next_research with agent "A". If it returns a prompt, do that research fully and submit it with
kesher_submit_research (with its research_id and agent "A"), then repeat. If it returns idle (the queue is empty), stop
at once and reply only "idle".") Gemini allows a scheduled action at most once a day, so the agents run daily at A 02:00,
B 08:00, C 14:00, D 20:00. The connector must be refreshed in Gemini's
settings once so "Available actions" shows the third tool.

**The queue (תור למחקר):** every waiting research prompt of the Research tab ("New research", a work-list item's
"Research prompt") is in it: the owner's order first, the rest oldest first. ⤒ ▲ ▼ move, ⏸ pauses, ✕ removes (put back
under "Removed from the queue"). A prompt copied by hand, scheduled, or copied in a batch is "sent" and leaves the queue
(a standing chat answers it); a plan prompt never enters it. Each item shows waiting / paused / working (agent, until) /
held by the privacy scan.

**How it flows:** the hub cannot read the PC's queue (sealed end to end), so the PC publishes an **outbox**
(research-queue.ts `buildOutbox`): the first 10 unpaused prompts, each one's own text plus the common output rule once,
packed like a submission and sealed to the hub's own key (`research_outbox`, only from the PC that made the Gemini
connector; another device's outbox is refused). Every prompt and the rule first pass the privacy scan (shared
leak-guard.ts `findLeaks` with this computer's names and the "never send" list); a hit holds that prompt back. It is sent
again when the queue changes (a new prompt, a move, a saved report, a lease event, the agents' settings) and on every new
link. While the agents are off the outbox is empty, so every agent answers "idle". The hub keeps the outbox (the
prompt texts KesherAI chose to publish; they come from the research tab, never from a chat), the leases and the last 100
done ids; making the connector again or revoking it clears them.

`kesher_next_research({agent})` (shared research-agents.ts `pullNext`) answers `{id, title, prompt, until}`: the prompt,
the common ending, and "call kesher_submit_research once with the title exactly …, research_id … and agent …". The
prompt is **leased** to that agent for the lease hours (default 3); the same agent gets the same prompt again until it
submits (one lease per agent); an expired lease returns the prompt to the queue. `{idle: true}` when nothing waits.
`kesher_submit_research` with `research_id` closes the lease (`closeLease`): a live lease of another agent cannot be
closed ("leased to agent A"), and a leased prompt must name its agent. A done id is never handed out again, even before
the PC's next outbox. Every change (leased, expired, done, idle) is sealed back to the PC as `research_lease` (queued
while it is off); the PC shows each slot as idle / working on <title> since <time> / last submitted, and the research
notifications tell "Research agent A finished" and "Research queue is empty" (once until something waits again). The
report itself arrives as any submission does; its `research_id` marks its prompt done even if Gemini changed the title.

**Limits:** agent letters A–H within the configured count (anything else is a tool error), only the `agent` field,
30 pulls an hour for all agents together, outbox at most 10 prompts of 6,000 characters and an ending of 4,000.

**Scheduled runs have no tools (found 30.11): the plain-text pull address.** Gemini's scheduled actions run without
custom MCP apps ("The KesherAI connector tools … are not available in this session"); manual chats do have them. So
the scheduled action does not call a tool. It opens the agent's own link and writes the report in its chat, and the
PC's Gemini reader reads it from there:

- **Hub:** `GET https://<hub>/g/<secret>/<agent>` (long form `https://<hub>/mcp/gemini/<secret>/next/<agent>`), the same
  secret as the connector's address, answers `text/plain` (`Cache-Control: no-store`, `X-Robots-Tag: noindex`): the
  agent's next prompt from the same `pullNext` lease as `kesher_next_research` (the same prompt again until it is done,
  one lease per agent), with the first line `KESHER-RESEARCH-ID: <id>` and how to answer: the whole report in the chat,
  starting with the line `KesherAI#<n> <title>` and the id line, ending with the Tasks section (shared
  research-agents.ts `agentTextPrompt`). Idle (or the hub paused, or an error in words): `idle: … Reply only "idle".`
  A wrong secret is a plain 404; `HEAD` takes no lease; the address's rate limit and the 30 pulls an hour apply; the
  trace keeps only `/g/<secret>`.
- **PC:** the reader opens the newest chats titled "KesherAI agent A" … "H" (at most 8 a run, read-only, like a
  standing chat's tail; one still being written waits) and finds each report by its `KESHER-RESEARCH-ID: <id>` line or
  a line that starts with `KesherAI#<n>` (gemini-agent-chats.ts `agentReports`). A report of a queue prompt not saved
  before is saved as research (library source "Research agent (read from its chat)", RESEARCH_LOG, its tasks and inbox
  work, like a connector submission), its prompt marked done, the queue's lease closed ("Research agent B finished"),
  and its id goes in the next outbox's `done` list: the hub closes the lease and marks it done as
  `kesher_submit_research` with a `research_id` does, so the next pull moves on. A report for an id this PC never made
  is ignored.
- **Research tab:** each agent's **Copy scheduled action** is now the no-tools one ("Schedule this task: run it every
  day at 02:00 (Israel time). Title each chat exactly: KesherAI agent A. Open this link: https://<hub>/g/<secret>/A .
  Do the research it describes now, thoroughly (many searches, at least 15 sources), and write the WHOLE report here in
  this chat, following its format exactly, starting with the line it gives. If the link says idle, reply only "idle".
  Then do it again up to 3 times (open the link again for the next one)."). **Manual chat (with the KesherAI app)**
  copies the tool-based prompt above. The link needs the connector's address on the PC: it is kept when **Connect
  Gemini** makes it (and forgotten on Revoke); an address made before that is pasted once on the card (or make a new one).

**Batches (Roee, 30.11): several researches in one Gemini chat, fewer approvals and pastes.**

- **Pull:** `kesher_next_research({agent, count})` with `count` 1–5 (default 1; anything else is a tool error) returns up
  to that many prompts as `{items: [{id, title, prompt, until}], text}` (research-agents.ts `pullBatch`). The same lease
  rules: each is leased to the agent for the lease hours, and the agent's live leases come back first, so a repeat call
  gives the same prompts (idempotent); it holds at most as many leases as it asks for. `count` 1 (or none) keeps the old
  single shape. The text and each item say: write each as a separate full report (no merging, no shortening), then
  submit once. One call counts once against the 30 pulls an hour.
- **Submit:** `kesher_submit_research` takes either today's single report or `{agent?, reports: [...]}` with up to 5
  entries, each `{research_id, title, report_markdown, sources, tasks, language_and_weight?, agent?}` (an entry without
  its own `agent` takes the top-level one; research-submit.ts `parseResearchCall`). All in one call, so one approval.
  Each entry is checked with the single report's limits and goes its own way (its own sealed parts, lease close and
  dedupe); the answer lists each one's result (sent / already received / not sent and why) and says to resend only the
  ones not sent. Mixing single-report fields with `reports`, more than 5, or an empty list refuses the whole call. The
  Gemini address now reads bodies up to 600 KB (`RESEARCH_LIMITS.batchBodyChars`); each report keeps its 200,000
  characters. A repeat of a research already done sends no second "finished" note to the PC.
- **No-tools link:** `GET /g/<secret>/<agent>?n=3` (n 1–5; another n is a 400 that says idle) leases up to 3 prompts the
  same way and answers a header ("write each as a separate, complete report … each starting with its own title line and
  KESHER-RESEARCH-ID line") and then each prompt as before, every one starting with its own `KESHER-RESEARCH-ID:` line,
  separated by a rule (`batchTextPrompt`). The PC's reader already splits an agent's chat by those lines
  (gemini-agent-chats.ts `agentReports`): each report is saved as its own research, its prompt marked done.
- **Research tab:** each agent card has **Scheduled · 3 researches** (the link with `?n=3`, one open per run:
  `scheduleBatchPullPrompt`) and **Manual · 3 researches, one send** (`manualBatchPrompt`): "Call the KesherAI
  connector tool kesher_next_research with agent "A" and count 3. Do every research it returns fully (many searches, at
  least 15 sources each) and write each as a separate, complete report: no merging, no shortening. When all are done,
  call kesher_submit_research once with agent "A" and reports: one entry per research with its research_id, the title
  exactly as given, report_markdown, sources and tasks. If it returns idle, reply only "idle"."

**Older fallback idea (not built):** if Gemini's scheduled actions cannot call custom MCP tools, the queue can be a Google Drive
file instead: the PC writes the outbox as a Doc in the owner's Drive (drive-sync.ts already syncs there), each agent's
scheduled prompt says "open the KesherAI research queue doc, take the first line not marked taken, mark it 'taken by
agent A <time>', research it", and the report still comes back through `kesher_submit_research` or the reader. Leases
then live in the doc (weaker: no stealing protection, no rate limit).

Code: packages/shared/src/research-agents.ts (outbox, leases, prompts), hub-protocol.ts (`research_outbox`,
`research_lease`), apps/hub/src/hub.ts (`researchOutbox`, `nextResearch`, `submitResearch`), mcp.ts
(`kesher_next_research`); packages/core/src/research-queue.ts (queue order, actions, outbox, lease events, slots),
gemini-reader.ts (`agentQueue`, `configureAgents`, `queueAction`, `researchOutbox`, `leaseEvents`), hub-client.ts
(`pushResearchOutbox`), routes/gemini-reader.ts (`/api/gemini-reader/agents`, `/api/gemini-reader/queue`);
apps/web/src/pages/ResearchAgents.tsx; the pull address: apps/hub/src/connector.ts (`agentPull`), core
gemini-agent-chats.ts and gemini-reader.ts (`readAgentChat`). Tests: shared research-agents.test.ts, core
research-queue.test.ts and gemini-agent-chats.test.ts, the agent and pull-address cases in apps/hub/src/gemini-connector.test.ts. Boards: tools/design/scenarios/research-tab.json (TasksResearchAgents,
TasksResearchAgentsOff).

## Safety

- **Scope:** the Gemini address lists its two submit tools and `kesher_next_research` (it only hands out prompt texts the
  PC published to its outbox); any other tool name is "Unknown tool" and any other method "Method not
  found". Its secret is not an OAuth token: on `/mcp` (Claude's connector) it gets 401. A wrong or revoked secret gets a
  plain 404; `/mcp/gemini` with no credential gets a 401 that points at its own OAuth metadata.
- **Gemini's OAuth (30.11):** Gemini runs OAuth discovery even on the secret address. The hub answers
  `/.well-known/oauth-protected-resource/mcp/gemini[/<secret>]` with the same authorization server but only the scopes
  `research:submit research:pull design:submit`. A client registered (DCR) with Gemini's relay redirect URIs
  (`oauth-redirect[-sandbox|-test].googleusercontent.com/r|a/<id>`, never mixed with other URIs) can only get that
  audience: asking for `/mcp` or the `hub` scope is `invalid_target` / `invalid_scope`, sent back with its `state`.
  Its tokens (PKCE S256, 1 hour, rotating refresh) open only the three tools on `/mcp/gemini` and get 401 on `/mcp`;
  a Claude token gets 401 on `/mcp/gemini`. `state` is sent back exactly (up to 4,096 characters; longer is refused
  on the hub page, never cut). Revoking the connector (or its PC) also ends Gemini's OAuth connections; each one is
  also in the hub's Connected apps as "research and designs only".
- **What went wrong on 30.11:** the hub dropped a `state` longer than 1,000 characters (Google's relay sends a long
  one), so Google answered "The parameter "state" must be set", and the Gemini client had registered for the full
  scope. No token was issued (Google never exchanged the code), and a one-time fix on the next start
  (`migrated:geminiOauthScope1`) ends any full-scope connection of a Gemini relay client (it logs only the count).
- **The secret:** made by the hub (32 random bytes), shown to the PC once, kept only as a SHA-256 hash. Keep the address
  like a password. Who has it can only send research text and design pages (shown only as pictures or in a sandbox) and take the queued research prompts (30 an hour); New address / Revoke ends it at once.
- **End to end:** the hub sees the submission in plain form only in memory, for that one call (as `send_task`). It packs
  it (gzip), cuts it into parts and seals every part with its own key to the PC that made the address; the parts wait in
  the hub's queue up to 7 days while the PC is off. The hub keeps only a count, a time and the last 50 dedupe hashes.
  The PC acks the parts only after the save, so a PC that stops halfway gets them all again.
- **Untrusted text:** everything in a submission is data. It only becomes text in files (scrubbed like a read chat: e-mail
  addresses and home folders hidden); nothing in it is run or followed. Parts sealed by anyone but the hub are dropped.
- Limits: 30 research and 30 design submissions an hour (each report of a batch counts), a body of at most 600 KB (a
  batch of up to 5 reports; a design's 400 KB), the hub's pause stops it.

Code: apps/hub/src/connector.ts (`/mcp/gemini` route), mcp.ts (`handleResearchRpc`), hub.ts (`geminiConnector`,
`submitResearch`); packages/core/src/hub-client.ts (`research_part`, `geminiConnector`), routes/gemini-reader.ts
(`/api/gemini-connector`); apps/web/src/settings/GeminiConnectorCard.tsx. Tests: apps/hub/src/gemini-connector.test.ts,
packages/shared/src/research-submit.test.ts, design-submit.test.ts, packages/core/src/design-proposals.test.ts, and the Gemini cases in hub-client.test.ts and gemini-reader.test.ts.
