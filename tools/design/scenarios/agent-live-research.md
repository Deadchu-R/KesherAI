# 0a — Live agent view (what each agent is doing right now)

Owner (2026-12-18): "אני רוצה גם אפשרות לראות מה סוכנים עושים בלייב" — a live view of what each agent is doing right now.

## Competitor research (from memory of their public surfaces; no network in this run)

- **owlr** — live edit replay: a per-agent coloured caret in the editor, edits stream in as they happen, replayable after the fact. Lesson: colour per agent, caret = "who is here now", not a screenshot.
- **Cursor / Windsurf agent panes** — a side pane per agent: current step, tool calls with results, a diff of the file being edited. Lesson: one pane per agent, step first, diff second, output collapsible.
- **lot-map activity map** — project areas with the avatars touching them, file-collision warnings, last 30 minutes per agent. Lesson: the presence/activity map (r-20261215-211) is the index; the live view is the detail.
- **Claude Code / Codex desktop live views** — a transcript of tool calls and results, live, with the current tool highlighted. Lesson: the event stream is the source of truth; the UI is a projection of it.

## Design (this run)

Board `AgentLiveHe` / `AgentLiveEn` (+ phone variants) in `tools/design/scenarios/agent-live.json`:

- Header: LIVE dot, elapsed time, task id, provider pill (Claude Code / Codex / Gemini / local).
- Current step banner: what the agent is doing now, with file:line.
- Live diff: streaming, per-agent coloured caret, `+12 −3` summary; folded on the phone (expand button).
- Command running: command + live output, `… running` then `2 passed`.
- Last actions: last 4 events with timestamps and provider tag.
- Other agents: presence avatars (shared map, r-20261215-211).
- Footer: events only (no screenshots), off by default — opened on demand, shared presence map.

## Event format (r-20261218-09, provider-neutral JSON)

One event per action, same shape for every provider:

```json
{"seq": 42, "at": "2026-12-30T13:47:52Z", "agent": "claude", "task": "t26",
 "type": "edit", "path": "src/auth/login.ts", "line": 42,
 "diff": [{"op": "del", "text": "if (expiresAt < now) return expired();"},
         {"op": "add", "text": "if (expiresAt <= now) return expired();"}]}
```

Types: `step` (current step), `edit` (diff), `command` (start + output chunks), `read`, `search`, `done`, `fail`. The live view subscribes only while open; when nobody watches, nothing streams (no heavy work).

## Split into tasks (bigger than one)

1. **0a-1** — Event emitter: every provider (Claude Code, Codex, Gemini, local) emits the JSON above; `agent-live.test.ts` covers the stream (this run).
2. **0a-2** — Desktop: live view opened from the task card and the agents page; diff + command output.
3. **0a-3** — Phone: same view over the remote connection, folded diff, light bandwidth (events only).
4. **0a-4** — Presence map link: the live view's "other agents" row opens the activity map (r-20261215-211).

## Constraints this run

- Changes only under `tools/design/scenarios/**` (no `docs/RESEARCH_LOG.md` edit, no network, no installs) — so this entry lives here, next to the board, and the code tasks above are the follow-up.
- No personal data: made-up task id, file and times only.
