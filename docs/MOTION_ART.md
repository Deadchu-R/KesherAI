# Animated icons and line-art (task 16)

Design proposal, preview only. It is not used by any page yet: merging it into the main UI needs Roee's OK.

## What there is
- `apps/web/src/motion/line-art.tsx`: `LineIcon` (9 icons on a 24 grid, 1.75 stroke, round caps), `EmptyArt`,
  `LoadingArt`, `ExplainerArt`. Each shape is a stroked path with `pathLength="1"`; one CSS rule draws it in.
- `apps/web/src/motion/motion-art.css`: the draw, loop, float and pulse keyframes. Colours are tokens only
  (`currentColor` from `--text-2`, accent strokes from `--accent`), so light themes and accent changes follow.
- Preview page `#/motion-preview` (not in the sidebar), `?board=icons|empty|loading|explainer` for one part.
- Canvas boards (`tools/design/scenarios/motion-art.json`, desktop 1280 and phone 390): `MotionIconSet`,
  `MotionEmptyState`, `MotionLoading`, `MotionExplainer`.

## Size and performance
- No dependency: the art is inline SVG paths in one module (about 5 KB source, under 2 KB gzipped) and 1 KB of CSS,
  loaded only by the page that imports it (the preview is a lazy chunk).
- Motion is CSS only (`stroke-dashoffset`, `transform`, `opacity`): no JavaScript timers, no layout work per frame.
  Icons draw once on mount (0.6 s) or on hover; only the loading art and the empty-state line loop.
- `prefers-reduced-motion: reduce` turns every animation off and shows the finished drawing.
- Text sits beside the art, never inside the SVG, so Hebrew and English wrap in their own boxes (checked to wrap at 390 px:
  labels ellipsize, headings use `overflow-wrap: anywhere`).

## Kubai Icons and line-art-animation (licensing)
- Not vendored in this step (no new dependencies without asking). The icons here are drawn in the same style so the
  boards can be judged first.
- If Roee approves the library: add `kubai-icons` (MIT) at a pinned exact version through the lockfile, keep its
  MIT notice in `docs/LEGAL.md`, import only the icons used (tree-shaken), and keep it out of `packages/core`.
  The Kubai skill is source-available: do not ship its SKILL.md. line-art-animation (MIT) is a technique reference
  only; nothing of its code is copied. No `curl | sh` installs.

## Left open
- The design canvas review by a non-Claude agent (r-20261215-147), and a phone-over-remote check on a real device.
- Whether these replace the current icons in the sidebar/empty states (needs Roee's OK).
