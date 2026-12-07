# Design boards

`pnpm design:render` shoots every scenario in `scenarios/` (see `packages/core/src/design-render.ts`).

Public copy for outside reviewers (a model with no repo access): https://deadchu-r.github.io/KesherAI/design/ (`index.html` by category, `index.md` and `boards.json` with absolute image URLs, one PDF per category). The "Design boards" workflow (then "API docs", which owns Pages) rebuilds it on every push to main that touches `tools/design/**` or `apps/web/src/**` (`publish-site.ts`; it fails when a scenario or the index holds an email, a Windows user path or a token).

The site's `index.html` is the design document (`site-html.ts`, `site/canvas.css`, `site/canvas.js`, `site/canvas-math.js`):
one zoomable, pannable canvas per category (scenario files with the same `group`), each board as artboards (desktop
1280 and phone 390 side by side) with a small label (titles, screen, when it last changed). Wheel or pinch zooms, drag
pans, + − 0 1 and the arrows work too; pictures load only when their artboard is in sight. A board's date is the newest
git commit touching its scenario lines; the newest board of each category is marked. For a redesign, keep the old board
in its scenario and give the new one `"replaces": "<old board id>"`: the canvas shows the old one beside the new one.
New boards appear by themselves the next time the workflow runs; nothing is edited by hand.
