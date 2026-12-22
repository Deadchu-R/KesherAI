# Live agent presence: avatar and activity map (proposal, task 16)

Merged from r-20261215-183 (open-bot-avatar) and r-20261215-200 (lot-map style activity map). **Design only**: nothing
in the app changes. Building it into the main interface waits for Roee's OK.

## Boards (design canvas, group "סוכנים · Agents")
`tools/design/scenarios/agent-presence.json`, each at 1280 and 390 px, Hebrew and English:
- `AgentPresenceAvatarsHe` / `AgentPresenceAvatarsEn`: agent cards (avatar, name, state word, what it does now, for how
  long), the closed avatar stack for the agent bar and chat header, the six avatar states, the setting card (off by
  default) and the empty state.
- `AgentPresenceMapHe` / `AgentPresenceMapEn`: project areas (`apps/web`, `packages/core`, ...) with the avatars of the
  agents touching them (framed file = editing, grey = reading), the file-collision warning with "Pause Codex", filter
  chips, and a 30-minute lane per agent (reading / editing / checks / waits for you). On a phone the quiet areas fold away.

They are static HTML boards (like `PhoneModelAvailability`), so they render without new app code.

## Design choices
- Avatar: a 40 px (28 px in rows) circle, ring colour = provider, two eyes, a state dot. Working = a turning arc (the only
  loop, off with reduced motion); the state is always a word too, never colour alone.
- Tokens, radii, type sizes and RTL rules from `DESIGN_RULES.md`; provider colours are new (`--p-claude`, `--p-codex`,
  `--p-gemini`, `--p-local`, `--p-self`) and would become tokens.
- Data: the agent board (`/api/task-inbox/agent-board`, it already has states and file overlaps) and the existing event
  stream; the map needs each run's touched files (read vs edit) added to that feed. No new core dependency.

## Cost and phone
- Setting "Live agent presence": **off by default**; off = no polling and no extra events.
- Computer refreshes every 2 s; phone over remote every 10 s and stops while the page is hidden.

## License
The avatars are drawn fresh; no open-bot-avatar code is used. If its code is reused later, keep its MIT notice
(copyright line and license text) at the top of the copied file and list it in `docs/LEGAL.md`.

## Open
- The task asks for the boards to be drawn by a non-Claude agent (Gemini). These first boards were drawn by Claude so the
  canvas has something to review; Gemini can redraw them with `"replaces"` on the same ids.
- Roee's OK before any of it goes into the main interface.
