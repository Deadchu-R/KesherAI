# HomeLive — מסך הבית הרחב: מחכה לך, רץ עכשיו ומצב המחשב

Boards for `apps/web/src/HomeLive.tsx` (the live half of the wide Desktop Home, board `DesktopRedesignHome`), at the state of commit `1b4b8e0` on `main`. Each frame has a Hebrew RTL and an English LTR version at 390 px (phone) and 1280 px (desktop), and every board also shows the in-chat view (the home as a card in the chat, and opened into the chat's side panel).

The component is the two columns under the wide Home's message box, not a page of its own: it renders into `.home-cols` (a grid, `minmax(min(360px, 100%), 1fr)`, gap `--sp-4`) and portals the connection pill into the header's `pill` slot. It polls every 5 s (`startPolling`, paused when hidden) and shows what it has as each answer comes: `/api/pc-status`, `/api/approvals`, `/api/inbox/waits`, `/api/conversations/activity`, `/api/self-work`, `/api/task-inbox?fields=summary`, plus the active downloads. Under 761 px Home is unchanged: `HomeLive` is not mounted at all, so the phone keeps the old one-column layout.

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| PhoneHome | Phone, 390 px | טלפון 390 בעברית: מסך הבית הישן בעמודה אחת, בלי מחכה לך ורץ עכשיו | Phone 390 in Hebrew: the old one-column home, no waiting or running columns |
| PhoneHomeEn | Phone, 390 px | Phone 390 in English: the same old home LTR, one column | Phone 390 in English: the same old home LTR, one column |
| DesktopHomeHe | Computer, 1280 px | מחשב בעברית: תיבת הודעה, מחכה לך ורץ עכשיו בעמודה אחת ומצב המחשב בשנייה | Desktop in Hebrew: message box, waiting and running in one column, computer state in the second |
| DesktopHomeEn | Computer, 1280 px | Desktop in English: the same wide home LTR, two columns | Desktop in English: the same wide home LTR, two columns |
| InChatCard | Chat, card | הכרטיס בצ'אט: מחכה לך ורץ עכשיו ככרטיס בהודעת הצ'אט, עם פעולה אחת ראשית | The chat card: waiting and running as a card in the chat message, with one primary action |
| SidePanel | Chat, side panel | חלונית הצד: העמודות הפתוחות בפאנל הצ'אט, אותו רכיב בשלוש הצגות | The side panel: the columns opened in the chat's side panel; one component, three views |

## Before and after

The look changed in `1b4b8e0` (Desktop Home: the redesign's wide layout). The old board is `DesktopRedesignHome` (the wide layout as drawn before this commit); the new board is this one. Read the two columns side by side.

| Frame | Before (`DesktopRedesignHome`) | After (`1b4b8e0`) |
| --- | --- | --- |
| Desktop home | Greeting with a connection pill, message box, idea chips, then waiting / running / computer state as flat sections | Same greeting, pill and message box; the live half is now `HomeLive` in two columns: waiting + running on one side, computer state on the other, with recent chats and pinned tools under the computer's card |
| Waiting | A list of asks | Approval cards with Allow / Deny, question cards with option buttons and an Answer / Open link; an empty card says "אין כרגע מה לאשר או לענות." / "Nothing to approve or answer right now." |
| Running | A list of running things | One `Running` card per thing (self-work, chats, tasks, downloads) with a name, a note, a Stop button and a progress bar when the progress is known; an empty card says "שום דבר לא רץ." / "Nothing is running." |
| Computer state | A status line | A card with the machine name, a PC health link, graphics-card and video-memory meters, and the loaded model or "אין מודל טעון" / "No model loaded" |
| Phone | One column | Unchanged: `HomeLive` is not mounted under 761 px |

## Layout

- Wide only: `matchMedia("(min-width: 761px)")` in `App.tsx` mounts `HomeLive` (lazy chunk); narrower screens keep the old one-column home.
- `.home-cols` is a grid of `repeat(auto-fit, minmax(min(360px, 100%), 1fr))` with gap `--sp-4`; each `section` is `min-width: 0`. At 1280 px the two columns sit side by side; at 390 px the grid collapses to one column (and `HomeLive` is not mounted, so the phone shows the old layout).
- Cards are flat: `--panel` background, 1 px `--border`, `--radius` (16 px), no shadow. The running cards use the accent stripe (`.hm-accent`); approval cards use the warn tone.
- Progress bars are native `<progress className="home-bar">` (6 px, `--raised` track, `--accent` fill). Meters show the value in words next to the bar (e.g. `62% · 71°`, `4.2 / 8.0 GB`), never colour alone.
- Rows are 44 px high on a phone and 36 px on a computer; buttons keep their size when busy. The connection pill is `● מחובר · המחשב הזה` / `● Connected · this computer` (the "this computer" part is dropped when remote).
- Hebrew first, `dir="rtl"` at the root; English is the LTR twin at both sizes. Model names, IDs, times and sizes are isolated LTR (`<bdi dir="ltr">`). Icons that point (arrows, back) mirror; check, play and clock icons stay.
- Motion: 120–200 ms ease-out for hover, press, open and close; `prefers-reduced-motion` turns it off. No emoji in titles, labels or buttons.

## Copy

Every string is copied from `apps/web/src/HomeLive.tsx` at `1b4b8e0` (Hebrew verbatim, English as in the code).

| State | Hebrew | English |
| --- | --- | --- |
| Connected pill | ● מחובר · המחשב הזה | ● Connected · this computer |
| Waiting heading | מחכה לך | Waiting for you |
| Waiting empty | אין כרגע מה לאשר או לענות. | Nothing to approve or answer right now. |
| Approval title | אישור: {purpose / reason / tool} | Approve: {purpose / reason / tool} |
| Allow | אשר | Allow |
| Deny | דחה | Deny |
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

## Check (acceptance)

Open each frame at 390 px and 1280 px, in Hebrew RTL and English LTR, and the `id="in-chat"` section at up to 560 px: no horizontal scroll (`scrollWidth <= clientWidth`), only theme tokens (`--panel`, `--border`, `--accent`, `--accent-soft`, `--good`, `--warn`, `--bad`, `--muted`, `--raised`), no hard-coded hex values, and every status has a word next to its colour.
