# Design boards

`pnpm design:render` shoots every scenario in `scenarios/` (see `packages/core/src/design-render.ts`).

Public copy for outside reviewers (a model with no repo access): https://deadchu-r.github.io/KesherAI/design/ (`index.html` by category, `index.md` and `boards.json` with absolute image URLs, one PDF per category). The "Design boards" workflow (then "API docs", which owns Pages) rebuilds it on every push to main that touches `tools/design/**` or `apps/web/src/**` (`publish-site.ts`; it fails when a scenario or the index holds an email, a Windows user path or a token).
