# ModelTeamCheck — בדיקת צוות המודלים

Boards for `apps/web/src/ModelTeamCheck.tsx` (the "Who checks the answer" list in Settings > Model team). Each frame has
a Hebrew RTL and an English LTR version at 390 px (phone) and 1280 px (desktop), and a section `id="in-chat"`
("בתוך הצ'אט") that shows the same list inside the chat, at most 560 px wide.

The component is a list, not a page: a `.team-check` group (radiogroup when single choice) of `.team-check-row`
rows. Each row has a check mark (`.team-check-mark`), a text block (`.team-check-text`: name plus a muted note), a
role chip (`.team-check-role`) and an optional status word (`.team-check-status`).

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| PhoneDefault | Phone, 390 px | מי בודק את התשובה: רשימת מודלים עם סימון ותפקיד | Who checks the answer: a model list with a mark and a role |
| PhoneStatus | Phone, 390 px | מצבי בדיקה: בודק, נבדק ונכשל, כל אחד במילה ולא רק בצבע | Check states: checking, done and failed, each as a word and not colour alone |
| DesktopDefault | Computer, 1280 px | מי בודק את התשובה במחשב: עמודה אחת, שורות של 44 פיקסלים | Who checks the answer on the computer: one column, 44 px rows |
| DesktopStatus | Computer, 1280 px | מצבי בדיקה במחשב: הערה אפורה מתחת לשם המודל | Check states on the computer: a grey note under the model name |
| InChat (`id="in-chat"`) | In-chat, up to 560 px | בתוך הצ'אט: הרשימה בתוך רוחב הבועה, בלי גלילה אופקית | Inside the chat: the list within the bubble width, no horizontal scroll |

## Layout

- Group fills its container; rows are 44 px high (touch target), 1 px `--border` between rows, `--panel` background.
- Row order in RTL: mark at the start (right), text, then role chip and status at the end (left). English mirrors it.
- Text block takes the free width (`min-width: 0`, wraps); the name uses `dir="auto"`, a model name stays LTR inside
  Hebrew text (isolated). The note is `small.muted`, at least 4.5:1 on `--panel`.
- A checked row (`.on`) uses `--accent-soft` fill and a check mark `✓`; never colour alone.
- Status words: checking / ok / failed, coloured with `--warn` / `--good` / `--bad` from the theme, always with the word.
- 390 px: no horizontal scroll; the role chip drops under the name when the row is narrower than 340 px.
- 1280 px: the group is capped at 640 px and aligned to the start of the card.
- `id="in-chat"`: the group is capped at 560 px, no outer card shadow, inherits the bubble background.

## Copy

| State | Hebrew | English |
| --- | --- | --- |
| Group label | מי בודק את התשובה | Who checks the answer |
| Role: checker | בודק | Checker |
| Role: answers | עונה | Answers |
| Status: checking | בודק… | Checking… |
| Status: done | נבדק | Checked |
| Status: failed | הבדיקה נכשלה | Check failed |
| In-chat note | נבדק על ידי מבקר: Qwen3 (נמצאה טעות אחת, תוקנה) | Checked by a critic: Qwen3 (found 1 mistake, fixed) |

## Check (acceptance)

Open each frame at 390 px and 1280 px, in Hebrew RTL and English LTR, and the `id="in-chat"` section at up to 560 px:
no horizontal scroll (`scrollWidth <= clientWidth`), and only theme colours (`--panel`, `--border`, `--accent-soft`,
`--good`, `--warn`, `--bad`, `--muted`), with no hard-coded hex values.
