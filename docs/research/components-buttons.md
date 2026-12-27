# Buttons in apps/web/src: classes, shared variant, and groups for six agents

Read-only survey for item 16 U1. No code changed. Date: 2026-12-27.

## How the numbers were counted

- **Buttons:** `Grep` for `<button` in `apps/web/src`, `*.tsx`, tests excluded by hand (none of the counted files are `*.test.tsx`). Result: **2,788 occurrences in 458 files**, the same as the brief. A count is one `<button` tag per occurrence; a multi-line tag counts once.
- **Class names:** `grep -rh -A3 "<button"` over `apps/web/src`, then `grep -o 'className="[^"]*"'`, then `sort | uniq -c`. This takes the `className` on the button's own line and up to 3 lines after it, so it also picks up a few classes of child elements (for example `chip-text`, `item-card-text`, `fl-body`, `row`, `stack`). Those are marked "not a button look" below. Uses per class are therefore an upper bound, and the **files-per-class column is not counted** for every class (it would need one search per class). Treat the table as the list to check, not final numbers.
- **CSS:** read from `apps/web/src/styles.css` (the global `button, .btn` rule at line 90, `.button` at 105, `.icon-btn` at 166, `.link-btn` at 171, `.btn` at 175, `.small` at 285, `.danger-btn` at 1066, `button.big` at 1387) and `apps/web/src/study-grades.page.css`, `pages/logs-page.css`.
- **Groups:** `Grep` with `output_mode: count`, `head_limit: 1` on each first-letter glob of the file basename, plus the `chat/` folder and `pages/Conversation.tsx` counted separately, so each file falls in exactly one group.

## 1. Class table

Base look (from `styles.css` line 90): every `<button>` gets height 36 px (40 px on touch), padding 0 14 px, radius `--radius-sm`, a 1 px `--border-strong` border, background `--panel-2`, text `--text`, font size `--fs-3`, weight 500. Hover lightens the border and background. So a plain `<button>` with no class already *is* the "normal" variant.

| Class | Uses (search) | What its CSS sets | Becomes | Note |
|---|---:|---|---|---|
| (no class) | not counted | the base rule above | `normal` | the default |
| `primary` | 459 | `button.primary`: accent background, accent ink, no border, weight 600 | `primary` | same look |
| `ghost` | 129 | no rule of its own (only `.study-tnotes-list li > button.ghost`, `.games-insp-field button.ghost`, `.code-sf-tools .ghost.on` add a size or state) | `quiet` | same look as base with a transparent fill is **not** in CSS; check on screen before merging into `quiet`. Likely the same as `quiet` |
| `danger` | 35 | no button rule; `.bar-pop .danger`, `.fix-dialog .danger` etc. only set text colour `--bad` | `danger` | same colour idea, but the variant must set the colour on the button, not on a child |
| `danger-btn` | 4 | border `#b4232a`, text `#fca5a5` | `danger` | same look under another name (hard-coded colours; the variant should use the tokens) |
| `danger-text` | 2 | text colour `--bad` | `danger` (text-only) | same look under another name, but it is a text colour on a button |
| `link-btn` | 34 (+9 `link-btn small`, +2 `link-btn tb-credit`) | no background, no border, accent text, height 32 px, 13 px font, left-aligned | `link` | same look under another name |
| `link` | 26 (+18 `link small`) | no rule for `button.link`; used on `rbrowser-keys .link`, `browser-debug-row > button:not(.link)` | `link` | same look as `link-btn` only if it is added to the same rule; check the 26 uses |
| `as-link` | 23 | `.nav-link.as-link`: no background, no border, full width, left-aligned | **stay special** | a sidebar navigation row, not a text button. Reason: it sets width 100% and is inside `nav-link` |
| `icon-btn` | 45 (+3 `icon-btn foot-btn`) | 30 × 30 px, no padding, transparent background and border, 16 px font, grid centre | `IconButton` | the icon variant; not a text button |
| `me-icon`, `ghost me-icon` | 13 | not counted in CSS (no rule found) | `IconButton` | probably an icon-only button; check |
| `artifact-close`, `artifact-back`, `artifact-wide-only` (ghost + one of these) | 36 + 36 + 33 | not counted (layout classes for the artifact panel) | **stay special** | they place a button in the artifact header and hide it on narrow screens. Reason: the position and the responsive rule belong to the panel, not the button |
| `button` | 32 (+5 `button small`) | `.button` (line 105): 36 px min height, 6 px 14 px padding, `--panel-2`, weight 500; `.button.primary` has the accent | `normal` (or `primary`) | same look under another name. It is used on labels too (a file chooser), so the change must keep the label rule |
| `btn` | 4 | `.btn`: inline-flex (the base rule already covers it) | `normal` | same look under another name |
| `small` (alone, on a button) | 120 | `.small`: font 13 px | `size="small"` | a size, not a look. Works with any variant |
| `ghost small` (+ `small ghost`) | 89 + 5 | `ghost` + 13 px | `quiet`, `size="small"` | |
| `primary small` (+ `small primary`, `button small`) | 16 + 3 | `primary` + 13 px | `primary`, `size="small"` | |
| `danger small` (`small disk-remove`, `small games-problem`) | 7 + 3 | 13 px | `danger`, `size="small"` | |
| `primary big`, `primary wear-big`, `primary travel-go`, `primary send` | 2 + 7 + 5 + 4 | `button.big` (line 1387): padding 22 px, 16 px font, radius 12 px | `primary`, size `big` (new) or keep special | `big` is not a size in the brief (only small and normal). Reason to stay special: the 16 px size and 12 px radius. Ask before adding a size |
| `pu-btn`, `pu-btn ghost`, `retry-btn`, `say-btn`, `queue-x`, `chip-x`, `tree-row`, `hbtn`, `ghost dpub-copy`, `me-export`, `me-ok`, `me-play`, `me-clock` | 3–5 each | feature classes, no rule read | keep the feature class, use the variant | these need their own look check; not read one by one |
| `muted small` | 217 | `.muted` (13 px, muted colour) + `.small`; **not a button look** (usually a text child of the button) | not a variant | a text inside the button, not the button's class |
| `chip-text` | 65 (+3 `chip-text small`, `chip-text on`) | `.chip-text` (line 664): height 28 px, pill radius, transparent, border | **stay special** (a chip) | a pill-shaped chip. Reason: it is a chip, not a button, and the brief has no chip variant |
| `grow`, `row`, `row wrap`, `stack`, `item-card*`, `fl-*`, `study-actions`, `pill good`, `error`, `list` | many | layout and text classes | not a button look | caught by the `-A3` window; they are children of the button or a neighbour. Not variants |
| `tab-count`, `chip`, `on`, `bad`, `good`, `warn`, `pill` | 4–9 | state or text | not a button look | |

