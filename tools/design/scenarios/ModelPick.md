# ModelPick — בחירת מודל מרשימה

Boards for `apps/web/src/settings/ModelPick.tsx` (commit 6341d9e): a model setting as a picker (`Select`, class
`ksel-field`) instead of a free text field. Used in Task inbox settings (Codex, Claude Code, Gemini, Antigravity, the
scheduler). Each frame has a Hebrew RTL and an English LTR version at 390 px (phone), and a section `id="in-chat"`
("בתוך הצ'אט") that shows the same picker inside the chat, at most 560 px wide.

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| PhoneBefore | Phone, 390 px | לפני: שדה טקסט פתוח לשם המודל, בלי רשימה | Before: an open text field for the model name, no list |
| PhoneClosed | Phone, 390 px | אחרי: בורר סגור עם המודל השמור | After: a closed picker showing the saved model |
| PhoneOpen | Phone, 390 px | הרשימה הפתוחה נגללת באצבע ונגמרת מעל הסרגל התחתון | The open list scrolls by touch and ends above the bottom bar |
| PhoneOther | Phone, 390 px | "אחר (להקליד)": שדה קטן מתחת לבורר, באותו רוחב | "Other (type it)": a small field under the picker, same width |
| PhoneOffline | Phone, 390 px | הרשימה לא נטענה: הערך השמור נשאר בבורר | Listing failed: the saved value stays in the picker |
| InChat (`id="in-chat"`) | In-chat, up to 560 px | בתוך הצ'אט: הבורר בתוך רוחב הבועה, בלי גלילה אופקית | Inside the chat: the picker within the bubble width, no horizontal scroll |

## Layout

- Picker fills its container, 44 px high (touch target), `--panel` fill, 1 px `--border`, a chevron at the end.
- Open list: `--panel-2`, at most the free height above the phone's bottom bar, pans by touch only when it has more
  rows than fit; a held finger at the top or bottom edge scrolls it. Rows are 44 px; the selected row is `--accent-soft`
  with `✓`.
- Row order: the "" row (default, only when `empty` is given), the saved value when it is not listed, the listed
  models, then "Other (type it)" last.
- Typed field (`dir="ltr"`, 44 px) sits 8 px under the picker; Enter or leaving the field saves.
- Model names stay LTR inside Hebrew text (`bdi dir="ltr"`). 390 px: no horizontal scroll.

## Copy

| State | Hebrew | English |
| --- | --- | --- |
| Default row | ברירת מחדל | Default |
| Other row | אחר (להקליד) | Other (type it) |
| Field label | מודל | Model |

## Check (acceptance)

Open each frame at 390 px, in Hebrew RTL and English LTR, and `id="in-chat"` at up to 560 px: no horizontal scroll
(`scrollWidth <= clientWidth`), only theme colours (`--panel`, `--panel-2`, `--border`, `--accent-soft`, `--muted`),
no hard-coded hex values outside the `:root` token block.
