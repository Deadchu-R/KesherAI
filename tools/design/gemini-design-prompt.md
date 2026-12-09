# Gemini design prompt (KesherAI design boards)

Kept in the repo (04.12: the earlier copy lived only in a chat workspace and was lost). Paste it into the scheduled
Gemini design chat; each answer block that starts with the line `KesherAI design:` is saved by KesherAI into
`tools/design/incoming/` (a cut-off block is saved as `.PARTIAL.html`).

## Rules for every board
- Follow docs/DESIGN_RULES.md (tokens, spacing and type scale, radii, states, icons, motion, RTL).
- One self-contained HTML file per board, no external assets. Dark theme, the same style as the rest of the KesherAI
  design doc (panels, rounded cards, accent colour, muted small text). Hebrew RTL first; English labels only where the app
  shows them.
- Each board shows the screen at 1280 px (desktop) and 390 px (phone), and the in-chat view (card in a message, side
  panel), because every page also works inside the chat.
- No text may escape its box at 390 px or 1280 px. No glow, no marker covering a design, nothing behind "tap to open".
- For a changed screen, put the old version next to the new one so the differences are visible.
- Start each board with the line `KesherAI design: <board id> <title>` and then the HTML.

## Screens owed (from HANDOFF, 04.12)
Group A, tasks and inbox
1. Task search (Task inbox list with a search box).
2. "Waiting for my approval" section.
3. Refresh-now button and the minimizable agent bar (bar at the bottom, under any open sheet).
4. Proposal card with size/priority chips and the lead estimate.
5. Task inbox "Providers" tab and its in-chat card (usage per provider).

Group B, settings
6. Settings > Task inbox "Alerts to Claude" card (off by default).
7. Settings > Agents "Context" box (observation masking switch, off).
8. Settings > Model team "Distill" box, and the Usage page Distill card.
9. Gemini chat cap picker (60 / 200 a day).

Group C, health and updates
10. Health "Engines and tools" card (one row per engine and tool, a failed or slow lookup is its own row).
11. Updates page "did not install" line.

Group D, designs and chat
12. Designs "published" section and the autoDesign switch.
13. Chat model picker (04.12): search first; "⚡ מהיר על המעבד · מנתב" on top (recommended); section "על המחשב"
    (built-in local, then LM Studio / Ollama); section "ספקים" headed by "✨ אוטומטי", then cloud providers. Also the
    state while searching "qwen" (CPU entry still on top). Old picker next to the new one.
14. Code page agent bar with the Freebuff buttons (start / update / install), next to Antigravity CLI and Claude Code.
