# The lead chat "🧭 שיחת ניהול" (`#/lead`)

Roee, 2.12. Research: [r-20261202-14](research/r-20261202-14.md) (router on a light local model, the lead's job). The research
numbered 39 in the lead's list was not found in the repo by that number; its tasks go on the board and the work list, and this
page lists the tasks already built so nothing is added twice.

## Role
The lead chat does most of what the Claude lead does, except writing code, designing screens and doing research:
project manager + product manager + task manager + a professional Roee can talk to. It
- understands whether a request is a new and important task, already done, or something missing;
- checks before it adds: the board (title fuzzy match), the work list and the research queue ("כבר קיים: …", "כבר עשינו ב-…", "חסר — להוסיף?");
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

## Phased tasks (also in docs/WORK_LIST.md, category 0a)
Phase 1 (done above). Phase 2 and on:
- [S] Lead decides "important new task vs. noise": a size and priority guess shown on the proposal (uses `pickCodeExecutor`, `sizeOfRequest`).
- [S] A task that failed on most providers goes to the Claude channel by itself (`failed-on-most-providers`), with its id and last failure.
- [S] "Task too big" goes to the Claude channel when the code route picks Claude and the quota guard stops it.
- [M] Daily summary card from the lead (what finished, what waits for Roee), from the same live data.
- [M] Dedupe against docs/research titles (the index file), not only the research queue.
- [M] Lead asks for approvals proactively: a stuck task, an expiring quota, a release waiting, as one card each.
- [M] Surface registration (surfaces.ts): the panel and the approval cards as chat surfaces, with the design board.
- [L] Lead as a scheduled manager: a morning pass over the board that proposes re-ordering, splitting and closing.
- [L] A longer memory for the lead: decisions Roee made, kept short, so the same question is not asked twice.
