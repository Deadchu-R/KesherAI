---
name: gridlines
description: "The alignment pass of KesherAI's screens: use when redesigning or checking the spacing of sidebars, toolbars, panels, menus, lists or tables (desktop 1280 and phone 390), and as the recurring alignment check of the design workflow."
---

# Alignment pass (gridlines)

After [pritamux/gridlines](https://github.com/pritamux/gridlines) (MIT): measure where the ink of every row really
starts and ends, draw the guide lines the rows share, list every item that misses its line, and fix the padding so a
screen has few edges. Rules from Linear's sidebar redraw and Apple's HIG: icons share one centre line, labels share one
start line, trailing badges and chevrons share one end line, and content sits on the row's vertical centre.

KesherAI runs its own probe inside the design render, so nothing new is installed: Playwright stays where it already is
(a dev dependency for `pnpm design:render`), never a dependency of core or the app. The upstream skill was not vendored
(no network for self-work); its rules are the ones below. To compare with upstream, pin a commit in this file first.

## Run it

    KESHER_ALIGN=1 pnpm design:render [BoardId ...]

(`renderDesign({ align: true })` from code.) Every board, at its own width (desktop 1280, phone 390), writes next to
its picture in the design-out folder:

- `align/<Board>.json`: the guides of each group (`leading`, `icon`, `label`, `trailing`, px from the start side; the
  right in Hebrew), every miss (`group`, `item`, `kind`, `at`, `guide`, `delta`) and the raw measurements.
- `align/summary.json`: misses per board and the total. The render log prints each miss on one line.

The probe and the rules are in `packages/core/src/design-gridlines.ts`: a guide is a line two or more rows of a group
share; a value within 1 px is on it; 1-8 px off is a miss; further is an indented level of its own (listed as a guide).
Vertical centre: the ink's middle more than 1 px from the row box's middle.

## Fix

1. Read the misses of the main screens (the app shell, Home, chat, Tasks, Settings, the phone views) at both widths.
2. Put the before picture and the planned change on the design canvas first: keep the old board and give the new one
   `"replaces": "<old board id>"` (tools/design/README.md), so before and after sit side by side.
3. Fix through the tokens in `apps/web/src/styles.css` (`--sp-1` 4 px … `--sp-6` 32 px): padding and gaps use a token,
   never a one-off value; when two lists need different insets, the inset becomes a named token both use.
4. Icon sizes in one group are equal (an icon slot of one width), so the label line follows from the icon line.
5. Render again with `KESHER_ALIGN=1`: done when the fixed boards report zero misses at 390 and 1280.

## Recurring check

Part of the design workflow, beside the token-drift check: every redesign or new board renders with `KESHER_ALIGN=1`
and its `align/summary.json` is read before the board is published. A board that goes from zero misses to some is a
regression, fixed in the same change.
