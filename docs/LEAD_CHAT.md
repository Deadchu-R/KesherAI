# The lead chat "🧭 שיחת ניהול" (`#/lead`)

Roee, 2.12. Research: [r-20261202-14](research/r-20261202-14.md) (router on a light local model, the lead's job). The research
numbered 39 in the lead's list was not found in the repo by that number; its tasks go on the board and the work list, and this
page lists the tasks already built so nothing is added twice.

## Role
The lead chat does most of what the Claude lead does, except writing code, designing screens and doing research:
project manager + product manager + task manager + a professional Roee can talk to. It
- understands whether a request is a new and important task, already done, or something missing;
- checks before it adds: the board (title fuzzy match), the work list, the research queue and the research index (docs/research/INDEX.md) ("כבר קיים: …", "כבר עשינו ב-…", "חסר — להוסיף?");
- asks Roee for approvals (approval cards with Approve / Deny that act directly);
- reports status ("מה מחכה?", "איפה עומדת משימה X", the status and next-in-line answers) without the model where it can;
- routes work: code to OpenCode / GhostCLI / Gemini-code / local; design to the design agents; research to Gemini; big,
  architectural or security work to Claude (only after Run, never past 95% of the weekly window).
The light-model routing (shared/lead-chat.ts `classifyLead`) stays as it is.

## Built (stage 2, 2.12)
- Pinned first in every menu (sidebar, top-bar menu, phone drawer; `useAppMenu`), with a badge: approvals + failed tasks + tasks waiting for approval.
- Live feed: `GET /api/lead-chat/live` (SSE) sends a status card for each task note the notifier sends (`Notifier.onNote`, `cardOfNote`); the page then reads the board and approvals once (ETag), no timers.
- "מה מחכה" panel (waiting per executor + next, running with step, items needing him; each row opens the task) and approval cards.
- Check before add: `findExisting` in `lead-feed.ts`, used by `LeadDesk` for research / design / code.
- Channel to Claude (below).

## Channel to Claude
Lead to Claude: "שאל את קלוד: …" (or the lead itself, for a question, a decision, a task too big, a task that failed on most providers) puts an
item in the "for Claude" queue (`lead-inbox.ts`, `POST /api/lead-chat/channel`); the page shows it as "נשלח לקלוד".
Claude to lead: MCP tools on KesherAI's own MCP server (same switch as the other `kesher_*` tools, "Claude connector may read and run"):
- `kesher_lead_inbox` (`peek`): reads what is pending and marks it read.
- `kesher_lead_reply` (`text`, `replyTo`): posts Claude's answer or status as a "Claude" card in the lead chat.
Texts are cut and stripped of markup; at most 100 items are kept in `lead-inbox.json`.

## Automatic alerts to Claude
Settings > Task inbox > "Alerts to Claude" (`taskInbox.leadAlerts`: `on`, `count` X, `windowMin`; off by default, X 3, window 60 min).
- X failures of one kind inside the window, or the same provider failing X runs in a row, send ONE summary per window and kind: task ids,
  providers, codes and the last reason. Kinds: provider (quota, limits, outage), ours (privacy guard, path rules), model (no output, tests), other.
  A stop by the user is never counted. The reason is the classified one, never the raw note.
- A task failed on 3 different executors with no retry left goes alone (`failed-on-most-providers`).
- With a GitHub account connected, the autonomy tick (every 5 minutes) tells about a failed run on `main` or `release` (release build or
  security check, like `gh run list --branch release`), once per run, naming the branch; the first look at each branch after a
  start only records what already failed.
- The channel is read only while Claude is in an active session or a scheduled task checks it (`kesher_lead_inbox`); there is no phone push.
- The settings use the normal settings route, so they work in remote exactly as on the PC.

## Phased tasks (also in docs/WORK_LIST.md, category 0a)
Phase 1 (done above). Phase 2 and on:
- ✅ [S] Lead decides "important new task vs. noise": `leadEstimate` (lead-feed.ts; no model) gives size S/M/L and important/noise with the rule that decided (security, fault, big, stuck board task, open work-list line, small, new); the proposal card shows it as chips.
- ✅ [S] A task that failed on most providers (3 different executors, nothing will run it again) goes to the Claude channel alone (`failed-on-most-providers`, `sendFailedOnMost`), with its id and last failure.
- ✅ [S] Repeat-failure alerts (`lead-alerts.ts`, kind `failure-summary`): see "Automatic alerts" below.
- ✅ [S] "Task too big" goes to the Claude channel when the code route picks Claude and the quota guard stops it (`sendTooBigForClaude`, inbox-runner.ts: a 429 block — usage limit, today's cap, 5-hour/weekly threshold — once per task; with "Alerts to Claude" on).
- ✅ [M] Daily summary card from the lead (what finished, what waits for Roee), from the same live data: `buildDaily` / `answerDaily` (lead-feed.ts), `DailyCard` (LeadLive.tsx); last 24 hours, rows open the task; a typed "סיכום יומי" / "daily summary" is answered without the model. Board `LeadDailySummary` (tools/design/scenarios/lead-chat.json).
- ✅ [M] Dedupe against docs/research titles (the index file), not only the research queue: `researchIndexTitles` + `findExisting` kind `research-done` (lead-feed.ts); the lead reads docs/research/INDEX.md through git with HANDOFF and WORK_LIST (5-minute cache) and answers "כבר נחקר: r-… · topic" (number first). Topic words every research has (Gemini, research, מחקר…) do not count.
- ✅ [M] Lead asks for approvals proactively: a stuck task, an expiring quota, a release waiting, as one card each: `proactiveCards` (lead-feed.ts), `ProactiveCards` (LeadLive.tsx). Stuck = running over 45 min (Stop); release = a new version waiting 30+ min for a free moment or given up for today (Install now = POST /api/updates/apply force); expiring quota = Claude's weekly window resets within 24 h with 25+ points below the stop line and Claude Code tasks waiting (Run the next). "Later" hides a card on that device until its situation changes. Board `LeadProactive`.
- ✅ [M] Surface registration (surfaces.ts): the panel and the approval cards as chat surfaces, with the design board: the read-only chat tool `lead_status` (lead-status-tool.ts, offered with `provider_usage`) answers in counts and short titles and opens the `lead-status` surface (lead-surface.ts, pages/LeadSurface.tsx): a card in the message with the counts and Approve / Deny that act directly, and a panel that is the same live part as #/lead (full screen on the phone). Board `LeadChatSurface`; size budget 12 KB (not measured yet).
- ✅ [L] Lead as a scheduled manager: the morning pass (`shared/lead-morning.ts`, `core/lead-morning.ts`). Settings > Task inbox > "Morning pass" (`taskInbox.leadMorning`: `on`, `time`; off by default, 07:30). Once a day at that time (checked every 5 minutes; a PC that was off runs it at its first check that day) it reads the board and PROPOSES: close (a newer duplicate title, 80% of words; waiting 45+ days and never queued), re-order (a "high" weight on a less important category than the line's top, or a "low" weight on the top one: back to normal), split (size L or a goal over 2500 characters: approving sends the task to the Claude channel). At most 4 per kind, 10 in all, shown as `MorningCards` in the lead chat page and its chat surface (Apply / Reject / Later act through `POST /api/lead-chat/morning/decide`, no model), a phone note says how many wait. "Check now" = `POST /api/lead-chat/morning/run`.
- ✅ [S] The lead's memory of decisions: `lead-morning.json` on the PC holds only the proposal id (kind, task ids), the answer and the time, never titles or texts; approve is kept 30 days, reject 90, later 20 hours, newest 200. A refused approval (the task already ended) remembers nothing. Nothing leaves the PC.
