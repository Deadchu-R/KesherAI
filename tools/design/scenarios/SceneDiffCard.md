# SceneDiffCard — מציג הבדלי סצנה

Boards for `apps/web/src/SceneDiffCard.tsx` (the scene-diff visualizer card), at the state of inbox task
`r-20261221-72` / `d13b12d` (branch `codex/r-20261221-72-scene-diff-visualizer-with-cli`). Each frame has a Hebrew RTL
and an English LTR version at 390 px (phone) and 1280 px (desktop), and every frame also shows the in-chat view (the
card as it appears in the conversation, and opened into the chat's side panel).

The component is a card, not a page: it returns the card itself (header, summary, list, actions), so every board here
is that card, not a full page. The card shows the difference between two scene states (for example before/after a
change in Unity or Unreal): a header with the title and the engine badge, a summary row of counts, the list of
changed items, and actions at the end of the card.

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| PhoneDefault | Phone, chat card | הבדלי סצנה: סיכום עם נוסף, הוסר ושונה, ורשימת שינויים | Scene differences: a summary of added, removed and changed, and a list of changes |
| PhoneHighlight | Phone, chat card | לחיצה על שורה מסמנת אותה ומציגה את השינוי במנוע | Tapping a row marks it and shows the change in the engine |
| PhoneTranslate | Phone, chat card | תרגום פריסה בין מנועים: כפתור לתרגום הפריסה למנוע השני | Cross-engine layout translate: a button to translate the layout to the other engine |
| PhoneEmpty | Phone, chat card | אין הבדלים: הודעה רגועה ואפשרות לרענן | No differences: a calm message and a refresh option |
| PhoneLoading | Phone, chat card | טוען הבדלים: שלד של שורות ואמירת מה נטען | Loading differences: a skeleton of rows and a word on what loads |
| PhoneError | Phone, chat card | שגיאה בטעינת ההבדלים: מה נכשל וכפתור נסה שוב | Error loading differences: what failed and a Retry button |
| DesktopDefault | Computer, chat card | הבדלי סצנה במחשב: עמודה אחת עד 960 px, שורות דו-עמודיות מ-900 px | Scene differences on the computer: one column up to 960 px, two-column rows from 900 px |
| DesktopHighlight | Computer, chat card | סימון שורה במחשב: שורה מסומנת ופרטי השינוי מתחת | Marking a row on the computer: a marked row and the change details below |
| DesktopTranslate | Computer, chat card | תרגום בין מנועים במחשב: תגית מנוע על כל שורה | Cross-engine translate on the computer: an engine tag on every row |
| InChatCard | In-chat, both sizes | כרטיס ההבדלים בתוך השיחה: כותרת, סיכום ופעולה אחת ראשית | The differences card inside the chat: a title, a summary and one primary action |

## Layout (from `scene-diff.css`)

- Card: `--panel` background, 1 px `--border`, `--radius` (16 px), no shadow (flat card).
- Header: title at 18 px (600 weight) with the engine badge on the end; a muted one-line explanation under it.
- Summary row: three counts — added (`--good`), removed (`--bad`), changed (`--warn`) — each a chip with an icon,
  a number in `tabular-nums`, and a word for the state (never colour alone).
- Rows: 44 px high on a phone, 36 px on a computer; icon + name at the start, detail line muted under it, engine
  badge on the end. A selected row uses `--accent-soft` fill and a 2 px `--accent` ring (see `PhoneHighlight`).
- Actions at the end of the card: primary action (translate / refresh) and a secondary "Open" for the full view.
- Empty, loading and error states are drawn as their own frames (see the table above); loading uses a skeleton of
  the real rows, not a spinner alone.

## Copy

Strings below are the card's own words (Hebrew is written out in full; English is its LTR twin). Where the code
uses a placeholder, the board shows the placeholder as written.

| State | Hebrew | English |
| --- | --- | --- |
| Card title | הבדלי סצנה | Scene differences |
| Added | נוסף | Added |
| Removed | הוסר | Removed |
| Changed | שונה | Changed |
| No differences | אין הבדלים בין הסצנות. | No differences between the scenes. |
| Refresh | רענן | Refresh |
| Translate layout | תרגם פריסה | Translate layout |
| Retry | נסה שוב | Retry |
| Loading | טוען הבדלים… | Loading differences… |

## Before and after

The board below is the state before inbox task `r-20261221-72` (`SceneDiffCard.tsx` as added in `d13b12d`). The
layout did not change; the click-to-highlight and the cross-engine layout translate are new. The two columns are
meant to be read side by side.

| Frame | Before (72, before) | After (72 · d13b12d) |
| --- | --- | --- |
| PhoneDefault | Rows are plain list items; no selection state | A row is selectable: tap marks it with `--accent-soft` and a ring, and the detail line expands |
| PhoneTranslate | No engine badge on rows | Every row carries an engine badge (Unity / Unreal) and the card has a "Translate layout" action |
| DesktopHighlight | No selection state | The selected row keeps its ring and shows the change detail under it |

## Shared button (U6 group 5, `72fb87a`)

The object head is a button on the shared `Button` (`ui-btn`), not a plain row. The rule in
`scene-diff.css` keeps it from being centred or squashed by the shared button or the phone rules:

```css
button.sd-obj-head.ui-btn { justify-content: flex-start; align-items: baseline; height: auto; min-height: 36px; }
```

On a phone the floor is 44 px. The boards `SceneDiffSharedButtonHe` / `SceneDiffSharedButtonEn` show it
next to the old `SceneDiffVisualizerHe` / `SceneDiffVisualizerEn` (`"replaces"` in the scenario).

## Notes

- Hebrew first, `dir="rtl"` at the root; English is the LTR twin of the same board at both sizes. Icons that point
  (arrows, back) mirror; check, play and clock icons stay.
- Paths, versions, IDs and engine names are isolated LTR (`<bdi dir="ltr">`, mono for IDs).
- No emoji in titles, labels or buttons. Status is never colour alone: every count and state has a word.
- Motion: 120–200 ms ease-out for hover, press, open and close; `prefers-reduced-motion` turns it off.
