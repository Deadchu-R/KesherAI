# StorageSection — אחסון

Boards for `apps/web/src/StorageSection.tsx` (the Storage tab of the Health page, `#/health`, PC device). Each frame has
a Hebrew RTL and an English LTR version at 390 px (phone) and 1280 px (desktop), and a section `id="in-chat"`
("בתוך הצ'אט") that shows the same card inside the chat, at most 560 px wide.

The screen is one card, not a page: a header with the total and a refresh button, a `Segmented` drive picker
(home drive first, then the other drives), a `CleanProgress` block for the `caches` kind, a "speed up" card
(`SpeedUp`, from `/api/storage/boost`), a "programs" card (`AppsDialog`, from `/api/storage/apps`), and a
grid of clean cards (`.storage-card`) that open a file dialog. Deleting goes to the Recycle Bin.

The new part (commit 01979c5) is the cleaning progress: `CleanProgress` polls
`GET /api/pc-health/clean-progress` every 500 ms while a run is live (10 s when idle) and shows, for a
running run, a percent only when there is a measured total, the amount done so far, and the current folder
(`r.now`). At the end each place says what was freed and what was left, and why. A percent is never made up:
when there is no measured total, no bar and no percent are shown.

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| StorageCleaningRunning | Phone, 390 px | ניקוי רץ: אחוז, כמות שכבר פונתה והתיקייה הנוכחית | Cleaning running: percent, amount freed so far and the current folder |
| StorageCleaningDone | Phone, 390 px | ניקוי הסתיים: מה פונה ומה נשאר, ובלי אחוז | Cleaning done: what was freed and what was left, no percent |
| StorageCleaningNoTotal | Phone, 390 px | ניקוי בלי סך מדוד: בלי שורת אחוז, רק הכמות | Cleaning with no measured total: no percent row, only the amount |
| StorageDesktop | Computer, 1280 px | אחסון במחשב: כרטיסי ניקוי, תוכנות והסרטונים | Storage on the computer: clean cards, programs and videos |
| InChat (`id="in-chat"`) | In-chat, up to 560 px | בתוך הצ'אט: כרטיס האחסון בתוך רוחב הבועה | Inside the chat: the storage card within the bubble width |

## Layout

- The card fills its container; the drive `Segmented` keeps the same order on phone and computer, and the
  shown drive is the selected one (home first, then the other drives).
- `CleanProgress` (`.clean-progress`) sits above the clean cards, in the same card, and is the only place that
  shows progress. It is a `role="group"` with an `aria-label` of the run title.
- Running run: a progress bar (`.bar` / `.bar-fill`) only when `cleanPercent` returns a number (a measured
  total, 0–99); the percent word is always next to the bar, never colour alone. The amounts line
  (`cleanAmounts`) shows freed so far, moved to quarantine and file count, with the total as "מתוך כ־…"
  ("of about …") only while running.
- The current folder (`r.now`) is shown as a muted line under the bar, `dir="auto"`, `overflow-wrap: anywhere`,
  so a long Windows path wraps instead of scrolling. It is hidden when there is no current folder.
- Ended run: no bar, no percent. The title gets ": הסתיים" (": finished"), the amounts line shows the final
  freed / moved / files, and a muted list shows each place: what was freed there and what was left, and why
  (`cleanPlaceLine`: in use, too new, links, program open, protected, failed). An error is shown as a
  `dir="ltr"` line.
- No measured total (`live` false or no `total` / `count`): no bar and no percent; the amounts line reads
  "מנקה… הכמות תופיע בסוף" ("Cleaning… the amount shows at the end").
- A run the person closed stays hidden for the session; a run that ended more than an hour ago is not shown.
- Clean cards (`.storage-card`) are buttons: title, muted detail, and "N קבצים · size" on the last line. They
  open a file dialog; the dialog lists files with a checkbox, a select-all, and a delete button that moves
  them to the Recycle Bin. The "compress videos" card is the only one with a compress action.
- 390 px: no horizontal scroll; the drive picker and the clean-card grid collapse to one column. 1280 px: the
  grid keeps multiple columns and the card is capped at the page width.
- `id="in-chat"`: the card is capped at 560 px, no outer shadow, inherits the bubble background; the progress
  bar and the current-folder line keep the same order and wording.

## Copy

| State | Hebrew | English |
| --- | --- | --- |
| Run title: caches | ניקוי קאש וקבצים זמניים | Cleaning caches and temporary files |
| Running, with total | פונו 1.2 GB מתוך כ־4.4 GB · 312 קבצים | 1.2 GB freed of about 4.4 GB · 312 files |
| Running, no total | מנקה… הכמות תופיע בסוף | Cleaning… the amount shows at the end |
| Current folder | (the folder path, `dir="auto"`) | (the folder path, `dir="auto"`) |
| Ended | ניקוי קאש וקבצים זמניים: הסתיים | Cleaning caches and temporary files: finished |
| Ended amounts | פונו 1.2 GB · 312 קבצים | 1.2 GB freed · 312 files |
| Place: freed | פונו 480 MB | 480 MB freed |
| Place: kept, in use | 12 לא נמחקו: בשימוש | 12 left: in use |
| Place: kept, too new | 3 לא נמחקו: חדשים מדי | 3 left: too new |
| Place: nothing | לא היה מה לנקות | nothing to clean |
| Place: skipped | לא בוצע | not done |
| Moved to quarantine | 240 MB הועברו להסגר ל-7 ימים | 240 MB moved to quarantine for 7 days |
| Refresh | רענן | Refresh |
| Clean card count | 312 קבצים · 1.2 GB | 312 files · 1.2 GB |

## Check (acceptance)

Open each frame at 390 px and 1280 px, in Hebrew RTL and English LTR, and the `id="in-chat"` section at up to 560 px:
no horizontal scroll (`scrollWidth <= clientWidth`), a progress bar only when a measured total exists, the
percent always next to the bar, the current folder wrapping instead of scrolling, and only theme colours
(`--panel`, `--border`, `--accent-soft`, `--good`, `--warn`, `--bad`, `--muted`), with no hard-coded hex values.
