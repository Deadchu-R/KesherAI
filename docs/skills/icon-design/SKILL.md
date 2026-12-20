---
name: icon-design
description: Optional. Audit and draw a consistent SVG icon set (stroke width, cutouts, paint, light/dark gallery at 16/24 px next to Hebrew and English text). Load only for a design task that needs icons.
---

# icon-design (optional skill)

Source: github.com/Jaksenc/icon-design (MIT): an agent skill (`SKILL.md`) plus a dependency-free Python tool `icon_tool.py` (Python 3.10+). Added at Roee's request, 20.12.

## When to use
Only when a design task changes or adds icons. Do not install it for other tasks, and never run its Python tool otherwise.

## Install (only when needed)
1. Ask first: this is a download (AGENTS.md safety rule). Fetch the repo into a new, empty folder outside `apps/`, and do not run anything from inside that folder.
2. Read its `SKILL.md`, then run the tool in isolated mode with the script path as an argument (`python -I <path>/icon_tool.py ...`). It needs no dependencies and no network.
3. Remove the folder when the task ends. Nothing from it is committed except the SVG paths you drew.

## What KesherAI checks
The set lives in `apps/web/src/ui/glyphs.ts`, drawn by one shared component, `LineIcon`/`Glyph` (`apps/web/src/ui/Glyph.tsx`): 24 px grid, one stroke width (1.6), round ends and joins, no fill, `currentColor`.
- Without Python: `apps/web/src/ui/glyphs.audit.test.ts` (node:test) checks canvas margin, paint, decimals, duplicates and the single stroke width.
- With the tool: run its audit on an export of the set, and build the light/dark gallery at 16 and 24 px beside a Hebrew and an English label. Look at it at 390 px and 1280 px.

## Rules for new icons
- Same grid, stroke and caps as the set; pairs (upload/download, plus/close) mirror each other.
- Cutouts (gaps in a line) at least 1.5 px; nothing closer than 1.5 px to the edge.
- Directional icons (arrows, back/forward) flip in Hebrew (RTL); symmetric ones do not.
- Match the redesign boards in the design doc (Gemini designs are the reference).