Summary of the classes that matter most (uses from the search, not per file):

- **`normal`:** no class, `button`, `btn` (about 40 uses plus the no-class buttons, not counted).
- **`primary`:** about 490 uses (459 + small/big/send variants).
- **`quiet`:** about 230 uses (`ghost` 129 + `ghost small` 89 + `small ghost` 5 + `ghost me-icon` 13 minus the icon ones).
- **`danger`:** about 45 uses.
- **`link`:** about 90 uses (`link-btn` 34 + 9 + 2, `link` 26 + 18, `link muted small` 3 …).
- **`IconButton`:** about 60 uses (`icon-btn` 45 + 3 + `me-icon` 13 and friends).
- **Stay special:** `as-link` (23), `artifact-*` (105), `chip-text` (about 70), `big` buttons (about 20).

### Same look under a different name (merge)

- `ghost` = `quiet` (both have no own CSS; the plain base look is the look).
- `link-btn` = `link` (both transparent, accent text, 32 px).
- `danger-btn` and `danger-text` = `danger` (colour only; use the tokens).
- `button` and `btn` = `normal`.
- `primary` = `primary`; `button.primary` is the same rule.

### Must stay special (and why)

- `as-link`: a full-width sidebar row, not a text button.
- `artifact-close`, `artifact-back`, `artifact-wide-only`: their placement and hiding are owned by the artifact panel.
- `chip-text`: a pill chip; there is no chip variant in the brief.
- `big` (`button.big` at line 1387): a 16 px, 22 px-padding size; the brief has only small and normal.

## 2. Groups for six agents

Each group is a set of files named by a search, so no file is in two groups. Counts are buttons (`<button` occurrences). The `chat/` folder and `pages/Conversation.tsx` are counted together in one group, and every `Study*.tsx` file (`pages/StudyPage.tsx`, `pages/study/*`, and `apps/web/src/Study*.tsx`) is in one group.

Search used for each group (apps/web/src, `*.tsx`, basename glob):

| Group | Files (glob on the basename, and folder rules) | Buttons |
|---|---|---:|
| 1 | basename `[A-C]*.tsx`, except `chat/*` and `pages/Conversation.tsx` | 509 |
| 2 | basename `[D-G]*.tsx`, except `chat/*` | 476 |
| 3 | basename `[H-K]*.tsx` and `[Q-R]*.tsx`, except `chat/*` | 322 (171 + 151) |
| 4 | basename `[L-P]*.tsx`, except `chat/*` | 500 |
| 5 | basename `S*.tsx`, all of them: `pages/StudyPage.tsx`, `pages/study/*`, `Study*.tsx` at the root, and the other `S*` files (`Settings.tsx`, `Sidebar.tsx` …) | 530 |
| 6 | the `chat/` folder, `pages/Conversation.tsx`, `pages/conversation/*`, and basenames `[T-Z]*.tsx` or lowercase `[a-z]*.tsx`, except `S*` | 451 (104 + 46 + 2 + 299) |

Check: 509 + 476 + 322 + 500 + 530 + 451 = **2,788**.

Group 3 and group 6 are smaller than the others (322 and 451 against a target of 465). That is because the rule to keep chat and Conversation together, and the rule to keep Study together, fix two big blocks; the letter ranges cannot give every group exactly 465. Moving the `[Q-R]` files from group 3 to group 6 would make group 6 602 and group 3 171, so it does not help. Group 5 (530) can only be split by a folder rule, and that would separate StudyPage from the study folder, which the brief forbids.

Files in a group are not listed one by one here (458 names would be longer than this file's limit); the glob above is the list. To print the list for one group, run the same glob with `Glob` in `apps/web/src`.

## Open items

- The files-per-class column is missing. Each class needs a search with `-l`; this was not done for all 90 classes.
- The `me-*`, `pu-btn`, `hbtn` and other feature classes were not read one by one.
- `ghost` vs `quiet`: confirm on screen before merging; the CSS has no rule for `.ghost`, so the look is the base look only where no other rule applies.
