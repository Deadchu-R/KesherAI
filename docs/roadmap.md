# Roadmap view — template for layout and content

Template for the **Roadmap view** in KesherAI's hub/app (`#/roadmap`): priorities 0a–0c and categories 1–15,
with their progress and linked research/tasks. This file designs the content; the page reads the same rows
from the task inbox (`GET /api/task-inbox/tasks`, category + status) and the research library
(`GET /api/research`), so nothing here needs to be maintained by hand once the view is built.

Research behind it: KesherAI roadmap audit and research…
(`docs/research/r-20261202-68.md` → `gemini-2026-12-02-kesherai-roadmap-audit-and-res.md`).

## Status legend

| Tag | Means |
| --- | --- |
| ✅ | Done (shipped and verified) |
| 🔨 | In progress |
| 🟨 | Partial — part of it works, part blocked |
| ⬜ | Not started |
| 📚 | Research exists (link it) |
| ⚠️ | Blocked / needs Roee |

## Priorities (0a–0c) — from `docs/WORK_LIST.md` "Order of work by whole categories"

| id | Priority | Status | One line | Linked research | Linked tasks |
| --- | --- | --- | --- | --- | --- |
| 0a | Autonomy (most important) | 🔨 | Research queue fills itself (5/5), updates install per component (4/5), self-release dry-run → real, GitHub sign-in so PRs/auto-merge run | — | `category: 0a` |
| 0b | Remote control of the PC with several monitors | 🟨 | Pick a monitor, switch, the phone sees and drives it | `gemini-2026-11-30-remote-control-of-a-pc-with-se.md` | `category: 0b` |
| 0c | Approvals from a watch (Wear OS) | 🟨 | Approve / deny / run from the watch; number-match for high-risk asks (5.12) | `gemini-2026-11-30-approvals-from-a-wear-os-watch.md` | `category: 0c` |

## Categories 1–15

Category ids 1–10 are the ones the dispatcher knows (`packages/shared/src/task-category.ts`,
`TASK_CATEGORIES`); 11–15 are reserved in this roadmap and must be added there (or mapped to the named
categories `engines`, `models`, `editors`, `study`, `platform`, `redesign`, `future`) when the view is built.

| # | Category | Status | One line | Linked research | Linked tasks |
| --- | --- | --- | --- | --- | --- |
| 1 | Check what shipped today | ⬜ | Daily shipped-features check (chat checks re-run, web search re-timed) | — | `category: 1` |
| 2 | _TBD — from WORK_LIST order of work_ | ⬜ | — | — | `category: 2` |
| 3 | _TBD_ | ⬜ | — | — | `category: 3` |
| 4 | Live scene view in the chat | 🟨 | Live picture from the engine, "live view", model sees what it edits | `gemini-2026-11-30-game-engines-a-unity-like-work.md` | `category: 4` |
| 5 | Task dispatcher on the CPU + its chat | 🔨 | Phone model as the organizer; dispatcher orders by category first | `gemini-2026-11-30-how-competitors-orchestrate-mo.md` | `category: 5` |
| 6 | The phone's own model | ⬜ | Gemini Nano / LiteRT as a provider when the PC is offline | `gemini-2026-11-30-the-phone-s-own-model-when-the.md` | `category: 6` |
| 7 | Travel assistant | 🔨 | Flights price calendar, stays and tours as three separate chat systems | `gemini-2026-11-30-one-travelpayouts-partner-toke.md`, `gemini-2026-11-30-public-transport-mcp.md` | `category: 7` |
| 8 | Every Claude connector and plugin | 🔨 | Remote MCP with OAuth, .mcpb, Claude Code plugins | `gemini-2026-11-30-remote-mcp-servers-with-full-o.md`, `gemini-2026-11-30-claude-mcpb-desktop-extensions.md` | `category: 8` |
| 9 | Phone & hub | 🟨 | Phone opens the PC's browser, hub surfaces on every device | — | `category: 9` |
| 10 | Morning design-doc publish + report | ⬜ | Publish tonight's boards ~10:00, then a morning report | — | `category: 10` |
| 11 | _TBD — next category slot_ | ⬜ | — | — | `category: 11` (not in `TASK_CATEGORIES` yet) |
| 12 | _TBD_ | ⬜ | — | — | `category: 12` (not in `TASK_CATEGORIES` yet) |
| 13 | _TBD_ | ⬜ | — | — | `category: 13` (not in `TASK_CATEGORIES` yet) |
| 14 | _TBD_ | ⬜ | — | — | `category: 14` (not in `TASK_CATEGORIES` yet) |
| 15 | _TBD_ | ⬜ | — | — | `category: 15` (not in `TASK_CATEGORIES` yet) |

## Layout notes (desktop and 390 px phone)

- Header: view title, overall progress summary (done / in progress / total), a status-legend chip row.
- Two sections in one column: **Priorities** (0a–0c) first, then **Categories** (1–15), each row a card:
  `id badge · name · status tag · progress bar · one line`.
- Each row expands (or links) to: linked research reports (`#/research/<id>`) and linked inbox tasks
  (`#/inbox` filtered by category) — so research and tasks are one tap away.
- Desktop: two columns (priorities left, categories right) or a single readable column; phone at 390 px:
  one column, rows stack, id badge + status on the first line, name below, links as small chips — no
  horizontal scroll.
- Progress: compute per category from inbox task statuses (`done` + `partial` count as progress, `failed`
  shown as ⚠️); a category with no tasks shows "—".
- Language: Hebrew + English through `L(he, en)`; table headers and chips must wrap at 390 px.

## Open items

- ⬜ Decide what categories 2, 3 and 11–15 are (they are not named in `docs/WORK_LIST.md` today) — until
  then the view shows the `TBD` placeholder rows above.
- ⬜ Add the missing ids to `TASK_CATEGORIES` (+ `TASK_CATEGORY_NAMES`) when decided, so the dispatcher
  orders them too.
- ⬜ Build the view: route `#/roadmap` in `apps/web/src/App.tsx`, nav entry in `Sidebar.tsx`, data from
  `/api/task-inbox/tasks` + `/api/research`.
