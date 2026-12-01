# Design principles (short, testable)

From the design-principles report (KesherAI#30, `docs/research/gemini/gemini-2026-12-01-design-principles.md`) and the
UI/UX + accessibility review (r-20261201-157). Each line is a yes/no check. The ones marked **[test]** are checked by
`apps/web/src/a11y-rules.test.ts`; the rest by eye or in Playwright at 390 px and 1280 px, Hebrew (RTL) and English.

## Every screen
1. Works at 390 px wide (and 320 px with no sideways scroll), on the PC, in remote and inside the chat as a card. **[page = one component, `mode` inline or page]**
2. Hebrew first: `dir="rtl"` on the root; CSS uses logical properties (`margin-inline-*`, `inset-inline-*`, `text-align: start`); new rules in `a11y.css` and new files must not use `left`/`right`. **[test: a11y.css]**
3. Mixed text: user and model text has `dir="auto"`; code, paths, URLs, IPs, keys and model names are isolated (`<bdi dir="ltr">`, `Code`/`Path` in `ui/Code.tsx`).
4. Has all four states: loading (say what is loading; a number after 10 s), empty (say what to do next, with 2 to 4 example chips), error (say what failed and give the one button that fixes it), done.
5. Anything that does not need the model acts by itself (no chat message); the chat is for what needs the model.

## Touch and phone
6. Every control is at least 44 x 44 px on a finger (`pointer: coarse`), at least 8 px apart (12 px between approve and reject). **[test]**
7. Text fields are 16 px on a phone (iOS zooms below that); the page can be zoomed (no `maximum-scale`, no `user-scalable=no`). **[test]**
8. The typing bar stays above the keyboard (`--kb-inset`, `ui/keyboard-inset.ts`) and inside the safe areas (`viewport-fit=cover`). **[test]**
9. Main actions are in the thumb zone (bottom sheet, bottom bar); every swipe has a one-tap alternative.

## Colour and focus
10. Text is at least 4.5:1 on every surface (muted text too); control borders at least 3:1 (`--border-control`). **[test: tokens]**
11. Status is never colour alone: icon or word next to the colour.
12. Focus is always visible (`:focus-visible`, 2 px accent ring) and never hidden under a sticky bar (`scroll-padding-block`).
13. No pure black or pure white surfaces; layers get lighter as they rise (`--bg`, `--panel`, `--panel-2`, `--raised`).
14. Motion respects `prefers-reduced-motion`.

## Chat and approvals
15. A streaming answer is not a live region (it is read once, when done): the log is `role="log" aria-live="off"`, one short status line announces start and end; errors use `role="alert"`.
16. An approval states what will happen, to what (exact URL, app, text), whether it can be undone, and has a stop-everything button; no default focus on the approve button for a write action.
17. Numbers that change use `font-variant-numeric: tabular-nums`.

## Adding a design
18. A visibly changed screen gets its board re-rendered; a redesign keeps the old board next to the new one; behind-the-scenes code changes do not redraw boards.
