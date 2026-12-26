# HomeLive — מסך הבית הרחב: מחכה לך, היום, רץ עכשיו ומצב המחשב

Boards for `apps/web/src/HomeLive.tsx` (the live half of the wide Desktop Home, board `DesktopRedesignHome`), at the state of commit `3a429d9` on `main`. Each frame has a Hebrew RTL and an English LTR version at 390 px (phone) and 1280 px (desktop), and every board also shows the in-chat view (the home as a card in the chat, and opened into the chat's side panel).

The component is the two columns under the wide Home's message box, not a page of its own: it renders into `.home-cols` (a grid, `minmax(min(360px, 100%), 1fr)`, gap `--sp-4`) and portals the connection pill into the header's `pill` slot. It polls every 5 s (`startPolling`, paused when hidden) and shows what it has as each answer comes: `/api/pc-status`, `/api/approvals`, `/api/inbox/waits`, `/api/conversations/activity`, `/api/self-work`, `/api/task-inbox?fields=summary`, plus the active downloads. The blocks are ordered by need until the user saves a layout in edit mode (`home-layout.ts`); a tool adds its own block with one entry in `TOOL_BLOCKS` (`HomeToolBlocks.tsx`). Under 761 px `HomeLive` is mounted with `narrow`: one column, no computer card, and the Today block joins the main column.

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| PhoneHome | Phone, 390 px | טלפון 390 בעברית: עמודה אחת, מחכה לך עם מסנן 5 דקות, היום ורץ עכשיו, בלי מצב המחשב | Phone 390 in Hebrew: one column, waiting with the 5-minute filter, today and running, no computer state |
| PhoneHomeEn | Phone, 390 px | Phone 390 in English: the same one-column home LTR, waiting, today and running | Phone 390 in English: the same one-column home LTR, waiting, today and running |
| DesktopHomeHe | Computer, 1280 px | מחשב בעברית: מחכה לך, היום, רץ עכשיו, בלוקי כלים ומצב המחשב, עם עריכת מסך | Desktop in Hebrew: waiting, today, running, tool blocks and computer state, with edit screen |
| DesktopHomeEn | Computer, 1280 px | Desktop in English: the same wide home LTR, two columns, tool blocks and edit screen | Desktop in English: the same wide home LTR, two columns, tool blocks and edit screen |
| InChatCard | Chat, card | הכרטיס בצ'אט: מחכה לך ורץ עכשיו ככרטיס בהודעת הצ'אט, עם פעולה אחת ראשית | The chat card: waiting and running as a card in the chat message, with one primary action |
| SidePanel | Chat, side panel | חלונית הצד: העמודות הפתוחות בפאנל הצ'אט, אותו רכיב בשלוש הצגות | The side panel: the columns opened in the chat's side panel; one component, three views |
| EmptyStart | Computer, 1280 px | התחלה ריקה: שלוש בחירות (לימודים, פיתוח, יומיום) שמסדרות את הבלוקים | Empty start: three choices (study, development, everyday) that order the blocks |
| EditMode | Computer, 1280 px | מצב עריכה: סידור והסתרת בלוקים, שום דבר לא נשמר עד סיום | Edit mode: order and hide blocks, nothing is saved until Done |

## Before and after

The look changed in `3a429d9` (Home: calendar events, 5-minute filter, edit mode, tool blocks, empty start, chat card). The old board is this file at `1b4b8e0` (waiting / running / computer state only); the new board is this one. Read the two columns side by side.

| Frame | Before (`1b4b8e0`) | After (`3a429d9`) |
| --- | --- | --- |
| Waiting | A list of asks | `HomeNeeds`: category chips (אישורים / Approvals, שאלות / Questions, סקירות / Reviews, משימות / Tasks) with counts, a "יש לי 5 דקות" / "I have 5 minutes" filter, and NeedCards with Allow / Deny or option buttons; an empty card says "אין כרגע מה לאשר או לענות." / "Nothing to approve or answer right now." |
| Today | No block | `HomeToday`: today's rows (scheduled, reminders, plans, price watches, study steps, calendar events) with time, kind pill and a link; up to 8 rows, then "עוד N" / "N more"; an empty day says "אין שום דבר בלוח הזמנים להיום." / "Nothing on the schedule today." and, when no calendar is connected, "אין יומן מחובר. חיבור יומן" / "No calendar connected. Connect a calendar" |
| Running | A list of running things | One `Running` card per thing (self-work, chats, tasks, downloads) with a name, a note, a Stop button and a progress bar when the progress is known; an empty card says "שום דבר לא רץ." / "Nothing is running." |
| Tool blocks | No blocks | `TOOL_BLOCKS` (`HomeToolBlocks.tsx`): Study (לימודים) on the side and Development (פיתוח) on the main column, each a card with its own link and a count pill; a block with nothing to say draws nothing |
| Edit mode | No edit | An "עריכת מסך" / "Edit screen" chip opens edit mode: order and hide blocks, nothing is saved until "סיום" / "Done"; "איפוס" / "Reset" and "ביטול" / "Cancel" beside it, and hidden blocks come back with "להציג" / "Show" |
| Empty start | No start | When the home is fresh (no layout, no needs, nothing running, no chats), `EmptyStart` offers three presets: לימודים / Student, פיתוח / Developer, יומיום / Everyday |
| Computer state | A status line | A card with the machine name, a PC health link, graphics-card and video-memory meters, and the loaded model or "אין מודל טעון" / "No model loaded" |
| Phone | One column | One column with `narrow`: waiting, today and running, no computer card |

## Layout

- Wide only: `matchMedia("(min-width: 761px)")` in `App.tsx` mounts `HomeLive` (lazy chunk); narrower screens mount it with `narrow` (one column, no computer card, Today in the main column).
- `.home-cols` is a grid of `repeat(auto-fit, minmax(min(360px, 100%), 1fr))` with gap `--sp-4`; each `section` is `min-width: 0`. At 1280 px the two columns sit side by side; at 390 px the grid collapses to one column.
- Blocks are ordered by need (`byNeed`: blocks with something first, empty ones after) until the user saves a layout in edit mode; a saved layout keeps its order and hidden blocks. Edit mode moves a block only among its column's blocks (wide) or all blocks (narrow).
- Cards are flat: `--panel` background, 1 px `--border`, `--radius` (16 px), no shadow. The running cards use the accent stripe (`.hm-accent`); approval cards use the warn tone.
- Progress bars are native `<progress className="home-bar">` (6 px, `--raised` track, `--accent` fill). Meters show the value in words next to the bar (e.g. `62% · 71°`, `4.2 / 8.0 GB`), never colour alone.
- Rows are 44 px high on a phone and 36 px on a computer; buttons keep their size when busy. The connection pill is `● מחובר · המחשב הזה` / `● Connected · this computer` (the "this computer" part is dropped when remote).
- Hebrew first, `dir="rtl"` at the root; English is the LTR twin at both sizes. Model names, IDs, times and sizes are isolated LTR (`<bdi dir="ltr">`). Icons that point (arrows, back) mirror; check, play and clock icons stay.
- Motion: 120–200 ms ease-out for hover, press, open and close; `prefers-reduced-motion` turns it off. No emoji in titles, labels or buttons.

## Copy

Every string is copied from `apps/web/src/HomeLive.tsx`, `HomeNeeds.tsx`, `HomeToday.tsx`, `HomeToolBlocks.tsx` and `home-layout.ts` at `3a429d9` (Hebrew verbatim, English as in the code).

| State | Hebrew | English |
| --- | --- | --- |
| Connected pill | ● מחובר · המחשב הזה | ● Connected · this computer |
| Waiting heading | מחכה לך | Waiting for you |
| Waiting empty | אין כרגע מה לאשר או לענות. | Nothing to approve or answer right now. |
| Approval title | אישור: {purpose / reason / tool} | Approve: {purpose / reason / tool} |
| Allow | אשר | Allow |
| Deny | דחה | Deny |
| 5-minute filter | יש לי 5 דקות | I have 5 minutes |
| 5-minute note | מוצג רק מה שלוקח עד 5 דקות (הערכה). | Showing only what takes up to 5 minutes (an estimate). |
| Today heading | היום | Today |
| Today empty | אין שום דבר בלוח הזמנים להיום. | Nothing on the schedule today. |
| No calendar | אין יומן מחובר. חיבור יומן | No calendar connected. Connect a calendar |
| All day | כל היום | All day |
| When free | כשפנוי | When free |
| Running heading | רץ עכשיו | Running now |
| Running empty | שום דבר לא רץ. | Nothing is running. |
| Stop | עצור | Stop |
| Self-work | עבודה עצמית | Self-work |
| Answering | עונה | answering |
| Downloading | מוריד | downloading |
| Task | משימה | task |
| Computer state heading | מצב המחשב | Computer state |
| PC health link | בריאות המחשב | PC health |
| Graphics card | כרטיס מסך | Graphics card |
| Video memory | זיכרון וידאו | Video memory |
| Loaded | טעון | loaded |
| No model loaded | אין מודל טעון | No model loaded |
| Edit screen | עריכת מסך | Edit screen |
| Edit note | מסדרים ומסתירים בלוקים. שום דבר לא נשמר עד סיום. | Order and hide blocks. Nothing is saved until Done. |
| Reset | איפוס | Reset |
| Cancel | ביטול | Cancel |
| Done | סיום | Done |
| Show | להציג | Show |
| Preset: study | לימודים | Student |
| Preset: development | פיתוח | Developer |
| Preset: everyday | יומיום | Everyday |
| Tool block: study | לימודים | Study |
| Tool block: development | פיתוח | Development |

## Check (acceptance)

Open each frame at 390 px and 1280 px, in Hebrew RTL and English LTR, and the `id="in-chat"` section at up to 560 px: no horizontal scroll (`scrollWidth <= clientWidth`), only theme tokens (`--panel`, `--border`, `--accent`, `--accent-soft`, `--good`, `--warn`, `--bad`, `--muted`, `--raised`), no hard-coded hex values, and every status has a word next to its colour.
