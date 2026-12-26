# KesherAI in Claude (the hub as a custom connector)

The Kesher Cloud hub (`https://hub.roeetal.com`) is a remote MCP server that Claude can use as a custom connector.
With it, Claude in claude.ai (web, desktop app, phone app) can see and run your KesherAI tasks. It is free on your
Claude plan: custom connectors are part of the plan, and the hub runs on Cloudflare's free tier.

## Connect it (once)

1. **On the PC first:** KesherAI › Settings › Kesher Cloud › tick **"Claude connector may read and run"**. It is off by
   default. Without it Claude sees only what the hub itself knows (devices, agents, counts), and the `kesher_*` tools
   answer "turn it on first".
2. In claude.ai: **Settings › Connectors › Add custom connector**. Name: `Kesher`, URL: `https://hub.roeetal.com/mcp`.
3. Press **Connect** and sign in with Google (the hub's own owner account only). The hub page then asks you to allow
   "Claude"; press Allow. To disconnect later: hub page › Settings › Connections › Revoke.
4. In a chat, turn the connector on from the tools menu, then ask, for example: "what's in my task inbox?",
   "run r-20261127-03", "how much Antigravity quota is left?".

## The tools

| Tool | What it does |
| --- | --- |
| `kesher_tasks` | The PC's task inbox: id, kind (`research`, `deep-research`, `design`, `code`, `task`), title, state, executor, queue place, steps. Filters: `filter` open, running, ended, all; `kind` (one of the five); `executor` (only that executor's tasks); `page` (hub only, 1-100: 1 is the newest 30). Token savers: `summary: true` (counts by state and only the tasks that need action) `limit` (newest N rows) and `fields` (only these columns: `id`, `state`, `title`, `kind`, `executor`, `model`, `queue`, `steps`, `attention`, `updatedAt` (ISO time); unknown names are refused with the valid list). Delta: `since` (ISO time or ms) returns only the tasks whose `updatedAt` is later, and the answer carries `now=<ms>` (the PC's clock) to pass as `since` the next time; `updatedAt` is stamped when a task changes state, steps, executor or note (older tasks fall back to their newest start/end/step time). Same on the hub (phone) and the PC's own `/mcp`. Shows the **task board** view. |
| `kesher_task` | `taskId` (required). One task: state, model, branch, steps so far, the latest steps, its result or why it failed. Token saver: `fields` (the list's columns plus `branch`, `result`, `latest_steps`, `changes`; unknown names are refused). Delta: `since` (ISO time or ms, the `now` of the last answer) answers `Nothing changed since <iso>` when the task's `updatedAt` is not later, else the task with only the latest steps newer than `since` (each step carries its time) plus `now=<ms>`. Same on the hub (phone) and the PC's own `/mcp`. Shows the **task** view (progress bar and steps). |
| `kesher_add_task` | Adds a task the way "+ Task" does: `title` (max 200), `goal` (max 6000), both required; `executor` (`auto` by default, `antigravity` waits for Run). |
| `kesher_add_design` | Adds a design task to the Designs tab (`screen` max 120, `change` max 1500, both required; `refs` optional, max 600, comma separated; `executor` `antigravity` by default, waits for Run). Claude only reviews and publishes. |
| `kesher_batch_items` | Lists what can go to Gemini in one "Copy many" batch (design tasks, research, Deep Research, Gemini code): key `<kind>:<id>`, title, category, waiting / sent; pick by `kinds` (`design`, `research`, `deep`, `code`), `scope` (`all`, `waiting`, `category`), `category` (with scope `category`) or `ids` (exact keys, up to 200, win over the rest). Read only, never the briefs. |
| `kesher_batch_plan` | Plans the batch copy (items per kind, how many copies); same selection arguments as `kesher_batch_items`; the owner copies the prompt in Tasks › Copy many for Gemini. Read only. |
| `kesher_add_research` | Queues a research topic in Tasks › Research (or Deep Research with `deep: true`): `topic` (required, max 200), `context` (optional, max 1500), `deep`; KesherAI builds the Gemini prompt (`KesherAI#n`), Gemini runs it, never Claude. `deep` is an explicit `false` by default: through the connector a topic is never made deep because it is long. No screen control needed. |
| `kesher_research_move` | Moves a waiting research between Research and Deep Research (`taskId`: the prompt's number or its inbox task id; `deep`: true/false, required), keeping its `KesherAI#n`. Same code as the card's "Move to deep / regular research" button (`POST /api/gemini-reader/prompts/:id/deep`); a prompt already sent or done is refused. |
| `kesher_cancel` | Cancels a waiting or queued task, or a research prompt not sent to Gemini yet (`taskId`, required). A running task is stopped only with `confirm: true`; an ended task or a sent research is refused. Same checks as the hub page's Stop. |
| `kesher_add_code` | Adds a code task with real value: `title` and `goal` (required), `check` (max 300; done-when or test command), `paths` (up to 20, relative, no `..`, none forbidden by the inbox settings), `max_files` (1-60, default 15), `risk` (low/normal/high, default normal), `executor` (`auto`, `antigravity`, `local`, `opencode`, `ghostcli`, `gemini-code`, `claude`, `claude-code`, `codex`). Same task as "+ Task". The answer says if it may go to the Gemini code chat (`gemini-code`: low risk, at most 4 files, narrow paths, no security topics); `gemini-code` on a task that is not eligible is refused, not queued. |
| `kesher_task_batch` | 1 to 20 (`TASK_BATCH_MAX`) `kesher_task_action` steps in one call, run in order (`actions: [{taskId, action, to?, confirm?, note?, model?}]`); more than 20 is refused. Answers one short line per task (ok or why refused); a refused step does not stop the rest. Each step counts as one request in the 30-a-minute limit. Saves a round trip per task. Same tool on the hub and on the PC's own `/mcp`. |
| `kesher_task_action` | `taskId` and `action` (required): `run`, `queue`, `unqueue`, `stop` (a waiting task is cancelled), `assign` (give it to another executor: `to`; `confirm: true` to stop a running task or re-run an ended one first), `done` (mark it already built, ends as done without a run; optional `note` max 200: the commit or file), `model` (the task's own model: `model` max 80, empty = the executor's setting; Codex: `<model>@<low|medium|high>`). |
| `kesher_quotas` | What is left of each provider (Antigravity, Claude, OpenCode Go, GhostCLI, Gemini, the local model). Shows the **quotas** view. |
| `kesher_approvals` | The approval cards waiting in the PC's chats (tool, why, preview). No arguments (hub: `device`). Shows the **approvals** view with Allow, Deny and Allow for 10 minutes. |
| `kesher_jobs` | No arguments (hub: `device`). The PC's ComfyUI jobs (picture, sound, video, 3D): running, waiting and the latest finished, with prompt, file count and the failure. Shows the **jobs** view with Cancel and Retry. Text only (files stay on the PC); needs ComfyUI up. |
| `kesher_job` | `jobId` and `action` (required on the hub): `cancel` (leave the queue / interrupt), `retry` (same graph again; refused while a game runs or ComfyUI is down, never starts ComfyUI) or `status` (follows a `kesher_call` job, `xj-...`). On the PC's own `/mcp` only `status` (default) and `cancel` exist, `jobId` only is required. |
| `kesher_approve` | `conversationId`, `requestId` (from `kesher_approvals`) and `decision` `allow`, `deny` or `edit` (only a card marked editable: allows it once with `edited`, max 4000, in place of its one field; the PC checks it again); `forMinutes` (allow only, 1-60). Needs the connector opt-in **and** "let the connected app answer approval cards" (Settings › Use KesherAI from other apps). Dangerous commands and screen control are never answered from here; Deny always works. "For N minutes" keeps the tool allowed in that chat, as the hub page's "Allow for a while". |
| `kesher_agents` | No arguments (hub: `device`). The PC's agents and the task each works on, with its last step. |
| `kesher_night_report` | No arguments (hub: `device`). The night self-check (every 20 minutes, 23:00-08:00): what it started, moved, re-ran, restored, released, what failed and what needs the owner. |
| `kesher_updates` | The PC's version, the newest KesherAI and what is new, and what running work an update would wait for. `when_free` turns on "Install when the computer is free" (running chats and agent tasks finish, new work waits, then it installs by itself); `now` with `confirm: true` is "Stop everything and update now" (what ran is written down and comes back after the restart). Same routes and checks as the Updates page and the phone. `confirm` is for `now` only. Needs a PC on the release that carries it (11.12). |
| `kesher_ask` | One question, one short text answer: `{text, model, ms}`, no task, branch or file. `prompt` (required, max 8000), `system` (max 2000), `maxTokens` (1-2000, default 400), `model`, `prefer` (`auto`, `local`, `cloud`, `phone`, or one provider by name; default `phone`, see the tool text). `prefer` auto: the local model only in its allowed night hours and with no game running, otherwise a free cloud model, then GhostCLI chat. Read only; its own limit is 60 a minute (the other tools 30). Up to 90 s; on `{error: "timeout"}` the caller may try once more. 4 asks at once on cloud models, 1 on the local model; counted in kesher_quotas as "Quick answers". The prompt may go to a cloud provider: no private data (13.12). |
| `kesher_quick_large` | The one-off that lets a large local model (over 8 GB) answer `kesher_ask` in the daytime too: `action` `status` (default), `on` (needs `until` as `HH:MM` on the PC's clock, or `hours`, more than 0 and at most 12) or `off`. Turns itself off at the end and never runs during a game. |
| `kesher_usage_stop` | `fiveHourMax` and/or `weekMax` (10-100; hub: also `device`): where KesherAI stops giving Claude Code new tasks. No numbers: shows them. Lowering applies at once; a change that raises either waits for the owner's yes on a card in Settings > Connector (no "allow for a while"). Needs a PC and a hub that carry it. |
| `kesher_tools` | Tool search: every tool with one line, or only those matching a word (`query`, max 60); `area` or `name` (hub: asks the PC for KesherAI's own tools, see the last section). Asks no device for the plain list. |
| `kesher_call` | Runs one of KesherAI's own tools: `tool`, `arguments` (hub: also `device`). See the last section. |
| `kesher_lead_inbox`, `kesher_lead_reply` | PC's own `/mcp` only (not on the hub): `kesher_lead_inbox` (`peek: true` leaves messages unread) reads what the lead chat left for Claude; `kesher_lead_reply` (`text` required, max 800; `replyTo`: the message id) answers in the lead chat. Same opt-in. |
| `list_devices`, `get_agent_status`, `waiting_for_approval`, `list_tasks`, `send_task` | The earlier tools: what the hub itself sees (metadata only), and sending a task to a PC. |

On the hub every `kesher_*` tool also takes an optional `device` (the PC's id or name; optional when one PC lets the connector in). There are no per-tool scopes: a hub connection has the one scope `hub` (all the tools above), and the owner revokes it on the hub page. The separate Gemini connector has its own submit-only scopes (see Gemini below). All task tools pass the PC's limits: at most 30 requests a minute (60 for `kesher_ask`), and the opt-in must be on.

Views (MCP Apps): where Claude shows apps, the board, quotas, task and update views appear in the chat. Their buttons (Run,
Queue, Stop, Assign) call `kesher_task_action` through Claude; the update view's (Check, Install when free, Update now
with a second tap) call `kesher_updates`. Elsewhere the same tools answer in plain text.

## What stays safe

- Only your Google account can connect (OAuth with PKCE; tokens are kept hashed; hub page › Settings lists and revokes connections).
- The PC decides: while the setting is off it answers nothing. It takes only the requests above (no approvals, no
  settings, no files), at most 30 a minute, and writes each one to its log (`logs/main.log`: what was asked and the
  outcome, never a title or text).
- The hub sends each question sealed to the PC and opens the PC's sealed answer **in memory for that one call only**.
  It is never queued, stored or logged. This is an exception to end-to-end sealing; see docs/SECURITY_REVIEW.md (2026-11-27).
- Answers are scrubbed twice (on the PC and on the hub): home folders, the Windows user name, keys, e-mails and hub tokens are hidden.
- Pausing the hub (hub page › Settings) stops every tool at once.

## Claude Desktop (local)

A direct connection from Claude Desktop on the same PC, with no hub and no sign-in: a Claude Desktop extension (`.mcpb`).

1. KesherAI › Settings › Use KesherAI from other apps: turn the MCP server on, open the **Claude Desktop** tab, press **Download for Claude Desktop**.
2. Double-click `KesherAI.mcpb` (or drag it into Claude Desktop › Settings › Extensions) and confirm. Nothing to fill in: the address (`http://127.0.0.1:<port>/mcp`) is the default and this PC needs no key.
3. Keep KesherAI running. For the task tools also tick Settings › Kesher Cloud › "Claude connector may read and run".

What it is: a zip made on request by `GET /api/mcp-server/claude-desktop.mcpb` (this PC only; `packages/core/src/claude-extension.ts`) with
`manifest.json` (MCPB manifest 0.2, server type `node`, `user_config`: `server_url` and an optional `sensitive` `access_key`, passed to the
bridge as `KESHER_MCP_URL` / `KESHER_TOKEN`; no key is ever packed) and `server/index.js`, the stdio-to-HTTP bridge
`apps/desktop/resources/mcp-bridge.cjs` (the same file the "Claude Desktop" config snippet uses). A key is needed only when
Claude Desktop runs on another computer than KesherAI.

Tools: all of the local MCP server's (chat, models, knowledge, images, speech) plus the connector tools of
`packages/core/src/mcp-connector-tools.ts`: `kesher_lead_inbox`, `kesher_lead_reply`, `kesher_tasks`, `kesher_task`, `kesher_add_task`,
`kesher_add_design`, `kesher_batch_items`, `kesher_batch_plan`, `kesher_add_research`, `kesher_research_move`, `kesher_cancel`,
`kesher_add_code`, `kesher_task_action`, `kesher_task_batch`, `kesher_quotas`, `kesher_agents`, `kesher_night_report`,
`kesher_updates`, `kesher_quick_large`, `kesher_ask`, `kesher_usage_stop` (plus `kesher_tools`, `kesher_call`, `kesher_job` from the exposure tools). They go through the same desk as the hub's (`hub-connector.ts`): same allow-list,
30 a minute, scrub and the same opt-in (off: they say how to turn it on). Approvals on the local server stay `kesher_approve`
behind its own switch. Not signed and no auto-update (re-download after an update that changes tools). Manifest checked (07.12) with `npx -y @anthropic-ai/mcpb validate manifest.json` (CLI 2.1.2): "Manifest schema validation passes" for the manifest `buildManifest` writes; re-run it after changing the manifest. Not yet tried by installing it in Claude Desktop.

## Gemini (27.11)

Gemini CLI (`mcpServers` with `httpUrl`, loopback `/oauth/callback`) can use the full `/mcp` address. The Gemini app
(gemini.google.com) cannot since 30.11: a client registered with Google's relay callbacks
(`https://oauth-redirect[-sandbox|-test].googleusercontent.com/r|a/<id>`) only ever gets the Gemini connector's
research-only scopes (docs/GEMINI_MCP.md, "Gemini's OAuth"). Approval is only by the signed-in owner on `/connect`,
which carries on by itself once the owner signs in elsewhere. MCP Apps
views (ui://kesher/*) may not render in Gemini; every tool also answers in text.

Research results only: the **Gemini connector** (docs/GEMINI_MCP.md, 30.11) is a separate, submit-only address
(`/mcp/gemini/<secret>`, one tool `kesher_submit_research`), made and revoked from KesherAI's settings.

## KesherAI's own hub as a connector in KesherAI (sign-in test, 29.11)

The first real test of KesherAI's connector sign-in (`packages/core/src/mcp-oauth.ts`): KesherAI signs in to its own hub
the way Claude does. Run it through KesherAI on the PC:

1. Connections › Tools from other apps › **Add a connector by URL**. Name: `KesherAI hub`, URL: the hub's `/mcp` address
   (the same one Claude uses above). Leave the advanced settings empty (KesherAI registers itself).
2. KesherAI connects, gets 401, and opens the hub's consent page in the system browser. Approve. The browser shows
   "Signed in" from `127.0.0.1:<random port>/callback` and the listener closes.
3. The row shows "Signed in … · renews by itself" and its tools (`kesher_tasks`, …). Turn on "Claude connector may read and
   run" if the tools answer that it is off.
4. In a new KesherAI chat: "Run kesher_tasks and list my open tasks". Approve the call if asked; the answer lists the board.
5. Phone check (remote): turn the connector off and on, or Sign out, so it needs a sign-in; open a chat on the phone. The
   card says "Signing in happens on the PC" with **Open the PC's browser**: it opens the consent page in KesherAI's browser on
   the PC and shows it on the phone (#/browser). Approve there; the card goes away.
6. Check that nothing leaked: `mcp-auth.json` in the data folder holds `{"v":2,"sealed":"enc:v1:…"}` (no token text), and the
   server log has no `access_token`.

The same flow is covered without the network by `mcp-oauth.test.ts` (fake authorization server + MCP server).

## KesherAI's own tools for any MCP client (WORK_LIST item 00)

Besides the task tools, the connector opens KesherAI's tools for design, 3D, sound, pictures, video, game engines and study,
so one prompt ("make a small game") can chain them from Claude, Gemini or any MCP client.

- Three tools, the same on the PC's own MCP server (`/mcp`) and through the hub: `kesher_tools` (no arguments: the areas and
  whether each is on; `area`, `query` or `name`: the tools, and with `name` the JSON schema), `kesher_call` (`tool`,
  `arguments`) and `kesher_job` (`jobId`, `action` status or cancel). A quick tool answers at once; a long one (a model) answers
  with a `jobId` (`xj-...`) and is followed with `kesher_job`. Through the hub a call waits about 3 s before it gives the job.
- Nothing is listed by hand: `packages/core/src/tool-exposure.ts` reads KesherAI's chat tool list and puts each tool in an area by
  name (`packages/shared/src/tool-exposure.ts`, `EXPOSURE_AREAS`). A new tool of the app is reachable the same day.
- Gates, in order: "Claude connector may read and run" (everything) > the area's switch (Settings > Connector; areas that change
  files start off, a "Game dev" preset turns on design, 3D, sound, pictures and engines) > the tool's own schema > the owner's
  yes for every tool that is not read-only (state `awaiting_approval`; the owner answers on the Connector page, the chat card or
  the phone, "Allow for 10 min" lets a chain run). A client can never answer it. Tools that run any code the caller writes
  (`NEVER_EXPOSED`) are not offered at all. Text that comes back has the home folder and user name hidden and is cut.
- Models stay closed: the exposure loads nothing; a tool loads its model at first use. Jobs are kept in memory for an hour.
- Check on a real client: docs/DEVICE_CHECKS.md, "Connector".
