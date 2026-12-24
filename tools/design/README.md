# Design boards

`pnpm design:render` shoots every scenario in `scenarios/` (see `packages/core/src/design-render.ts`).

Public copy for outside reviewers (a model with no repo access): https://deadchu-r.github.io/KesherAI/design/ (`index.html` by category, `index.md` and `boards.json` with absolute image URLs, one PDF per category). The "Design boards" workflow (`.github/workflows/design.yml`) rebuilds and deploys it on every push to main that touches the boards, the interface, the hub or the renderer (`publish-site.ts`; it fails when a scenario or the index holds an email, a Windows user path or a token, and nothing is published then).

The site's `index.html` is the design document (`site-html.ts`, `site/canvas.css`, `site/canvas.js`, `site/canvas-math.js`):
one zoomable, pannable canvas per category (scenario files with the same `group`), each board as artboards (desktop
1280 and phone 390 side by side) with a small label (titles, screen, when it last changed). Wheel or pinch zooms, drag
pans, + − 0 1 and the arrows work too; pictures load only when their artboard is in sight. A board's date is the newest
git commit touching its scenario lines; the newest board of each category is marked. For a redesign, keep the old board
in its scenario and give the new one `"replaces": "<old board id>"`: the canvas shows the old one beside the new one.
New boards appear by themselves the next time the workflow runs; nothing is edited by hand.

## Waiting for approval

The site's "מחכה לאישור · Waiting for approval" button shows only the boards the owner has not approved yet, newest
first (one row across all categories), and says so plainly when there are none. The only source is
`tools/design/waiting.json`:

    { "boards": ["BoardId", "OtherBoardId"] }

- **A new board that needs the owner's approval:** add its `id` (as in `scenarios/*.json`) in the same commit as the
  board. For a redesign, list the new board (it is shown beside the old one).
- **The owner approved it (or dropped it):** remove the id in the commit that records the answer
  (`docs/NEEDS_ROEE.md`). An empty list is `{ "boards": [] }`.
- A board not in the list counts as approved. An id that no scenario has fails `site-html.test.ts`.
- A change to the list renders no board: the next publish only rebuilds the page.

The boards that waited in `docs/NEEDS_ROEE.md` on 23.12 were all approved on 24.12, so the list started empty.

## Fast publish

A push renders only what changed (`incremental.ts`, `changed-boards.ts`):

1. **Last set.** The `design-site` artifact of the last good run on main (or the live site's `boards.json` and pictures).
   Its `boards.json` says which commit it shows (`commit`) and holds each picture's SHA-256; a picture is reused only when
   its file matches the hash.
2. **Which boards.** `git diff <commit> HEAD`:
   - a scenario file: the boards whose JSON changed or are new; a change outside `boards` (mocks, target, now) counts for
     the whole file; only `group` changed: no render.
   - `apps/web/src/**`: the import graph from `main.tsx`. A file the app shell uses (App.tsx and everything it loads
     besides its page modules: shared CSS, tokens, i18n, the sidebar, the surfaces) renders every board. A file only page
     modules use renders the boards whose route opens those pages (routes as App.tsx picks them), plus the boards whose page
     lives in App.tsx itself (Home). Tests render nothing.
   - `apps/hub/**`: the hub boards. `plugins/<name>/ui/**`: the `#/p/...` boards.
   - the renderer (`design-render/canvas/png/scenarios/hub.ts`, `replace-file.ts`, `render.ts`), `packages/shared/src`,
     the web build setup, the lockfile: every board. Anything else (site page code, docs, server routes): no render.
   - plus the boards the last set marked `stale`, and any board whose reused picture is missing or fails its hash.
3. **Quick or full.** Up to 40 boards render in the same job (`quick`), then `check` makes sure every board has its
   pictures. Full (the 10 sharded jobs) when there is no last set, it has no commit or an unknown one, a shared file
   changed, more than 40 boards changed, a board is still missing a picture after the quick render, every night (01:17
   UTC) and by hand (Run workflow, "full").
4. **Never drop a board.** After a full render a board that failed keeps its last verified picture and is listed in
   `boards.json` `stale` (the next run renders it again); a board that never rendered is listed in `failed` and left out
   (a later quick run does not go full for it again).
5. **Page and deploy.** `publish-site.ts --meta plan.json --prev prev` writes index.html, index.md, boards.json and one
   PDF per category from the whole set (a category whose pictures did not change keeps its PDF). The `deploy` job puts
   the new `/design/` into the last deployed Pages site (its `github-pages` artifact, kept 30 days) and deploys it; when
   there is none, it starts "API docs" with this run's boards (`design_run`).

Expected time on GitHub: a new or changed board (scenario change) about 4-5 minutes (install, build, render the board,
page, deploy); a page-only change or PC pictures about 2 minutes; a shared change runs the full render (about 13 minutes).

## Pictures from the PC

Boards rendered on the PC (`pnpm design:render`, or the Design page's render, into `out/kesher/shots`) can go on the site
without a CI render:

    node --conditions=source --import tsx tools/design/push-pc-shots.ts [--only Id1,Id2] --push

It makes one commit on top of HEAD with `tools/design/pc-shots/` (the PNGs and `manifest.json`: each one's SHA-256 and
the commit they were rendered from), points the `design-shots` branch at it and force-pushes it (the working tree is not
touched; each push replaces the last). The workflow on that branch starts a run on main, which takes only PNGs named after
a board picture of the scenarios whose hash matches the manifest, lays them over the set (they win over old pictures and
over rendering that board) and rebuilds the page. A design-shots commit is applied once (`pc` in boards.json); later runs
reuse those pictures like any other until the board changes again.
